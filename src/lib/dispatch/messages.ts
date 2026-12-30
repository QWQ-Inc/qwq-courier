import "server-only";
import { prisma } from "@/lib/db";
import { tenantDb, type TenantDb } from "@/lib/tenancy/db";
import { encryptSecret, decryptSecret } from "@/lib/hash";
import type { DispatchOutcome, AttemptRecord } from "./engine";
import type { DispatchPayload } from "./types";
import { maskRecipient } from "./mask";
import { dispatchConfig } from "./config";

// 消息记录：每个发送目标一条，记录状态流转与每次渠道尝试。
// 状态：queued → sending → sent → delivered（回执）/ failed / bounced（回执）
// 隐私：默认只存脱敏接收方，不存正文；异步排队期间的载荷加密暂存，终态后立即清空。
// 租户：消息 / 尝试 / 回调都带 tenantId，读写一律经 tenantDb(tenantId)；
//       只有「过期清理」与「worker 认领」是跨租户的（tenant: global，见各处注释）。

export type MessageStatus = "queued" | "sending" | "sent" | "delivered" | "failed" | "bounced";
export const MESSAGE_STATUSES: MessageStatus[] = ["queued", "sending", "sent", "delivered", "failed", "bounced"];
export const FINAL_STATUSES = new Set<string>(["sent", "delivered", "failed", "bounced"]);

/** 异步排队时加密保存的载荷（含目标定位信息） */
export type QueuedPayload = {
  target: { group?: string; template?: string };
  payload: DispatchPayload;
  requestIp?: string;
};

export function encryptPayload(p: QueuedPayload): string {
  return encryptSecret(JSON.stringify(p));
}

export function decryptPayload(s: string | null | undefined): QueuedPayload | null {
  if (!s) return null;
  const plain = decryptSecret(s);
  if (!plain) return null;
  try {
    return JSON.parse(plain) as QueuedPayload;
  } catch {
    return null;
  }
}

export async function createMessage(args: {
  tenantId: string;
  mode: "SYNC" | "ASYNC";
  status: MessageStatus;
  source: string;
  apiKeyId: string | null;
  method?: string | null;
  groupCode?: string | null;
  templateCode?: string | null;
  to?: string;
  content?: string;
  batchId?: string | null;
  targetIndex?: number | null;
  maxAttempts?: number;
  nextAttemptAt?: Date | null;
  queued?: QueuedPayload;
  callbackUrl?: string | null;
}) {
  return tenantDb(args.tenantId).message.create({
    data: {
      mode: args.mode,
      status: args.status,
      source: args.source,
      apiKeyId: args.apiKeyId,
      method: args.method ?? null,
      groupCode: args.groupCode ?? null,
      templateCode: args.templateCode ?? null,
      toMasked: maskRecipient(args.to),
      batchId: args.batchId ?? null,
      targetIndex: args.targetIndex ?? null,
      maxAttempts: args.maxAttempts ?? 1,
      nextAttemptAt: args.nextAttemptAt ?? null,
      payload: args.queued ? encryptPayload(args.queued) : null,
      body: dispatchConfig.storeBody && args.content ? args.content.slice(0, 10_000) : null,
      callbackUrl: args.callbackUrl ?? null,
    },
  });
}

async function saveAttempts(db: TenantDb, messageId: string, round: number, attempts: AttemptRecord[]) {
  if (attempts.length === 0) return;
  await db.messageAttempt.createMany({
    data: attempts.map((a) => ({
      messageId,
      round,
      channelId: a.channelId,
      channelName: a.channelName,
      provider: a.provider,
      ok: a.ok,
      permanent: a.permanent,
      skipped: a.skipped ?? null,
      errorCode: a.code ?? null,
      error: a.error ? a.error.slice(0, 500) : null,
      latencyMs: a.latencyMs ?? null,
      providerMessageId: a.providerMessageId ?? null,
    })),
  });
}

/**
 * 记录一轮分发结果。
 *  final=true：落终态（成功→sent，失败→failed）；
 *  final=false 且失败：保持 queued 并设置下次尝试时间（异步重试）。
 */
export async function finalizeMessage(
  msg: { id: string; tenantId: string },
  outcome: DispatchOutcome,
  opts: { round: number; final: boolean; nextAttemptAt?: Date },
) {
  const messageId = msg.id;
  const db = tenantDb(msg.tenantId);
  await saveAttempts(db, messageId, opts.round, outcome.attempts).catch(() => {});
  const now = new Date();
  const common = {
    attempts: opts.round,
    channelId: outcome.channelId ?? null,
    provider: outcome.provider ?? null,
    lockedBy: null,
    lockedUntil: null,
  };
  let status: MessageStatus;
  if (outcome.ok) {
    status = "sent";
    await db.message.update({
      where: { id: messageId },
      data: {
        ...common,
        status,
        providerMessageId: outcome.providerMessageId ?? null,
        errorCode: null,
        error: null,
        sentAt: now,
        completedAt: now,
        payload: null,
        nextAttemptAt: null,
      },
    });
  } else if (opts.final) {
    status = "failed";
    await db.message.update({
      where: { id: messageId },
      data: {
        ...common,
        status,
        errorCode: outcome.code ?? null,
        error: (outcome.error ?? "failed").slice(0, 1000),
        completedAt: now,
        payload: null,
        nextAttemptAt: null,
      },
    });
  } else {
    status = "queued";
    await db.message.update({
      where: { id: messageId },
      data: {
        ...common,
        status,
        errorCode: outcome.code ?? null,
        error: (outcome.error ?? "failed").slice(0, 1000),
        nextAttemptAt: opts.nextAttemptAt ?? now,
      },
    });
  }
  if (FINAL_STATUSES.has(status)) await notifyStatus(msg.tenantId, messageId).catch(() => {});
  return status;
}

