import "server-only";
import { prisma } from "./db";
import { hashApiKey } from "./hash";
import { getDefaultTestRateLimit } from "./settings";
import { clientIpFromRequest } from "./client-ip";
import { hitRateLimit } from "./rate-limit";
import { getTenant, type TenantRow } from "./tenancy/tenants";
import { tenantDb, type TenantDb } from "./tenancy/db";
import { DEFAULT_TENANT_ID, tenantLimitsOf } from "./tenancy/shared";

type ApiKeyRow = NonNullable<Awaited<ReturnType<typeof prisma.apiKey.findUnique>>>;

/** 已鉴权的密钥：附带其所属租户（所有业务查询都必须按 key.tenantId 过滤，见 keyDb） */
export type AuthedKey = ApiKeyRow & { tenant: TenantRow };

/** 鉴权失败的平台错误码（见 API.md §9）：unauthorized 401 / ip_not_allowed 403 / tenant_suspended 403 / rate_limited 429 */
export type ApiAuthCode = "unauthorized" | "ip_not_allowed" | "tenant_suspended" | "rate_limited" | "forbidden";

export type ApiAuthResult =
  | { ok: true; key: AuthedKey }
  | { ok: false; status: number; error: string; code: ApiAuthCode; retryAfterSec?: number };

/** 密钥所属租户的作用域数据访问（自动注入 tenantId） */
export function keyDb(key: { tenantId: string }): TenantDb {
  return tenantDb(key.tenantId);
}

export function getClientIp(req: Request): string | null {
  // 按可信代理跳数从右侧取真实客户端 IP，避免 X-Forwarded-For 最左段被伪造
  return clientIpFromRequest(req);
}

export function extractBearer(req: Request): string | null {
  const auth = req.headers.get("authorization");
  if (auth && auth.startsWith("Bearer ")) return auth.slice(7).trim();
  return null;
}

/** IAM 管理鉴权：密钥须开启 allowIam，且属主是 OWNER/ADMIN（非 IAM）。返回 parentId=属主id、tenantId=密钥所属租户 */
export async function authenticateIamKey(
  req: Request,
): Promise<
  | { ok: true; parentId: string; tenantId: string; key: AuthedKey }
  | { ok: false; status: number; error: string }
> {
  const auth = await authenticateApiKey(req);
  if (!auth.ok) return { ok: false, status: auth.status, error: auth.error };
  const key = auth.key;
  if (!key.allowIam) {
    return { ok: false, status: 403, error: "该密钥无 IAM 管理权限 / key not allowed to manage IAM" };
  }
  const owner = await prisma.user.findUnique({ where: { id: key.userId } });
  if (!owner || owner.role === "IAM" || owner.status !== "ACTIVE") {
    return { ok: false, status: 403, error: "密钥属主无权管理 IAM / key owner cannot manage IAM" };
  }
  return { ok: true, parentId: owner.id, tenantId: key.tenantId, key };
}

/**
 * 租户管理鉴权（外部平台把本实例当「源站」管理多个工作区用）：
 * 密钥须开启 allowIam、属于默认租户，且属主是默认租户的 OWNER/ADMIN（实例管理员）。
 * 租户内部签发的密钥即便开了 allowIam 也只能管本租户 IAM，不能管租户。
 */
export async function authenticateTenantAdminKey(
  req: Request,
): Promise<{ ok: true; ownerId: string; key: AuthedKey } | { ok: false; status: number; error: string }> {
  const auth = await authenticateIamKey(req);
  if (!auth.ok) return auth;
  if (auth.key.tenantId !== DEFAULT_TENANT_ID) {
    return { ok: false, status: 403, error: "租户密钥不能管理租户 / tenant keys cannot manage tenants" };
  }
  const owner = await prisma.user.findUnique({ where: { id: auth.parentId } });
  if (!owner || owner.tenantId !== DEFAULT_TENANT_ID) {
    return { ok: false, status: 403, error: "密钥属主不是实例管理员 / key owner is not an instance admin" };
  }
  return { ok: true, ownerId: owner.id, key: auth.key };
}

