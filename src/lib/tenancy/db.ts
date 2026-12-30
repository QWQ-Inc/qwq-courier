import "server-only";
import { prisma } from "@/lib/db";
import { DEFAULT_TENANT_ID } from "./shared";

// 租户作用域数据访问：tenantDb(tenantId) 返回一个 Prisma 扩展客户端，
// 对「租户自有模型」的每一次查询/写入自动注入 tenantId —— 调用方忘了写过滤也不会串租户。
//
//  - 读/改/删（where 类操作）：where 追加 tenantId（Prisma 5+ 的 findUnique/update/delete
//    也接受额外非唯一过滤，查不到即视为不存在 / P2025）。
//  - 新建：data 强制写入 tenantId（覆盖调用方传入的值）。
//  - upsert：where 与 create 都注入。
//
// ⚠️ 嵌套写（如 channelGroup.create({ data: { channels: { create: [...] } } })）不会被注入，
//    本仓库约定不对租户模型做嵌套 create；需要时分两步写。
// ⚠️ User 不在此列：登录按全局用户名/邮箱进行，用户查询在调用处显式按 tenantId 过滤。
// 需要跨租户的全局访问（入站 webhook / 送达回执按渠道 id 定位、后台 worker 认领到期任务与过期清理、
// 实例管理员总览、数据迁移）请直接用 `prisma`
// 并在旁边注释说明原因，便于审计（grep 「tenant: global」）。

export const TENANT_MODELS = new Set([
  "Folder",
  "ChannelGroup",
  "Channel",
  "Template",
  "ApiKey",
  "CallLog",
  "FaxJob",
  "VoiceCall",
  "AuditLog",
  "ConnectCode",
  // 分发可靠性：消息记录 / 渠道尝试 / 幂等键 / 计数器 / 状态回调 / 上游额度快照
  "Message",
  "MessageAttempt",
  "IdempotencyKey",
  "DispatchCounter",
  "WebhookDelivery",
  "ChannelQuota",
]);

const WHERE_OPS = new Set([
  "findUnique",
  "findUniqueOrThrow",
  "findFirst",
  "findFirstOrThrow",
  "findMany",
  "count",
  "aggregate",
  "groupBy",
  "update",
  "updateMany",
  "updateManyAndReturn",
  "delete",
  "deleteMany",
]);

type AnyArgs = Record<string, unknown> & {
  where?: Record<string, unknown>;
  data?: unknown;
  create?: Record<string, unknown>;
};

function inject(operation: string, args: unknown, tenantId: string): unknown {
  const a: AnyArgs = { ...((args ?? {}) as AnyArgs) };
  if (WHERE_OPS.has(operation)) {
    a.where = { ...(a.where ?? {}), tenantId };
  } else if (operation === "create") {
    a.data = { ...((a.data ?? {}) as Record<string, unknown>), tenantId };
  } else if (operation === "createMany" || operation === "createManyAndReturn") {
    a.data = Array.isArray(a.data)
      ? (a.data as Record<string, unknown>[]).map((d) => ({ ...d, tenantId }))
      : { ...((a.data ?? {}) as Record<string, unknown>), tenantId };
  } else if (operation === "upsert") {
    a.where = { ...(a.where ?? {}), tenantId };
    a.create = { ...(a.create ?? {}), tenantId };
  } else {
    // 未知操作：宁可拒绝也不要静默跨租户
    throw new Error(`tenantDb: unsupported operation ${operation}`);
  }
  return a;
}

function build(tenantId: string) {
  return prisma.$extends({
    name: "tenant-scope",
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          if (!TENANT_MODELS.has(model)) return query(args);
          return query(inject(operation, args, tenantId) as typeof args);
        },
      },
    },
  });
}

export type TenantDb = ReturnType<typeof build>;

const cache = new Map<string, TenantDb>();

/** 某租户的作用域客户端（按租户缓存，扩展客户端本身无状态、可复用） */
export function tenantDb(tenantId: string = DEFAULT_TENANT_ID): TenantDb {
  if (!tenantId) throw new Error("tenantDb: tenantId required");
  let c = cache.get(tenantId);
  if (!c) {
    c = build(tenantId);
    if (cache.size > 500) cache.clear();
    cache.set(tenantId, c);
  }
  return c;
}

/** 仅供测试：暴露注入逻辑 */
export const __injectForTest = inject;
