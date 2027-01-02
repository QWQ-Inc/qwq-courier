// 多租户隔离测试（vitest；原 node:test 版本移植而来，断言仍用 node:assert）
import { test, beforeAll as before, afterAll as after } from "vitest";
import assert from "node:assert/strict";
import { prisma } from "@/lib/db";
import { tenantDb } from "@/lib/tenancy/db";
import { DEFAULT_TENANT_ID, tenantLimitsOf } from "@/lib/tenancy/shared";
import { canAccessFeature, allowedMethods } from "@/lib/permissions";
import { createIamUser, listIamUsers, findSubAccount } from "@/lib/iam-core";
import { serializeConfig } from "@/lib/comm/credentials";
import * as sendRoute from "@/app/api/v1/send/route";
import * as groupsRoute from "@/app/api/v1/groups/route";
import * as templatesRoute from "@/app/api/v1/templates/route";
import * as whoamiRoute from "@/app/api/v1/whoami/route";
import * as discoveryRoute from "@/app/.well-known/qwq-courier.json/route";
import * as iamRoute from "@/app/api/v1/iam/route";
import * as tenantsRoute from "@/app/api/v1/tenants/route";
import * as tenantRoute from "@/app/api/v1/tenants/[id]/route";
import * as tKeysRoute from "@/app/api/v1/tenants/[id]/keys/route";
import * as tKeyRotateRoute from "@/app/api/v1/tenants/[id]/keys/[keyId]/rotate/route";
import * as tGroupsRoute from "@/app/api/v1/tenants/[id]/groups/route";
import * as tGroupRoute from "@/app/api/v1/tenants/[id]/groups/[groupId]/route";
import * as tChannelsRoute from "@/app/api/v1/tenants/[id]/channels/route";
import * as tChannelRoute from "@/app/api/v1/tenants/[id]/channels/[channelId]/route";
import * as tTemplatesRoute from "@/app/api/v1/tenants/[id]/templates/route";
import * as tLogsRoute from "@/app/api/v1/tenants/[id]/logs/route";
import * as tUsageRoute from "@/app/api/v1/tenants/[id]/usage/route";
import * as tUsersRoute from "@/app/api/v1/tenants/[id]/users/route";
import * as tQuotaRoute from "@/app/api/v1/tenants/[id]/quota/route";
import { seedOwner, makeKey, call, stubFetch, uniq } from "./tenant-helpers";

let ownerId = "";
let adminKey = ""; // 实例级「可管理 IAM」密钥
let plainDefaultKey = ""; // 默认租户普通密钥（无 allowIam）
let fetchStub: ReturnType<typeof stubFetch>;

before(async () => {
  const owner = await seedOwner();
  ownerId = owner.id;
  adminKey = (await makeKey({ userId: ownerId, tenantId: DEFAULT_TENANT_ID, allowIam: true })).raw;
  plainDefaultKey = (await makeKey({ userId: ownerId, tenantId: DEFAULT_TENANT_ID })).raw;
  fetchStub = stubFetch();
});

after(async () => {
  fetchStub.restore();
  await prisma.$disconnect();
});

/** 经租户管理 API 开通一个带 Webhook 分组/渠道/模板与发送密钥的租户 */
async function provision(ref: string, hookUrl: string) {
  const t = await call(tenantsRoute.POST, {
    method: "POST",
    key: adminKey,
    body: { name: `WS ${ref}`, externalRef: ref },
  });
  assert.equal(t.status, 201, JSON.stringify(t.json));
  const tenantId = t.json.tenant.id as string;
  const p = { id: tenantId };

  const g = await call(tGroupsRoute.POST, {
    method: "POST",
    key: adminKey,
    params: p,
    body: { method: "WEBHOOK", code: "alerts", name: "告警" },
  });
  assert.equal(g.status, 201, JSON.stringify(g.json));

  const c = await call(tChannelsRoute.POST, {
    method: "POST",
    key: adminKey,
    params: p,
    body: { group: "alerts", provider: "WEBHOOK", name: "hook", config: { url: hookUrl, secret: "s3cr3t" } },
  });
  assert.equal(c.status, 201, JSON.stringify(c.json));

  const tpl = await call(tTemplatesRoute.POST, {
    method: "POST",
    key: adminKey,
    params: p,
    body: { code: "welcome", name: "欢迎", method: "WEBHOOK", group: "alerts", content: "Hi {{name}}" },
  });
  assert.equal(tpl.status, 201, JSON.stringify(tpl.json));

  const k = await call(tKeysRoute.POST, {
    method: "POST",
    key: adminKey,
    params: p,
    body: { name: "send key" },
  });
  assert.equal(k.status, 201, JSON.stringify(k.json));
  return {
    tenantId,
    key: k.json.apiKey as string,
    keyId: k.json.key.id as string,
    channelId: c.json.channel.id as string,
    groupId: g.json.group.id as string,
  };
}

