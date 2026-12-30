import "server-only";
import { prisma } from "@/lib/db";
import { tryConsumeTenantRate } from "@/lib/dispatch/counters";
import { DEFAULT_TENANT_ID, monthStartUtc } from "./shared";

export type TenantRow = NonNullable<Awaited<ReturnType<typeof prisma.tenant.findUnique>>>;

let defaultEnsured = false;

/** 确保默认租户存在（启动期与首次使用时调用，幂等）。旧库升级后所有数据的 tenantId 默认就是它。 */
export async function ensureDefaultTenant(): Promise<TenantRow> {
  const existing = await prisma.tenant.findUnique({ where: { id: DEFAULT_TENANT_ID } });
  if (existing) {
    defaultEnsured = true;
    return existing;
  }
  const t = await prisma.tenant.upsert({
    where: { id: DEFAULT_TENANT_ID },
    create: { id: DEFAULT_TENANT_ID, name: "默认租户 / Default" },
    update: {},
  });
  defaultEnsured = true;
  return t;
}

/** 取租户；默认租户缺失时自动补建（旧库首次升级）。 */
export async function getTenant(id: string): Promise<TenantRow | null> {
  if (id === DEFAULT_TENANT_ID && !defaultEnsured) return ensureDefaultTenant();
  return prisma.tenant.findUnique({ where: { id } });
}

/** 按 id 或 externalRef 定位租户（外部平台常只记得自己的工作区引用） */
export async function findTenantByIdOrRef(idOrRef: string): Promise<TenantRow | null> {
  const key = decodeURIComponent(idOrRef || "").trim();
  if (!key) return null;
  const byId = await getTenant(key);
  if (byId) return byId;
  return prisma.tenant.findUnique({ where: { externalRef: key } });
}

export type BudgetError = {
  status: number;
  error: string;
  code: "tenant_rate_limited" | "quota_exceeded";
  /** 建议的重试等待秒数（响应头 Retry-After） */
  retryAfterSec: number;
};

/**
 * 月配额的计数口径（与异步队列 / 容灾重试组合后的约定）：
 *   「本自然月（UTC）该租户 API 来源、已受理且没有最终失败的消息条数」
 *   = Message 表里 source=API、createdAt ≥ 月初、status ≠ failed 的行数。
 *  - 受理即计数：同步发送开始前、异步入队时就占用额度（排队中的消息也算），不会因为异步积压而超发；
 *  - 最终失败即退还：消息落终态 failed（永久失败或重试耗尽）后不再计入；
 *  - 多目标请求按目标条数计；同一条消息的多次渠道尝试 / 异步重试只算一条；
 *  - 退信 bounced 仍计入（服务商已受理）；控制台测试（source=TEST）不计入。
 */
export async function monthlySendsUsed(tenantId: string, now = new Date()): Promise<number> {
  // tenant: global —— 显式带 tenantId 的计数
  return prisma.message.count({
    where: { tenantId, source: "API", createdAt: { gte: monthStartUtc(now) }, status: { not: "failed" } },
  });
}

/** 全部租户本月用量（实例管理员总览 / 租户列表 usage=1 用），口径同 monthlySendsUsed */
export async function monthlySendsUsedByTenant(now = new Date()): Promise<Map<string, number>> {
  // tenant: global —— 实例管理员视角，按 tenantId 分组统计
  const rows = await prisma.message.groupBy({
    by: ["tenantId"],
    where: { source: "API", createdAt: { gte: monthStartUtc(now) }, status: { not: "failed" } },
    _count: { _all: true },
  });
  return new Map(rows.map((r) => [r.tenantId, r._count._all]));
}

// 同一进程内按租户串行化「检查配额 + 建消息记录」，消除并发请求一起越过额度的竞态。
// 多副本（Postgres）时各副本之间仍可能在极端并发下略超几条。
const tenantLocks = new Map<string, Promise<unknown>>();
async function withTenantLock<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
  const prev = tenantLocks.get(tenantId) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  const tail = run.catch(() => {});
  tenantLocks.set(tenantId, tail);
  try {
    return await run;
  } finally {
    if (tenantLocks.get(tenantId) === tail) tenantLocks.delete(tenantId);
  }
}

function secondsUntilNextMinute(now = Date.now()) {
  return Math.max(1, Math.ceil((60_000 - (now % 60_000)) / 1000));
}
function secondsUntilNextMonth(now = new Date()) {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}

