import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { prisma } from "./db";
import { SESSION_COOKIE, verifySessionToken, createSessionToken, type SessionPayload } from "./session";
import { canAccessFeature } from "./permissions";
import { DEFAULT_TENANT_ID, isInstanceAdminRole, tenantLimitsOf, type TenantLimits } from "./tenancy/shared";
import { getTenant } from "./tenancy/tenants";
import { tenantDb, type TenantDb } from "./tenancy/db";

/** 实例管理员「当前操作的租户」Cookie（仅实例管理员生效；其他用户永远在自己的租户里） */
export const ACTIVE_TENANT_COOKIE = "qwq_tenant";

/** 读取当前会话（未登录返回 null）——仅解 Cookie，不查库 */
export async function getSession(): Promise<SessionPayload | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return verifySessionToken(token);
}

type UserRow = NonNullable<Awaited<ReturnType<typeof prisma.user.findUnique>>>;

/** 当前用户 + 租户上下文 */
export type CurrentUser = UserRow & {
  /** 当前操作的租户（普通用户=所属租户；实例管理员=切换到的租户，默认 default） */
  activeTenantId: string;
  activeTenantName: string;
  /** 当前租户对用户的限制（方式/功能），交给 permissions.ts 判断 */
  limits: TenantLimits;
  /** 默认租户里的 OWNER/ADMIN：可管系统设置、切换/管理全部租户 */
  instanceAdmin: boolean;
};

/** 读取当前登录用户（查库，未登录返回 null）。所属租户被暂停的用户视为无法登录。 */
export async function getCurrentUser(): Promise<CurrentUser | null> {
  const session = await getSession();
  if (!session) return null;
  const user = await prisma.user.findUnique({ where: { id: session.uid } });
  if (!user || user.status !== "ACTIVE") return null;

  const instanceAdmin = isInstanceAdminRole(user);
  let activeTenantId = user.tenantId || DEFAULT_TENANT_ID;
  if (instanceAdmin) {
    const store = await cookies();
    const wanted = store.get(ACTIVE_TENANT_COOKIE)?.value;
    if (wanted && wanted !== DEFAULT_TENANT_ID) activeTenantId = wanted;
  }

  let tenant = await getTenant(activeTenantId);
  if (!tenant && activeTenantId !== DEFAULT_TENANT_ID && instanceAdmin) {
    // 切换到的租户已被删除：回落到默认租户
    activeTenantId = DEFAULT_TENANT_ID;
    tenant = await getTenant(DEFAULT_TENANT_ID);
  }
  if (!tenant) return null;
  // 非实例管理员：所属租户暂停即不能使用后台
  if (!instanceAdmin && tenant.status !== "ACTIVE") return null;

  return {
    ...user,
    activeTenantId,
    activeTenantName: tenant.name,
    limits: tenantLimitsOf(tenant),
    instanceAdmin,
  };
}

/** 页面/动作里要求必须登录，否则跳登录页 */
export async function requireUser(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return user;
}

/** 页面里要求登录且有该功能权限，IAM 无权则跳回首页 */
export async function requireFeature(feature: string): Promise<CurrentUser> {
  const user = await requireUser();
  if (!canAccessFeature(user, feature)) redirect("/");
  return user;
}

/** 当前用户所在租户的作用域数据访问（自动注入 tenantId） */
export function dbFor(user: { activeTenantId: string }): TenantDb {
  return tenantDb(user.activeTenantId);
}

/** 便捷：要求登录（可选功能权限），并返回 { user, db } */
export async function requireScope(feature?: string): Promise<{ user: CurrentUser; db: TenantDb }> {
  const user = feature ? await requireFeature(feature) : await requireUser();
  return { user, db: dbFor(user) };
}

/** 登录成功后写入会话 Cookie */
export async function setSession(payload: SessionPayload) {
  const token = await createSessionToken(payload);
  const store = await cookies();
  store.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 7,
  });
}

/** 退出登录 */
export async function clearSession() {
  const store = await cookies();
  store.delete(SESSION_COOKIE);
  store.delete(ACTIVE_TENANT_COOKIE);
}