test("tenantDb 自动注入 tenantId：跨租户按 id 读/改/删都落空", async () => {
  const a = tenantDb("tA_" + uniq("x"));
  const b = tenantDb("tB_" + uniq("x"));
  const g = await a.channelGroup.create({ data: { method: "WEBHOOK", code: "dup", name: "A" } });
  assert.notEqual(g.tenantId, DEFAULT_TENANT_ID);
  // 同编号在另一租户可再建（租户内唯一）
  await b.channelGroup.create({ data: { method: "WEBHOOK", code: "dup", name: "B" } });
  assert.equal(await b.channelGroup.findUnique({ where: { id: g.id } }), null);
  assert.equal((await b.channelGroup.findMany({ where: { code: "dup" } })).length, 1);
  await assert.rejects(b.channelGroup.update({ where: { id: g.id }, data: { name: "hacked" } }));
  assert.equal((await b.channelGroup.deleteMany({ where: { id: g.id } })).count, 0);
  // 调用方显式传别的 tenantId 也会被覆盖
  const forged = await b.channelGroup.create({
    data: { method: "WEBHOOK", code: "forged", name: "x", tenantId: g.tenantId },
  });
  assert.notEqual(forged.tenantId, g.tenantId);
  assert.equal((await a.channelGroup.findUnique({ where: { id: g.id } }))?.name, "A");
});

test("两个租户相同分组/模板编号互不干扰地发送", async () => {
  const A = await provision(uniq("stackenigma:wsA"), "https://93.184.216.34/hook-A");
  const B = await provision(uniq("stackenigma:wsB"), "https://93.184.216.35/hook-B");
  fetchStub.calls.length = 0;

  const ra = await call(sendRoute.POST, { method: "POST", key: A.key, body: { group: "alerts", content: "hello A" } });
  assert.equal(ra.status, 200, JSON.stringify(ra.json));
  assert.equal(ra.json.channelId, A.channelId);

  const rb = await call(sendRoute.POST, {
    method: "POST",
    key: B.key,
    body: { template: "welcome", variables: { name: "B" } },
  });
  assert.equal(rb.status, 200, JSON.stringify(rb.json));
  assert.equal(rb.json.channelId, B.channelId);
  assert.deepEqual(fetchStub.calls, ["https://93.184.216.34/hook-A", "https://93.184.216.35/hook-B"]);

  const logsA = await prisma.callLog.findMany({ where: { channelId: A.channelId } });
  assert.ok(logsA.length >= 1 && logsA.every((l) => l.tenantId === A.tenantId));
  const logsB = await prisma.callLog.findMany({ where: { channelId: B.channelId } });
  assert.ok(logsB.length >= 1 && logsB.every((l) => l.tenantId === B.tenantId));
});

test("租户 A 的密钥看不到也用不了租户 B 的分组/模板/日志", async () => {
  const A = await provision(uniq("ref-A"), "https://93.184.216.34/a");
  const B = await provision(uniq("ref-B"), "https://93.184.216.35/b");
  // B 独有的分组与模板
  await call(tGroupsRoute.POST, {
    method: "POST",
    key: adminKey,
    params: { id: B.tenantId },
    body: { method: "WEBHOOK", code: "b-only", name: "B only" },
  });
  await call(tTemplatesRoute.POST, {
    method: "POST",
    key: adminKey,
    params: { id: B.tenantId },
    body: { code: "b-tpl", name: "B tpl", method: "WEBHOOK", content: "x" },
  });

  const s1 = await call(sendRoute.POST, { method: "POST", key: A.key, body: { group: "b-only", content: "x" } });
  assert.equal(s1.status, 404);
  const s2 = await call(sendRoute.POST, { method: "POST", key: A.key, body: { template: "b-tpl" } });
  assert.equal(s2.status, 404);

  const groups = await call(groupsRoute.GET, { key: A.key });
  const codes = (groups.json.groups as { code: string }[]).map((g) => g.code);
  assert.deepEqual(codes, ["alerts"]);

  const tpls = await call(templatesRoute.GET, { key: A.key });
  assert.deepEqual((tpls.json.templates as { code: string }[]).map((t) => t.code), ["welcome"]);
  const one = await call(templatesRoute.GET, { key: A.key, path: "/?code=b-tpl" });
  assert.equal(one.status, 404);

  // 日志：B 发一条后，A 的日志里看不到
  await call(sendRoute.POST, { method: "POST", key: B.key, body: { group: "alerts", content: "b" } });
  const logsA = await call(tLogsRoute.GET, { key: adminKey, params: { id: A.tenantId } });
  assert.equal(logsA.status, 200);
  for (const l of logsA.json.logs as { channelId: string }[]) assert.notEqual(l.channelId, B.channelId);

  // whoami 带上租户信息
  const who = await call(whoamiRoute.GET, { key: A.key });
  assert.equal(who.json.tenant.id, A.tenantId);

  // 租户密钥不能管理租户，也不能按 id 读别的租户
  const forbid = await call(tenantsRoute.GET, { key: A.key });
  assert.equal(forbid.status, 403);
  const forbid2 = await call(tenantsRoute.GET, { key: plainDefaultKey });
  assert.equal(forbid2.status, 403);
});

