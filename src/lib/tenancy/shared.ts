// 租户隔离的纯常量/纯函数（服务端、客户端通用，不引入 prisma）。

/** 默认租户 id：单租户部署下全部数据都在这里；实例拥有者/管理员也属于它。 */
export const DEFAULT_TENANT_ID = "default";

/** 租户对其内用户的限制（null = 不限制） */
export type TenantLimits = { features: string[] | null; methods: string[] | null };

export const NO_LIMITS: TenantLimits = { features: null, methods: null };

function jsonList(raw: string | null | undefined): string[] | null {
  try {
    const v = JSON.parse(raw || "[]");
    if (!Array.isArray(v)) return null;
    const list = v.map(String).filter(Boolean);
    return list.length > 0 ? list : null;
  } catch {
    return null;
  }
}

/** 从 Tenant 行解析出限制（methods/features 存 JSON 数组；空数组 = 不限） */
export function tenantLimitsOf(t: { methods: string; features: string } | null | undefined): TenantLimits {
  if (!t) return NO_LIMITS;
  return { methods: jsonList(t.methods), features: jsonList(t.features) };
}

/** 是否「实例管理员」：默认租户里的 OWNER/ADMIN。只有他们能管系统设置、切换/管理全部租户。 */
export function isInstanceAdminRole(user: { role: string; tenantId?: string | null }): boolean {
  return user.role !== "IAM" && (user.tenantId ?? DEFAULT_TENANT_ID) === DEFAULT_TENANT_ID;
}

/** 当月（UTC）起点：配额按自然月计算 */
export function monthStartUtc(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}
