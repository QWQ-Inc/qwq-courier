import "server-only";
import { prisma } from "@/lib/db";

// 原子计数器（固定窗口），SQLite（≥3.35）与 PostgreSQL 通用：
//   INSERT … ON CONFLICT(id) DO UPDATE SET count = count + 1 [WHERE count < limit] RETURNING count
// 单条语句完成「检查 + 自增」，没有「先 COUNT 再发」的竞态，也不依赖进程内内存（多副本安全）。
// 租户：计数器按渠道 / 分组 / 租户 id（全局唯一 cuid）分键，本身不会串租户；tenantId 列用于归属与租户删除时清理。
// kind：rl = 渠道每分钟限速；use = 渠道近期用量（LEAST_USED）；trl = 租户每分钟限速。

import { DEFAULT_TENANT_ID } from "@/lib/tenancy/shared";

const MINUTE = 60_000;
const HOUR = 3_600_000;

function minuteBucket(now: number) {
  return Math.floor(now / MINUTE);
}
function hourBucket(now: number) {
  return Math.floor(now / HOUR);
}

/**
 * 占用渠道这一分钟的一个发送名额。返回 true = 已占到（可以发），false = 已达上限（应跳过该渠道）。
 * limit 为空 / ≤0 表示不限速。
 */
export async function tryConsumeChannelRate(
  channelId: string,
  limit: number | null | undefined,
  now = Date.now(),
  tenantId: string = DEFAULT_TENANT_ID,
): Promise<boolean> {
  return consumeMinuteSlot("rl", channelId, limit, now, tenantId);
}

/** 占用租户这一分钟的一个请求名额（租户级限速，所有密钥合计）。true = 可以受理 */
export async function tryConsumeTenantRate(
  tenantId: string,
  limit: number | null | undefined,
  now = Date.now(),
): Promise<boolean> {
  return consumeMinuteSlot("trl", tenantId, limit, now, tenantId);
}

async function consumeMinuteSlot(
  kind: "rl" | "trl",
  subject: string,
  limit: number | null | undefined,
  now: number,
  tenantId: string,
): Promise<boolean> {
  if (!limit || limit <= 0) return true;
  const bucket = minuteBucket(now);
  const id = `${kind}:${subject}:${bucket}`;
  const expires = bucket + 2;
  const rows = await prisma.$queryRaw<{ count: number | bigint }[]>`
    INSERT INTO "DispatchCounter" ("id", "tenantId", "kind", "subject", "bucket", "count", "expiresAt")
    VALUES (${id}, ${tenantId}, ${kind}, ${subject}, ${bucket}, 1, ${expires})
    ON CONFLICT ("id") DO UPDATE SET "count" = "DispatchCounter"."count" + 1
    WHERE "DispatchCounter"."count" < ${limit}
    RETURNING "count"`;
  return rows.length > 0;
}

/** 记一次渠道使用（按小时分桶），供 LEAST_USED 取「近 24 小时」用量 */
export async function bumpChannelUsage(
  channelId: string,
  now = Date.now(),
  tenantId: string = DEFAULT_TENANT_ID,
): Promise<void> {
  const bucket = hourBucket(now);
  const id = `use:${channelId}:${bucket}`;
  const expires = (bucket + 26) * 60; // 分钟编号
  await prisma.$executeRaw`
    INSERT INTO "DispatchCounter" ("id", "tenantId", "kind", "subject", "bucket", "count", "expiresAt")
    VALUES (${id}, ${tenantId}, 'use', ${channelId}, ${bucket}, 1, ${expires})
    ON CONFLICT ("id") DO UPDATE SET "count" = "DispatchCounter"."count" + 1`;
}

/** 各渠道近 windowHours 小时的发送次数（没有记录的为 0） */
// tenant: global —— 只按调用方给的渠道 id（已在本租户分组内查出）聚合
export async function recentChannelUsage(
  channelIds: string[],
  windowHours = 24,
  now = Date.now(),
): Promise<Map<string, number>> {
  const out = new Map<string, number>(channelIds.map((id) => [id, 0]));
  if (channelIds.length === 0) return out;
  const since = hourBucket(now) - windowHours + 1;
  const rows = await prisma.dispatchCounter.groupBy({
    by: ["subject"],
    where: { kind: "use", subject: { in: channelIds }, bucket: { gte: since } },
    _sum: { count: true },
  });
  for (const r of rows) out.set(r.subject, r._sum.count ?? 0);
  return out;
}

/** 原子推进分组的轮询指针，返回推进前的值（本次的起点） */
export async function nextRoundRobinCursor(groupId: string, tenantId: string = DEFAULT_TENANT_ID): Promise<number> {
  // 原生 SQL 不经 tenantDb 扩展：显式带上 tenantId 条件
  const rows = await prisma.$queryRaw<{ rrCursor: number | bigint }[]>`
    UPDATE "ChannelGroup" SET "rrCursor" = ("rrCursor" + 1) % 1000000
    WHERE "id" = ${groupId} AND "tenantId" = ${tenantId}
    RETURNING "rrCursor"`;
  const after = rows.length ? Number(rows[0].rrCursor) : 1;
  return (after + 999_999) % 1_000_000;
}

/** 清理过期计数器 */
export async function purgeExpiredCounters(now = Date.now()): Promise<number> {
  // tenant: global —— 过期清理
  const r = await prisma.dispatchCounter.deleteMany({ where: { expiresAt: { lt: minuteBucket(now) } } });
  return r.count;
}