test("租户内 IAM 账号只能看到本租户；租户管理员无实例级功能", async () => {
  const A = await provision(uniq("iam-A"), "https://93.184.216.34/a");
  const B = await provision(uniq("iam-B"), "https://93.184.216.35/b");
  const scopeA = { tenantId: A.tenantId, parentId: ownerId, roles: ["ADMIN", "IAM"] };
  const scopeB = { tenantId: B.tenantId, parentId: ownerId, roles: ["ADMIN", "IAM"] };
  const ua = await createIamUser(scopeA, { username: uniq("ua"), features: ["channels"], role: "IAM" });
  const ub = await createIamUser(scopeB, { username: uniq("ub"), role: "ADMIN" });
  assert.ok(ua.ok && ub.ok);
  if (!ua.ok || !ub.ok) return;

  assert.equal(ua.user.tenantId, A.tenantId);
  assert.deepEqual((await listIamUsers(scopeA)).map((u) => u.id), [ua.user.id]);
  assert.equal(await findSubAccount(scopeA, ub.user.id), null);

  // 控制台数据访问按租户作用域：A 的用户看到的分组只有 A 的
  const groupsSeenByA = await tenantDb(A.tenantId).channelGroup.findMany();
  assert.ok(groupsSeenByA.every((g) => g.tenantId === A.tenantId));
  assert.ok(!groupsSeenByA.some((g) => g.id === B.groupId));

  // 租户管理员：能用业务功能，但没有系统设置/租户管理；实例 OWNER 有
  const tenantAdmin = { role: "ADMIN", permissions: "{}", tenantId: B.tenantId };
  assert.equal(canAccessFeature(tenantAdmin, "channels"), true);
  assert.equal(canAccessFeature(tenantAdmin, "system"), false);
  assert.equal(canAccessFeature(tenantAdmin, "tenants"), false);
  assert.equal(canAccessFeature({ role: "OWNER", permissions: "{}", tenantId: DEFAULT_TENANT_ID }, "tenants"), true);

  // 租户限制：方式/功能取交集
  const limits = tenantLimitsOf({ methods: '["SMS","WEBHOOK"]', features: '["channels","logs"]' });
  const iam = { role: "IAM", permissions: '{"features":["channels","test"],"methods":["SMS","EMAIL"]}', limits };
  assert.deepEqual(allowedMethods(iam), ["SMS"]);
  assert.equal(canAccessFeature(iam, "test"), false);
  assert.equal(canAccessFeature(iam, "channels"), true);
  assert.deepEqual(allowedMethods({ role: "ADMIN", permissions: "{}", limits }), ["SMS", "WEBHOOK"]);

  // 旧 /api/v1/iam：租户密钥（开了 allowIam）只管本租户
  const tKey = await makeKey({ userId: ownerId, tenantId: A.tenantId, allowIam: true });
  const listed = await call(iamRoute.GET, { key: tKey.raw });
  assert.equal(listed.status, 200);
  assert.deepEqual((listed.json.accounts as { id: string }[]).map((a) => a.id), [ua.user.id]);

  // 默认租户不允许经 API 铸造 ADMIN（=实例管理员）
  const mint = await call(tUsersRoute.POST, {
    method: "POST",
    key: adminKey,
    params: { id: DEFAULT_TENANT_ID },
    body: { username: uniq("evil"), role: "ADMIN" },
  });
  assert.equal(mint.status, 400);
});

