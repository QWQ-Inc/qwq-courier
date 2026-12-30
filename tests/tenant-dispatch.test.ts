// 多租户 × 分发可靠性：消息 / 幂等 / 异步队列 / 限速与月配额 / 回执 / 渠道状态都按租户隔离
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { prisma } from "@/lib/db";
import { tenantDb } from "@/lib/tenancy/db";
import { SENDERS } from "@/lib/dispatch/senders";
import { runWorkerOnce } from "@/lib/dispatch/queue";
import { receiptToken } from "@/lib/dispatch/receipts";
import { resolveAuthSecret } from "@/lib/secret";
import { monthlySendsUsed } from "@/lib/tenancy/tenants";
import * as sendRoute from "@/app/api/v1/send/route";
import * as messagesRoute from "@/app/api/v1/messages/route";
import * as messageRoute from "@/app/api/v1/messages/[id]/route";
import * as statusRoute from "@/app/api/v1/channels/status/route";
import * as receiptRoute from "@/app/api/receipts/[channelId]/route";
import * as tQuotaRoute from "@/app/api/v1/tenants/[id]/quota/route";
import * as tenantRoute from "@/app/api/v1/tenants/[id]/route";
import { DEFAULT_TENANT_ID } from "@/lib/tenancy/shared";
import { seedOwner, makeKey, call, uniq } from "./tenant-helpers";

let ownerId = "";
let adminKey = "";

beforeAll(async () => {
  const owner = await seedOwner();
  ownerId = owner.id;
  adminKey = (await makeKey({ userId: ownerId, tenantId: DEFAULT_TENANT_ID, allowIam: true })).raw;
});

// 测试库是各测试文件共用的：把本文件留下的排队消息处理完，免得占用其他文件里 worker 的认领名额
afterAll(async () => {
  for (let i = 0; i < 20; i++) if ((await runWorkerOnce()).messages === 0) break;
});

/** 注册一个假渠道类型（按调用记录是谁发的） */
function fakeProvider(fn: (cfg: Record<string, string>) => Promise<{ ok: boolean; error?: string; providerMessageId?: string; permanent?: boolean }>) {
  const key = uniq("FAKE").toUpperCase();
  SENDERS[key] = (async (cfg: Record<string, string>) => fn(cfg)) as (typeof SENDERS)[string];
  return key;
}

/** 建一个租户：同名分组 alerts + 一个渠道 + 发送密钥 */
async function tenantWith(provider: string, opts: { quota?: number | null; rate?: number | null; groupCode?: string } = {}) {
  const t = await prisma.tenant.create({
    data: { name: uniq("T"), monthlySendQuota: opts.quota ?? null, rateLimitPerMin: opts.rate ?? null },
  });
  const db = tenantDb(t.id);
  const g = await db.channelGroup.create({ data: { method: "WEBHOOK", code: opts.groupCode ?? "alerts", name: "告警" } });
  const ch = await db.channel.create({ data: { groupId: g.id, provider, name: `ch-${t.id.slice(-4)}`, config: "{}" } });
  const k = await makeKey({ userId: ownerId, tenantId: t.id });
  return { tenant: t, group: g, channel: ch, key: k.raw, keyId: k.id };
}

const send = (key: string, body: unknown, headers: Record<string, string> = {}) =>
  call(sendRoute.POST, { method: "POST", key, body, headers });

