import "server-only";
import type { IamScope } from "@/lib/iam-core";
import { DEFAULT_TENANT_ID } from "./shared";

/**
 * 租户管理 API 管理账号的范围：非默认租户可管 ADMIN（租户管理员）+ IAM（子账号）；
 * 默认租户只允许 IAM —— 默认租户的 ADMIN 即「实例管理员」，绝不允许经 API 铸造。
 */
export function tenantUserScope(tenantId: string, ownerId: string): IamScope {
  return {
    tenantId,
    parentId: ownerId,
    roles: tenantId === DEFAULT_TENANT_ID ? ["IAM"] : ["ADMIN", "IAM"],
  };
}