test("租户管理 API：CRUD、密钥轮换、暂停、配额、机密不回显、用量", async () => {
  const ref = uniq("stackenigma:crud");
  const T = await provision(ref, "https://93.184.216.34/c");
  const p = { id: T.tenantId };

  // 按 externalRef 定位
  const byRef = await call(tenantRoute.GET, { key: adminKey, params: { id: encodeURIComponent(ref) } });
  assert.equal(byRef.json.tenant.id, T.tenantId);

  // externalRef 重复 → 409 并带回已有租户
  const dup = await call(tenantsRoute.POST, { method: "POST", key: adminKey, body: { name: "x", externalRef: ref } });
  assert.equal(dup.status, 409);
  assert.equal(dup.json.tenant.id, T.tenantId);

  // 渠道机密字段不回显明文，只给 secrets 标记
  const ch = await call(tChannelRoute.GET, { key: adminKey, params: { ...p, channelId: T.channelId } });
  assert.equal(ch.json.channel.config.url, "https://93.184.216.34/c");
  assert.equal(ch.json.channel.secrets.secret, true);
  assert.ok(!JSON.stringify(ch.json).includes("s3cr3t"));
  const row = await prisma.channel.findUnique({ where: { id: T.channelId } });
  assert.ok(row?.config.includes("enc:v1:"));
  // PATCH config 合并：只改 url，secret 保留
  const pc = await call(tChannelRoute.PATCH, {
    method: "PATCH",
    key: adminKey,
    params: { ...p, channelId: T.channelId },
    body: { config: { url: "https://93.184.216.36/c2" } },
  });
  assert.equal(pc.json.channel.config.url, "https://93.184.216.36/c2");
  assert.equal(pc.json.channel.secrets.secret, true);
  // PATCH priority 改的是渠道本身（曾误写在修改密钥的函数里）
  const pp = await call(tChannelRoute.PATCH, {
    method: "PATCH",
    key: adminKey,
    params: { ...p, channelId: T.channelId },
    body: { priority: 7 },
  });
  assert.equal(pp.status, 200);
  assert.equal((await prisma.channel.findUnique({ where: { id: T.channelId } }))?.priority, 7);
  const badP = await call(tChannelRoute.PATCH, {
    method: "PATCH",
    key: adminKey,
    params: { ...p, channelId: T.channelId },
    body: { priority: -1 },
  });
  assert.equal(badP.status, 400);

  // 分组编号在租户内唯一
  const dupG = await call(tGroupsRoute.POST, {
    method: "POST",
    key: adminKey,
    params: p,
    body: { method: "WEBHOOK", code: "alerts", name: "dup" },
  });
  assert.equal(dupG.status, 409);
  const gPatch = await call(tGroupRoute.PATCH, {
    method: "PATCH",
    key: adminKey,
    params: { ...p, groupId: "alerts" },
    body: { name: "告警2" },
  });
  assert.equal(gPatch.json.group.name, "告警2");

  // 限定方式：租户只开 SMS 后，WEBHOOK 发送被拒
  await call(tenantRoute.PATCH, { method: "PATCH", key: adminKey, params: p, body: { methods: ["SMS"] } });
  const denied = await call(sendRoute.POST, { method: "POST", key: T.key, body: { group: "alerts", content: "x" } });
  assert.equal(denied.status, 403);
  await call(tenantRoute.PATCH, { method: "PATCH", key: adminKey, params: p, body: { methods: [] } });

  // 月配额
  const okSend = await call(sendRoute.POST, { method: "POST", key: T.key, body: { group: "alerts", content: "1" } });
  assert.equal(okSend.status, 200);
  await call(tenantRoute.PATCH, { method: "PATCH", key: adminKey, params: p, body: { monthlySendQuota: 1 } });
  const over = await call(sendRoute.POST, { method: "POST", key: T.key, body: { group: "alerts", content: "2" } });
  assert.equal(over.status, 429);
  assert.equal(over.json.code, "quota_exceeded");
  assert.ok(Number(over.headers.get("retry-after")) > 0);

  // 用量汇总
  const usage = await call(tUsageRoute.GET, { key: adminKey, params: p });
  assert.equal(usage.status, 200);
  assert.equal(usage.json.quota.usedThisMonth, 1);
  assert.equal(usage.json.quota.remaining, 0);
  assert.ok((usage.json.messages.daily as unknown[]).length >= 1);
  // 配额拉取：限制 + 已用/剩余 + 按方式 + 暂停状态 + 上游配额（渠道无快照字段时为空数组）
  const q = await call(tQuotaRoute.GET, { key: adminKey, params: p });
  assert.equal(q.status, 200);
  assert.equal(q.json.quota.limits.monthlySendQuota, 1);
  assert.equal(q.json.quota.sends.used, 1);
  assert.equal(q.json.quota.sends.exhausted, true);
  assert.equal(q.json.quota.sends.byMethod.WEBHOOK.success, 1);
  assert.equal(q.json.quota.suspended, false);
  // 上游额度：每个渠道一条（来自 ChannelQuota 快照；Webhook 无上游额度接口 → unsupported）
  assert.ok(Array.isArray(q.json.quota.channels.upstreamQuota));
  assert.equal(q.json.quota.channels.upstreamQuota[0].channelId, T.channelId);
  assert.equal(q.json.quota.channels.upstreamQuota[0].status, "unsupported");
  const list = await call(tenantsRoute.GET, { key: adminKey, path: `/?usage=1&externalRef=${encodeURIComponent(ref)}` });
  assert.equal(list.json.tenants[0].usage.usedThisMonth, 1);
  assert.equal(list.json.tenants[0].usage.remaining, 0);
  await call(tenantRoute.PATCH, { method: "PATCH", key: adminKey, params: p, body: { monthlySendQuota: null } });

  // 轮换：旧密钥失效，新密钥可用
  const rot = await call(tKeyRotateRoute.POST, { method: "POST", key: adminKey, params: { ...p, keyId: T.keyId } });
  assert.equal(rot.status, 200);
  const oldKey = await call(whoamiRoute.GET, { key: T.key });
  assert.equal(oldKey.status, 401);
  const newKey = await call(whoamiRoute.GET, { key: rot.json.apiKey });
  assert.equal(newKey.status, 200);

  // 暂停 → 密钥 403；恢复 → 可用
  await call(tenantRoute.PATCH, { method: "PATCH", key: adminKey, params: p, body: { status: "SUSPENDED" } });
  assert.equal((await call(whoamiRoute.GET, { key: rot.json.apiKey })).status, 403);
  await call(tenantRoute.PATCH, { method: "PATCH", key: adminKey, params: p, body: { status: "ACTIVE" } });
  assert.equal((await call(whoamiRoute.GET, { key: rot.json.apiKey })).status, 200);

  // 默认租户不可删/不可暂停
  assert.equal((await call(tenantRoute.DELETE, { method: "DELETE", key: adminKey, params: { id: DEFAULT_TENANT_ID } })).status, 400);

  // 删除租户：连同数据一并清除
  const del = await call(tenantRoute.DELETE, { method: "DELETE", key: adminKey, params: p });
  assert.equal(del.status, 200);
  assert.equal(await prisma.channelGroup.count({ where: { tenantId: T.tenantId } }), 0);
  assert.equal(await prisma.apiKey.count({ where: { tenantId: T.tenantId } }), 0);
  assert.equal((await call(whoamiRoute.GET, { key: rot.json.apiKey })).status, 401);
});