describe("消息记录与查询按租户隔离", () => {
  it("A 的消息记在 A；B 按 id 查 A 的消息 404，列表也看不到", async () => {
    const p = fakeProvider(async () => ({ ok: true, providerMessageId: "pm-a" }));
    const A = await tenantWith(p);
    const B = await tenantWith(p);
    const r = await send(A.key, { group: "alerts", content: "hi" });
    expect(r.status).toBe(200);
    const id = r.json.messageId as string;
    const row = await prisma.message.findUnique({ where: { id }, include: { attemptLog: true } });
    expect(row!.tenantId).toBe(A.tenant.id);
    expect(row!.attemptLog.every((a) => a.tenantId === A.tenant.id)).toBe(true);

    expect((await call(messageRoute.GET, { key: A.key, params: { id } })).status).toBe(200);
    const cross = await call(messageRoute.GET, { key: B.key, params: { id } });
    expect(cross.status).toBe(404);
    expect(cross.json.code).toBe("message_not_found");
    const listB = await call(messagesRoute.GET, { key: B.key });
    expect((listB.json.messages as { id: string }[]).some((m) => m.id === id)).toBe(false);
  });

  it("同一分组编号在两个租户里各自路由到本租户渠道（同步 + 异步 worker）", async () => {
    const hits: string[] = [];
    const p = fakeProvider(async (cfg) => {
      hits.push(cfg.who);
      return { ok: true };
    });
    const A = await tenantWith(p);
    const B = await tenantWith(p);
    await tenantDb(A.tenant.id).channel.update({ where: { id: A.channel.id }, data: { config: JSON.stringify({ who: "A" }) } });
    await tenantDb(B.tenant.id).channel.update({ where: { id: B.channel.id }, data: { config: JSON.stringify({ who: "B" }) } });

    const ra = await send(A.key, { group: "alerts", content: "a", async: true });
    const rb = await send(B.key, { group: "alerts", content: "b", async: true });
    expect(ra.status).toBe(202);
    expect(rb.status).toBe(202);
    // worker 跨租户认领，但每条消息在自己的租户下执行
    await runWorkerOnce();
    const ma = await prisma.message.findUnique({ where: { id: ra.json.messageId } });
    const mb = await prisma.message.findUnique({ where: { id: rb.json.messageId } });
    expect(ma!.status).toBe("sent");
    expect(ma!.channelId).toBe(A.channel.id);
    expect(mb!.status).toBe("sent");
    expect(mb!.channelId).toBe(B.channel.id);
    expect(hits.sort()).toEqual(["A", "B"]);
    const logs = await prisma.callLog.findMany({ where: { channelId: { in: [A.channel.id, B.channel.id] } } });
    for (const l of logs) expect(l.tenantId).toBe(l.channelId === A.channel.id ? A.tenant.id : B.tenant.id);
  });

  it("A 的密钥不能发到只在 B 存在的分组；异步排队的消息在 B 的分组被删后也不会串到 A", async () => {
    const p = fakeProvider(async () => ({ ok: true }));
    const A = await tenantWith(p);
    const B = await tenantWith(p, { groupCode: "b-only" });
    const r = await send(A.key, { group: "b-only", content: "x", async: true });
    expect(r.status).toBe(404);
    expect(r.json.code).toBe("group_not_found");
    // B 入队后，B 的分组被删除 → worker 按 B 重新解析目标失败，不会落到别的租户
    const q = await send(B.key, { group: "b-only", content: "x", async: true });
    expect(q.status).toBe(202);
    await tenantDb(B.tenant.id).channelGroup.delete({ where: { id: B.group.id } });
    await runWorkerOnce();
    const m = await prisma.message.findUnique({ where: { id: q.json.messageId } });
    expect(m!.status).toBe("failed");
    expect(m!.errorCode).toBe("group_not_found");
  });
});

describe("幂等键按租户（密钥）隔离", () => {
  it("同一个 Idempotency-Key：租户内重放同一结果，跨租户互不影响", async () => {
    const sendFn = vi.fn(async () => ({ ok: true }));
    const p = fakeProvider(sendFn);
    const A = await tenantWith(p);
    const B = await tenantWith(p);
    const k = uniq("idem");
    const a1 = await send(A.key, { group: "alerts", content: "x", async: true }, { "Idempotency-Key": k });
    const a2 = await send(A.key, { group: "alerts", content: "x", async: true }, { "Idempotency-Key": k });
    const b1 = await send(B.key, { group: "alerts", content: "x", async: true }, { "Idempotency-Key": k });
    expect(a1.status).toBe(202);
    expect(a2.headers.get("idempotent-replayed")).toBe("true");
    expect(a2.json.messageId).toBe(a1.json.messageId);
    expect(b1.status).toBe(202);
    expect(b1.json.messageId).not.toBe(a1.json.messageId);
    const keys = await prisma.idempotencyKey.findMany({ where: { key: k } });
    expect(keys.map((x) => x.tenantId).sort()).toEqual([A.tenant.id, B.tenant.id].sort());
    await runWorkerOnce();
    expect(sendFn).toHaveBeenCalledTimes(2);
  });
});

