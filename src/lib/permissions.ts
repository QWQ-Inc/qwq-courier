// IAM 权限（纯函数，服务端/客户端通用）
import { DEFAULT_TENANT_ID, type TenantLimits } from "./tenancy/shared";

export const IAM_FEATURES = ["channels", "templates", "fax", "voice", "test", "apiKeys", "logs"] as const;
export type IamFeature = (typeof IAM_FEATURES)[number];

/** 仅实例管理员（默认租户里的 OWNER/ADMIN）可用的功能 */
export const INSTANCE_FEATURES = ["system", "tenants"] as const;

export type Permissions = { features: string[]; methods: string[] };

/**
 * 权限判断用的用户视图。tenantId / limits 可选：缺省视为默认租户、不受租户限制（兼容旧调用）。
 * limits 是「当前所在租户」对用户的限制（见 tenancy/shared.ts tenantLimitsOf）。
 */
export type PermUser = {
  role: string;
  permissions: string;
  tenantId?: string | null;
  limits?: TenantLimits | null;
};

export function parsePermissions(json: string | null | undefined): Permissions {
  try {
    const p = JSON.parse(json || "{}");
    return {
      features: Array.isArray(p.features) ? p.features.map(String) : [],
      methods: Array.isArray(p.methods) ? p.methods.map(String) : [],
    };
  } catch {
    return { features: [], methods: [] };
  }
}

/**
 * 某用户能否访问某功能。
 *  - system/tenants：仅实例管理员（默认租户的 OWNER/ADMIN）。
 *  - home/settings：所有人开放。
 *  - 其余：先受所在租户的 features 限制，再按角色（OWNER/ADMIN 全开，IAM 看勾选）。
 */
export function canAccessFeature(user: PermUser, feature: string): boolean {
  if ((INSTANCE_FEATURES as readonly string[]).includes(feature)) {
    return user.role !== "IAM" && (user.tenantId ?? DEFAULT_TENANT_ID) === DEFAULT_TENANT_ID;
  }
  if (feature === "home" || feature === "settings") return true;
  const tf = user.limits?.features;
  if (tf && !tf.includes(feature)) return false;
  if (user.role !== "IAM") return true;
  return parsePermissions(user.permissions).features.includes(feature);
}

/** 该用户可管理的分发方式列表；null 表示不限制。取「IAM 勾选」与「租户允许」的交集。 */
export function allowedMethods(user: PermUser): string[] | null {
  const own = user.role !== "IAM" ? null : parsePermissions(user.permissions).methods;
  const mine = own && own.length > 0 ? own : null;
  const tm = user.limits?.methods ?? null;
  if (mine === null) return tm;
  if (tm === null) return mine;
  const inter = mine.filter((m) => tm.includes(m));
  // 交集为空：用一个不存在的方式表达「什么都不能用」（null 会被理解成不限制）
  return inter.length > 0 ? inter : ["__none__"];
}

/** 该用户能否操作某分发方式 */
export function canUseMethod(user: PermUser, method: string): boolean {
  const allowed = allowedMethods(user);
  return allowed === null || allowed.includes(method);
}
