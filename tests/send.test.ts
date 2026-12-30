import { describe, it, expect, vi } from "vitest";
import { prisma } from "@/lib/db";
import { POST } from "@/app/api/v1/send/route";
import { handleSendRequest } from "@/lib/dispatch/send-service";
import { runWorkerOnce } from "@/lib/dispatch/queue";
import { backoffMs } from "@/lib/dispatch/config";
import { fakeProvider, makeGroup, makeKey, uid } from "./helpers";

function req(raw: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request("http://localhost/api/v1/send", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${raw}`, ...headers },
    body: JSON.stringify(body),
  });
}

describe("Idempotency-Key", () => {
  it("同键同请求体：只发一次，重放返回同一结果", async () => {
    const send = vi.fn(async () => ({ ok: true, info: "sent!" }));
    const p = fakeProvider(send);
    const { group } = await makeGroup({ channels: [{ provider: p }] });
    const { raw } = await makeKey();
    const body = { group: group.code, content: "hello" };
    const k = uid("idem");
    const r1 = await POST(req(raw, body, { "Idempotency-Key": k }));
    const j1 = await r1.json();
    const r2 = await POST(req(raw, { content: "hello", group: group.code }, { "Idempotency-Key": k })); // 字段顺序不同也算同一请求
    const j2 = await r2.json();
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r2.headers.get("Idempotent-Replayed")).toBe("true");
    expect(j2).toEqual(j1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await prisma.message.count({ where: { groupCode: group.code } })).toBe(1);
  });

  it("同键不同请求体 → 422；校验失败不占用键", async () => {
    const p = fakeProvider(async () => ({ ok: true }));
    const { group } = await makeGroup({ channels: [{ provider: p }] });
    const { raw } = await makeKey();
    const k = uid("idem");
    const bad = await POST(req(raw, { group: "no-such-group", content: "x" }, { "Idempotency-Key": k }));
    expect(bad.status).toBe(404);
    expect((await bad.json()).code).toBe("group_not_found");
    const good = await POST(req(raw, { group: group.code, content: "x" }, { "Idempotency-Key": k }));
    expect(good.status).toBe(200);
    const mismatch = await POST(req(raw, { group: group.code, content: "y" }, { "Idempotency-Key": k }));
    expect(mismatch.status).toBe(422);
    expect((await mismatch.json()).code).toBe("idempotency_key_reused");
  });

  it("不同密钥的同名键互不影响", async () => {
    const send = vi.fn(async () => ({ ok: true }));
    const { group } = await makeGroup({ channels: [{ provider: fakeProvider(send) }] });
    const a = await makeKey();
    const b = await makeKey();
    const k = uid("idem");
    await POST(req(a.raw, { group: group.code, content: "x" }, { "Idempotency-Key": k }));
    await POST(req(b.raw, { group: group.code, content: "x" }, { "Idempotency-Key": k }));
    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe("错误码", () => {
  it("分组停用 → 409 group_disabled；全部失败 → 503 带各渠道原因", async () => {
    const { raw } = await makeKey();
    const p = fakeProvider(async () => ({ ok: false, error: "upstream 500" }));
    const { group } = await makeGroup({ channels: [{ provider: p, name: "A" }, { provider: p, name: "B" }] });
    await prisma.channelGroup.update({ where: { id: group.id }, data: { enabled: false } });
    const r1 = await POST(req(raw, { group: group.code, content: "x" }));
    expect(r1.status).toBe(409);
    expect((await r1.json()).code).toBe("group_disabled");

    await prisma.channelGroup.update({ where: { id: group.id }, data: { enabled: true } });
    const r2 = await POST(req(raw, { group: group.code, content: "x" }));
    const j2 = await r2.json();
    expect(r2.status).toBe(503);
    expect(j2.success).toBe(false);
    expect(j2.code).toBe("all_channels_failed");
    expect(j2.attempts.map((a: { channel: string }) => a.channel)).toEqual(expect.arrayContaining(["A", "B"]));
    expect(j2.messageId).toBeTruthy();
  });
});

describe("多目标（ALL）", () => {
  it("一次请求发到多个分组，各目标独立结果；部分失败 → 207", async () => {
    const { key } = await makeKey();
    const okSend = vi.fn(async () => ({ ok: true }));
    const g1 = await makeGroup({ method: "SMS", channels: [{ provider: fakeProvider(okSend) }] });
    const g2 = await makeGroup({ method: "EMAIL", channels: [{ provider: fakeProvider(okSend) }] });
    const g3 = await makeGroup({ method: "FEISHU", channels: [{ provider: fakeProvider(async () => ({ ok: false, error: "bad", permanent: true })) }] });
    const r = await handleSendRequest(key, {
      content: "公共正文",
      targets: [
        { group: g1.group.code, to: "13800000000" },
        { group: g2.group.code, to: "a@example.com", subject: "S" },
        { group: g3.group.code },
      ],
    });
    expect(r.status).toBe(207);
    const results = r.body.results as { success: boolean; messageId: string; code?: string }[];
    expect(results.map((x) => x.success)).toEqual([true, true, false]);
    expect(results[2].code).toBe("message_rejected");
    expect(okSend).toHaveBeenCalledTimes(2);
    const msgs = await prisma.message.findMany({ where: { batchId: r.body.batchId as string }, orderBy: { targetIndex: "asc" } });
    expect(msgs.map((m) => m.status)).toEqual(["sent", "sent", "failed"]);
    expect(msgs[0].toMasked).toBe("138****0000");
    expect(msgs[1].toMasked).toBe("a***@example.com");
  });

  it("任一目标无权限 → 整体 403，不发送任何一个", async () => {
    const user = await prisma.user.create({ data: { email: `${uid()}@x.com`, username: uid("u") } });
    const key = await prisma.apiKey.create({
      data: { userId: user.id, name: "s", type: "PRODUCTION", keyPrefix: "x", keyHash: uid("h"), scopeType: "SCOPED", scopes: '["SMS"]' },
    });
    const send = vi.fn(async () => ({ ok: true }));
    const g1 = await makeGroup({ method: "SMS", channels: [{ provider: fakeProvider(send) }] });
    const g2 = await makeGroup({ method: "EMAIL", channels: [{ provider: fakeProvider(send) }] });
    const r = await handleSendRequest(key, { content: "x", targets: [{ group: g1.group.code }, { group: g2.group.code }] });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("method_not_allowed");
    expect(r.body.targetIndex).toBe(1);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("异步模式 + 重试", () => {
  it("202 入队；临时失败按退避重试，最终成功", async () => {
    const { key } = await makeKey();
    let n = 0;
    const p = fakeProvider(async () => (++n < 3 ? { ok: false, error: "HTTP 502" } : { ok: true, providerMessageId: "pm-x" }));
    const { group } = await makeGroup({ channels: [{ provider: p }] });
    const r = await handleSendRequest(key, { group: group.code, content: "x", async: true });
    expect(r.status).toBe(202);
    const id = r.body.messageId as string;
    expect((await prisma.message.findUnique({ where: { id } }))!.status).toBe("queued");

    for (let round = 1; round <= 3; round++) {
      await prisma.message.update({ where: { id }, data: { nextAttemptAt: new Date(Date.now() - 1) } });
      await runWorkerOnce();
      const m = (await prisma.message.findUnique({ where: { id } }))!;
      if (round < 3) {
        expect(m.status).toBe("queued");
        expect(m.attempts).toBe(round);
        expect(m.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now() - 50);
        expect(m.payload).toBeTruthy(); // 未终态前载荷仍在（加密）
      } else {
        expect(m.status).toBe("sent");
        expect(m.providerMessageId).toBe("pm-x");
        expect(m.payload).toBeNull(); // 终态清空载荷
      }
    }
    expect(await prisma.messageAttempt.count({ where: { messageId: id } })).toBe(3);
  });

  it("永久失败不重试；超过最大轮数判失败", async () => {
    const { key } = await makeKey();
    const perm = fakeProvider(async () => ({ ok: false, error: "invalid", permanent: true }));
    const g = await makeGroup({ channels: [{ provider: perm }] });
    const r = await handleSendRequest(key, { group: g.group.code, content: "x", async: true });
    await runWorkerOnce();
    const m = (await prisma.message.findUnique({ where: { id: r.body.messageId as string } }))!;
    expect(m.status).toBe("failed");
    expect(m.attempts).toBe(1);
    expect(m.errorCode).toBe("message_rejected");

    const temp = fakeProvider(async () => ({ ok: false, error: "temp" }));
    const g2 = await makeGroup({ channels: [{ provider: temp }] });
    const r2 = await handleSendRequest(key, { group: g2.group.code, content: "x", async: true });
    const id2 = r2.body.messageId as string;
    await prisma.message.update({ where: { id: id2 }, data: { maxAttempts: 2 } });
    await runWorkerOnce();
    await prisma.message.update({ where: { id: id2 }, data: { nextAttemptAt: new Date(Date.now() - 1) } });
    await runWorkerOnce();
    const m2 = (await prisma.message.findUnique({ where: { id: id2 } }))!;
    expect(m2.status).toBe("failed");
    expect(m2.attempts).toBe(2);
  });

  it("认领是 compare-and-set：同一条消息不会被两个 worker 同时处理", async () => {
    const { key } = await makeKey();
    const send = vi.fn(async () => ({ ok: true }));
    const g = await makeGroup({ channels: [{ provider: fakeProvider(send) }] });
    await handleSendRequest(key, { group: g.group.code, content: "x", async: true });
    await Promise.all([runWorkerOnce(), runWorkerOnce(), runWorkerOnce()]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("退避：指数增长并封顶", () => {
    const fixed = () => 0.5; // 抖动系数 1.0
    expect(backoffMs(1, 1000, 60_000, fixed)).toBe(1000);
    expect(backoffMs(2, 1000, 60_000, fixed)).toBe(2000);
    expect(backoffMs(4, 1000, 60_000, fixed)).toBe(8000);
    expect(backoffMs(20, 1000, 60_000, fixed)).toBe(60_000);
  });
});