describe("租户限速 / 月配额 与 异步队列、容灾重试的组合", () => {
  it("月配额受理即计数：异步排队中的消息也占额度，超额整请求 429 且不部分入队", async () => {
    const p = fakeProvider(async () => ({ ok: true }));
    const T = await tenantWith(p, { quota: 3 });
    const r1 = await send(T.key, { content: "x", async: true, targets: [{ group: "alerts" }, { group: "alerts" }] });
    expect(r1.status).toBe(202);
    expect(await monthlySendsUsed(T.tenant.id)).toBe(2); // 还在排队也算
    const over = await send(T.key, { content: "x", async: true, targets: [{ group: "alerts" }, { group: "alerts" }] });
    expect(over.status).toBe(429);
    expect(over.json.code).toBe("quota_exceeded");
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await prisma.message.count({ where: { tenantId: T.tenant.id } })).toBe(2); // 没有部分入队
    const one = await send(T.key, { group: "alerts", content: "x" });
    expect(one.status).toBe(200);
    expect(await monthlySendsUsed(T.tenant.id)).toBe(3);
  });

  it("最终失败即退还额度；被配额拒绝的请求不占用 Idempotency-Key", async () => {
    let fail = true;
    const p = fakeProvider(async () => (fail ? { ok: false, error: "HTTP 502" } : { ok: true }));
    const T = await tenantWith(p, { quota: 1 });
    const bad = await send(T.key, { group: "alerts", content: "x" });
    expect(bad.status).toBe(503); // 全部渠道临时失败 → 消息 failed → 不计入
    expect(await monthlySendsUsed(T.tenant.id)).toBe(0);
    fail = false;
    const ok = await send(T.key, { group: "alerts", content: "x" });
    expect(ok.status).toBe(200);
    const k = uniq("idem");
    const rejected = await send(T.key, { group: "alerts", content: "y" }, { "Idempotency-Key": k });
    expect(rejected.status).toBe(429);
    expect(await prisma.idempotencyKey.count({ where: { key: k } })).toBe(0);
    // 提高配额后同一个键可以正常使用
    await call(tenantRoute.PATCH, { method: "PATCH", key: adminKey, params: { id: T.tenant.id }, body: { monthlySendQuota: 5 } });
    const retry = await send(T.key, { group: "alerts", content: "y" }, { "Idempotency-Key": k });
    expect(retry.status).toBe(200);
  });

  it("租户每分钟限速：数据库原子计数，超出 429 tenant_rate_limited（不影响别的租户）", async () => {
    const p = fakeProvider(async () => ({ ok: true }));
    const T = await tenantWith(p, { rate: 2 });
    const O = await tenantWith(p, { rate: 2 });
    const rs = await Promise.all([1, 2, 3].map(() => send(T.key, { group: "alerts", content: "x", async: true })));
    const codes = rs.map((r) => r.status).sort();
    expect(codes).toEqual([202, 202, 429]);
    const limited = rs.find((r) => r.status === 429)!;
    expect(limited.json.code).toBe("tenant_rate_limited");
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await send(O.key, { group: "alerts", content: "x", async: true })).status).toBe(202);
  });
});

