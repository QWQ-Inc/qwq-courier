import "server-only";
import { prisma } from "@/lib/db";
import { hitRateLimit } from "@/lib/rate-limit";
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

export type BudgetError = { status: number; error: string; code: string };

/**
 * 发送前的租户级额度检查：
 *  - 月配额：本自然月（UTC）该租户 API 来源成功发送条数 ≥ monthlySendQuota → 429 quota_exceeded
 *    （按 DB 计数，多副本共享；并发时可能略微超出几条）
 *  - 速率：每分钟请求数 ≥ rateLimitPerMin → 429 rate_limited
 *    （进程内计数，与测试密钥限速同一机制；多副本时为「每副本」上限）
 */
export async function checkTenantSendBudget(tenant: TenantRow): Promise<BudgetError | null> {
  if (tenant.rateLimitPerMin && tenant.rateLimitPerMin > 0) {
    if (hitRateLimit(`tenant:${tenant.id}`, tenant.rateLimitPerMin, 60_000)) {
      return {
        status: 429,
        code: "rate_limited",
        error: `超出租户限速（每分钟 ${tenant.rateLimitPerMin} 次）/ tenant rate limit exceeded`,
      };
    }
  }
  if (tenant.monthlySendQuota != null && tenant.monthlySendQuota >= 0) {
    // tenant: global —— 显式带 tenantId 的计数
    const used = await prisma.callLog.count({
      where: {
        tenantId: tenant.id,
        source: "API",
        status: "SUCCESS",
        createdAt: { gte: monthStartUtc() },
      },
    });
    if (used >= tenant.monthlySendQuota) {
      return {
        status: 429,
        code: "quota_exceeded",
        error: `本月发送额度已用完（${used}/${tenant.monthlySendQuota}）/ monthly send quota exceeded`,
      };
    }
  }
  return null;
}

/**
 * 彻底删除一个租户及其全部数据（默认租户不可删）。
 * 顺序：日志/任务 → 密钥 → 模板 → 渠道 → 分组 → 文件夹 → 授权码 → 用户 → 租户。
 */
export async function deleteTenantCascade(tenantId: string): Promise<Record<string, number>> {
  if (tenantId === DEFAULT_TENANT_ID) throw new Error("默认租户不可删除 / default tenant cannot be deleted");
  const where = { tenantId };
  // tenant: global —— 显式按 tenantId 批量删除
  const r = await prisma.$transaction([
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