test("默认租户：旧库数据迁移后行为不变", async () => {
  // 模拟升级前就存在的数据：不带 tenantId 写入（列默认值 = default）
  const g = await prisma.channelGroup.create({ data: { method: "WEBHOOK", code: "legacy-hook", name: "旧分组" } });
  await prisma.channel.create({
    data: {
      groupId: g.id,
      provider: "WEBHOOK",
      name: "旧渠道",
      config: serializeConfig("WEBHOOK", { url: "https://93.184.216.40/legacy" }),
    },
  });
  assert.equal(g.tenantId, DEFAULT_TENANT_ID);
  assert.ok(await prisma.tenant.findUnique({ where: { id: DEFAULT_TENANT_ID } }));

  // 默认租户的老密钥照常按编号发送
  const r = await call(sendRoute.POST, {
    method: "POST",
    key: plainDefaultKey,
    body: { group: "legacy-hook", content: "still works" },
  });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const who = await call(whoamiRoute.GET, { key: plainDefaultKey });
  assert.equal(who.json.tenant.id, DEFAULT_TENANT_ID);
});

test("发现文档声明 tenancy: isolated", async () => {
  const r = await call(discoveryRoute.GET as never, {});
  assert.equal(r.status, 200);
  assert.equal(r.json.tenancy, "isolated");
  assert.match(String(r.json.tenants.apiBase), /\/api\/v1\/tenants$/);
});