describe("渠道状态 / 上游额度 / 回执 按租户", () => {
  it("/channels/status 只列本租户；租户 quota 接口给出本租户的 ChannelQuota 快照", async () => {
    const p = fakeProvider(async () => ({ ok: true }));
    const A = await tenantWith(p);
    const B = await tenantWith(p);
    await tenantDb(A.tenant.id).channelQuota.create({
      data: { channelId: A.channel.id, supported: true, status: "low", remaining: 5, limitValue: 100, unit: "条", label: "套餐包剩余" },
    });
    const sa = await call(statusRoute.GET, { key: A.key });
    const idsA = (sa.json.groups as { channels: { id: string; quota: { status: string } }[] }[]).flatMap((g) => g.channels);
    expect(idsA.map((c) => c.id)).toEqual([A.channel.id]);
    expect(idsA[0].quota.status).toBe("low");
    const sb = await call(statusRoute.GET, { key: B.key });
    const idsB = (sb.json.groups as { channels: { id: string }[] }[]).flatMap((g) => g.channels.map((c) => c.id));
    expect(idsB).toEqual([B.channel.id]);

    const qa = await call(tQuotaRoute.GET, { key: adminKey, params: { id: A.tenant.id }, path: "/?refresh=1" });
    expect(qa.status).toBe(200);
    expect(qa.json.quota.channels.upstreamAlerts).toBe(1);
    expect(qa.json.quota.channels.upstreamQuota[0]).toMatchObject({ channelId: A.channel.id, status: "low", remaining: 5, limit: 100 });
    const qb = await call(tQuotaRoute.GET, { key: adminKey, params: { id: B.tenant.id } });
    expect(qb.json.quota.channels.upstreamQuota.map((u: { channelId: string }) => u.channelId)).toEqual([B.channel.id]);
    expect(qb.json.quota.channels.upstreamAlerts).toBe(0);
  });

  it("回执只在渠道所属租户内匹配消息", async () => {
    const p = fakeProvider(async () => ({ ok: true, providerMessageId: "same-pm" }));
    const A = await tenantWith(p);
    const B = await tenantWith(p);
    const ra = await send(A.key, { group: "alerts", content: "x" });
    const rb = await send(B.key, { group: "alerts", content: "x" });
    // 伪造：把 B 的消息挂到 A 的渠道上（同一 providerMessageId）——A 的回执也不能改到 B 的消息
    await prisma.message.update({ where: { id: rb.json.messageId }, data: { channelId: A.channel.id } });
    const token = receiptToken(A.channel.id, resolveAuthSecret());
    const res = await receiptRoute.POST(
      new Request(`http://localhost/api/receipts/${A.channel.id}?token=${token}`, {
        method: "POST",
        body: JSON.stringify({ providerMessageId: "same-pm", status: "delivered" }),
      }),
      { params: Promise.resolve({ channelId: A.channel.id }) },
    );
    expect(res.status).toBe(200);
    expect((await prisma.message.findUnique({ where: { id: ra.json.messageId } }))!.status).toBe("delivered");
    expect((await prisma.message.findUnique({ where: { id: rb.json.messageId } }))!.status).toBe("sent");
  });

  it("删除租户连带清理消息 / 尝试 / 幂等键 / 计数器 / 额度快照", async () => {
    const p = fakeProvider(async () => ({ ok: true }));
    const T = await tenantWith(p, { rate: 100 });
    await send(T.key, { group: "alerts", content: "x" }, { "Idempotency-Key": uniq("k") });
    await tenantDb(T.tenant.id).channelQuota.create({ data: { channelId: T.channel.id, status: "ok" } });
    const del = await call(tenantRoute.DELETE, { method: "DELETE", key: adminKey, params: { id: T.tenant.id } });
    expect(del.status).toBe(200);
    const where = { tenantId: T.tenant.id };
    expect(await prisma.message.count({ where })).toBe(0);
    expect(await prisma.messageAttempt.count({ where })).toBe(0);
    expect(await prisma.idempotencyKey.count({ where })).toBe(0);
    expect(await prisma.dispatchCounter.count({ where })).toBe(0);
    expect(await prisma.channelQuota.count({ where })).toBe(0);
  });
});