/**
 * 发送受理前的租户级额度检查 + 占用（在租户锁内执行 create，create 里建消息记录即占用月配额）：
 *  - 速率：每分钟请求数 ≥ rateLimitPerMin → 429 tenant_rate_limited
 *    （数据库原子计数器，与渠道限速同一机制，多副本共享；一次请求计 1 次，不论目标数）
 *  - 月配额：本月已用 + 本次目标数 > monthlySendQuota → 429 quota_exceeded（整个请求拒绝，不部分发送）
 */
export async function reserveTenantSends<T>(
  tenant: TenantRow,
  count: number,
  create: () => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; error: BudgetError }> {
  if (tenant.rateLimitPerMin && tenant.rateLimitPerMin > 0) {
    const allowed = await tryConsumeTenantRate(tenant.id, tenant.rateLimitPerMin).catch(() => true);
    if (!allowed) {
      return {
        ok: false,
        error: {
          status: 429,
          code: "tenant_rate_limited",
          error: `超出租户限速（每分钟 ${tenant.rateLimitPerMin} 次）/ tenant rate limit exceeded`,
          retryAfterSec: secondsUntilNextMinute(),
        },
      };
    }
  }
  const quota = tenant.monthlySendQuota;
  if (quota == null || quota < 0) return { ok: true, value: await create() };
  return withTenantLock(tenant.id, async () => {
    const used = await monthlySendsUsed(tenant.id);
    if (used + count > quota) {
      return {
        ok: false as const,
        error: {
          status: 429,
          code: "quota_exceeded" as const,
          error: `本月发送额度不足（已用 ${used}/${quota}，本次 ${count} 条）/ monthly send quota exceeded`,
          retryAfterSec: secondsUntilNextMonth(),
        },
      };
    }
    return { ok: true as const, value: await create() };
  });
}

/**
 * 彻底删除一个租户及其全部数据（默认租户不可删）。
 * 顺序：消息/回调/计数/额度快照 → 日志/任务 → 密钥 → 模板 → 渠道 → 分组 → 文件夹 → 授权码 → 用户 → 租户。
 */
export async function deleteTenantCascade(tenantId: string): Promise<Record<string, number>> {
  if (tenantId === DEFAULT_TENANT_ID) throw new Error("默认租户不可删除 / default tenant cannot be deleted");
  const where = { tenantId };
  // tenant: global —— 显式按 tenantId 批量删除
  const r = await prisma.$transaction([
    // 分发可靠性相关（消息 / 尝试 / 幂等 / 回调 / 计数 / 上游额度快照）
    prisma.messageAttempt.deleteMany({ where }),
    prisma.message.deleteMany({ where }),
    prisma.idempotencyKey.deleteMany({ where }),
    prisma.webhookDelivery.deleteMany({ where }),
    prisma.dispatchCounter.deleteMany({ where }),
    prisma.channelQuota.deleteMany({ where }),
    prisma.callLog.deleteMany({ where }),
    prisma.auditLog.deleteMany({ where }),
    prisma.faxJob.deleteMany({ where }),
    prisma.voiceCall.deleteMany({ where }),
    prisma.apiKey.deleteMany({ where }),
    prisma.template.deleteMany({ where }),
    prisma.channel.deleteMany({ where }),
    prisma.channelGroup.deleteMany({ where }),
    prisma.folder.deleteMany({ where }),
    prisma.connectCode.deleteMany({ where }),
    // 先断开子账号的 parent 关系，再删用户
    prisma.user.updateMany({ where, data: { parentId: null } }),
    prisma.user.deleteMany({ where }),
    prisma.tenant.delete({ where: { id: tenantId } }),
  ]);
  const names = [
    "messageAttempts",
    "messages",
    "idempotencyKeys",
    "webhookDeliveries",
    "counters",
    "channelQuotas",
    "callLogs",
    "auditLogs",
    "faxJobs",
    "voiceCalls",
    "apiKeys",
    "templates",
    "channels",
    "groups",
    "folders",
    "connectCodes",
    "_",
    "users",
  ];
  const out: Record<string, number> = {};
  names.forEach((n, i) => {
    if (n !== "_") out[n] = (r[i] as { count: number }).count;
  });
  return out;
}
