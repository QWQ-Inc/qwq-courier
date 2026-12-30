import "server-only";
import { prisma } from "./db";
import { DEFAULT_TENANT_ID } from "./tenancy/shared";

type AuditUser = {
  id: string;
  username: string;
  displayName: string | null;
  tenantId?: string;
  activeTenantId?: string;
} | null;

/**
 * 记录一条后台操作（审计日志）。失败不影响主流程。
 * 记到「当前操作的租户」：显式 tenantId > 用户当前租户 > 用户所属租户 > 默认租户。
 */
export async function logOperation(user: AuditUser, action: string, target?: string, tenantId?: string) {
  try {
    await prisma.auditLog.create({
      data: {
        tenantId: tenantId ?? user?.activeTenantId ?? user?.tenantId ?? DEFAULT_TENANT_ID,
        userId: user?.id ?? null,
        userName: user ? user.displayName ?? user.username : null,
        action,
        target: target ?? null,
      },
    });
  } catch {
    // 审计写入失败时静默，不影响主操作
  }
}