/** 密钥是否允许该分发方式（同时受所属租户允许的方式限制） */
export function keyAllowsMethod(
  key: Pick<ApiKeyRow, "scopeType" | "scopes"> & { tenant?: Pick<TenantRow, "methods" | "features"> | null },
  method: string,
): boolean {
  const tm = key.tenant ? tenantLimitsOf(key.tenant).methods : null;
  if (tm && !tm.includes(method)) return false;
  if (key.scopeType === "FULL") return true;
  try {
    const scopes = JSON.parse(key.scopes || "[]") as string[];
    return scopes.includes(method);
  } catch {
    return false;
  }
}

/** 校验请求头里的 Bearer API 密钥 */
export async function authenticateApiKey(req: Request): Promise<ApiAuthResult> {
  const raw = extractBearer(req);
  if (!raw) return { ok: false, status: 401, code: "unauthorized", error: "缺少 API 密钥 / missing API key" };
  return authenticateRawKey(raw, req);
}

/** 按原始密钥字符串校验（供兼容端点用，密钥来自 URL/body 而非 Bearer 头） */
export async function authenticateRawKey(raw: string, req: Request): Promise<ApiAuthResult> {
  if (!raw) return { ok: false, status: 401, code: "unauthorized", error: "缺少 API 密钥 / missing API key" };

  // tenant: global —— 密钥按全局唯一哈希定位，随后以其 tenantId 确定租户
  const row = await prisma.apiKey.findUnique({ where: { keyHash: hashApiKey(raw) } });
  if (!row || !row.enabled) {
    return { ok: false, status: 401, code: "unauthorized", error: "无效或已停用的密钥 / invalid or disabled key" };
  }
  const tenant = await getTenant(row.tenantId);
  if (!tenant) {
    return { ok: false, status: 401, code: "unauthorized", error: "无效或已停用的密钥 / invalid or disabled key" };
  }
  if (tenant.status !== "ACTIVE") {
    return { ok: false, status: 403, code: "tenant_suspended", error: "租户已暂停 / tenant suspended" };
  }
  const key: AuthedKey = { ...row, tenant };

  // 生产密钥：可信 IP 校验
  if (key.type === "PRODUCTION") {
    let allowed: string[] = [];
    try {
      allowed = JSON.parse(key.allowedIps || "[]");
    } catch {
      allowed = [];
    }
    if (allowed.length > 0) {
      const ip = getClientIp(req);
      if (!ip || !allowed.includes(ip)) {
        return {
          ok: false,
          status: 403,
          code: "ip_not_allowed",
          error: `IP 不在白名单 / IP not allowed: ${ip ?? "unknown"}`,
        };
      }
    }
  }

  // 测试密钥：慢速限制。用进程内原子计数（检查+自增无 await），消除并发 TOCTOU 竞态
  if (key.type === "TEST") {
    const limit = key.rateLimitPerMin ?? (await getDefaultTestRateLimit());
    if (limit && limit > 0 && hitRateLimit(`apikey:${key.id}`, limit, 60_000)) {
      return {
        ok: false,
        status: 429,
        code: "rate_limited",
        error: `超出测试密钥限速（每分钟 ${limit} 次）/ rate limit exceeded (${limit}/min)`,
        retryAfterSec: Math.max(1, 60 - new Date().getSeconds()),
      };
    }
  }

  return { ok: true, key };
}

/** 鉴权失败 → 统一 JSON 响应 { success:false, code, error }（429 带 Retry-After） */
export function authErrorResponse(auth: { status: number; error: string; code?: string; retryAfterSec?: number }) {
  const headers: Record<string, string> = {};
  if (auth.retryAfterSec) headers["Retry-After"] = String(auth.retryAfterSec);
  return Response.json(
    { success: false, code: auth.code ?? (auth.status === 401 ? "unauthorized" : "forbidden"), error: auth.error },
    { status: auth.status, headers },
  );
}