/** 消息到终态时，若调用方给了回调地址，排一条状态回调（真正投递由 worker 完成，失败重试） */
export async function notifyStatus(tenantId: string, messageId: string) {
  const db = tenantDb(tenantId);
  const m = await db.message.findUnique({ where: { id: messageId } });
  if (!m || !m.callbackUrl) return;
  const event = {
    event: "message.status",
    messageId: m.id,
    batchId: m.batchId,
    status: m.status,
    method: m.method,
    group: m.groupCode,
    template: m.templateCode,
    to: m.toMasked,
    channelId: m.channelId,
    provider: m.provider,
    providerMessageId: m.providerMessageId,
    code: m.errorCode,
    error: m.error,
    attempts: m.attempts,
    occurredAt: new Date().toISOString(),
  };
  await db.webhookDelivery.create({
    data: {
      messageId: m.id,
      apiKeyId: m.apiKeyId,
      url: m.callbackUrl,
      event: "message.status",
      payload: JSON.stringify(event),
    },
  });
  // 通知本进程 worker 尽快投递（懒加载，避免循环依赖）
  import("./queue").then((q) => q.wakeWorker()).catch(() => {});
}

type MessageWithAttempts = NonNullable<Awaited<ReturnType<typeof loadMessage>>>;

export function loadMessage(db: TenantDb, id: string) {
  return db.message.findUnique({
    where: { id },
    include: { attemptLog: { orderBy: { createdAt: "asc" } } },
  });
}

/** 对外输出（API）：不含载荷 / 回调地址等内部字段 */
export function serializeMessage(m: Omit<MessageWithAttempts, "attemptLog"> & { attemptLog?: MessageWithAttempts["attemptLog"] }) {
  return {
    id: m.id,
    batchId: m.batchId,
    targetIndex: m.targetIndex,
    status: m.status,
    mode: m.mode.toLowerCase(),
    source: m.source,
    method: m.method,
    group: m.groupCode,
    template: m.templateCode,
    to: m.toMasked,
    attempts: m.attempts,
    maxAttempts: m.maxAttempts,
    nextAttemptAt: m.status === "queued" ? (m.nextAttemptAt?.toISOString() ?? null) : null,
    channelId: m.channelId,
    provider: m.provider,
    providerMessageId: m.providerMessageId,
    code: m.errorCode,
    error: m.error,
    ...(m.body ? { content: m.body } : {}),
    createdAt: m.createdAt.toISOString(),
    updatedAt: m.updatedAt.toISOString(),
    sentAt: m.sentAt?.toISOString() ?? null,
    deliveredAt: m.deliveredAt?.toISOString() ?? null,
    completedAt: m.completedAt?.toISOString() ?? null,
    ...(m.attemptLog
      ? {
          attemptLog: m.attemptLog.map((a) => ({
            round: a.round,
            channelId: a.channelId,
            channelName: a.channelName,
            provider: a.provider,
            ok: a.ok,
            permanent: a.permanent,
            skipped: a.skipped,
            code: a.errorCode,
            error: a.error,
            latencyMs: a.latencyMs,
            providerMessageId: a.providerMessageId,
            at: a.createdAt.toISOString(),
          })),
        }
      : {}),
  };
}

/**
 * 应用一条服务商送达回执。只做「向前」的状态迁移：
 *  sent/sending/queued → delivered | failed | bounced；已 delivered 的不再改成失败（迟到的重复回执）。
 */
export async function applyReceipt(args: {
  /** 渠道所属租户（回执入口按渠道 id 定位后传入）：只在该租户的消息里匹配 */
  tenantId: string;
  channelId: string;
  providerMessageId: string;
  status: "delivered" | "failed" | "bounced";
  code?: string;
  error?: string;
}): Promise<boolean> {
  const db = tenantDb(args.tenantId);
  const m = await db.message.findFirst({
    where: { providerMessageId: args.providerMessageId, channelId: args.channelId },
    orderBy: { createdAt: "desc" },
  });
  if (!m) return false;
  if (m.status === "delivered" || m.status === "bounced") return true;
  // 注意：failed → delivered 允许（迟到的成功回执以回执为准）
  const now = new Date();
  const r = await db.message.updateMany({
    where: { id: m.id, status: m.status },
    data: {
      status: args.status,
      ...(args.status === "delivered"
        ? { deliveredAt: now, errorCode: null, error: null }
        : { errorCode: args.code ?? args.status, error: (args.error ?? args.status).slice(0, 1000) }),
      completedAt: m.completedAt ?? now,
    },
  });
  if (r.count > 0) await notifyStatus(args.tenantId, m.id).catch(() => {});
  return true;
}

/** 按保留期清理旧消息（0 = 不清理） */
export async function purgeOldMessages(now = Date.now()): Promise<number> {
  const days = dispatchConfig.retentionDays;
  if (!days) return 0;
  const before = new Date(now - days * 86_400_000);
  // tenant: global —— 按保留期清理所有租户的旧消息
  const r = await prisma.message.deleteMany({ where: { createdAt: { lt: before } } });
  await prisma.webhookDelivery.deleteMany({ where: { createdAt: { lt: before } } }).catch(() => {});
  return r.count;
}
