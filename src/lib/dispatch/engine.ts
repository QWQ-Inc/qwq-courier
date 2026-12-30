import "server-only";
import { prisma } from "@/lib/db";
import { tenantDb } from "@/lib/tenancy/db";
import type { TenantRow } from "@/lib/tenancy/tenants";
import { methodOfProvider } from "@/lib/constants";
import { resolveConfig } from "@/lib/comm/credentials";
import { runSender } from "./senders";
import { renderTemplate, type DispatchPayload, type SendResult } from "./types";
import { bumpChannelUsage, nextRoundRobinCursor, recentChannelUsage, tryConsumeChannelRate } from "./counters";
import { dispatchConfig } from "./config";
import { blockedByQuota } from "./quota";
import { createMessage, finalizeMessage } from "./messages";

type ChannelLike = { id: string; provider: string; config: string };

export type DispatchCtx = {
  /** 所属租户（必填）：分组/模板按「租户 + 编号」定位，渠道/计数/日志/消息都记到该租户 */
  tenantId: string;
  source?: string;
  groupCode?: string;
  templateCode?: string;
  apiKeyId?: string;
  requestIp?: string;
  /** 整体截止时间（epoch ms）。到点后不再尝试新渠道 */
  deadlineAt?: number;
  /** 单次尝试超时（缺省取配置） */
  attemptTimeoutMs?: number;
};

/** 一次「对某个渠道」的尝试记录 */
export type AttemptRecord = {
  channelId: string;
  channelName: string;
  provider: string;
  ok: boolean;
  permanent: boolean;
  /** rate_limited：本分钟名额已满；quota_exhausted：上游额度用尽 / 暂停发送；deadline：到截止时间未尝试 */
  skipped?: "rate_limited" | "quota_exhausted" | "deadline";
  code?: string;
  error?: string;
  latencyMs?: number;
  providerMessageId?: string;
};

/**
 * 平台错误码（响应体 `code` 字段）。
 *  group_not_found / template_not_found → 404
 *  group_disabled / template_disabled / no_available_channels → 409
 *  message_rejected（永久失败，换渠道无用）→ 422
 *  all_channels_failed / channels_rate_limited / channels_quota_exhausted / deadline_exceeded（临时）→ 503
 *  tenant_rate_limited（租户每分钟限速）/ quota_exceeded（租户本月发送额度）→ 429
 */
export type DispatchErrorCode =
  | "group_not_found"
  | "template_not_found"
  | "group_disabled"
  | "template_disabled"
  | "no_available_channels"
  | "message_rejected"
  | "all_channels_failed"
  | "channels_rate_limited"
  | "channels_quota_exhausted"
  | "deadline_exceeded"
  | "tenant_rate_limited"
  | "quota_exceeded";

export type DispatchOutcome = {
  ok: boolean;
  error?: string;
  info?: string;
  code?: DispatchErrorCode;
  channelId?: string;
  provider?: string;
  method?: string;
  status?: number;
  providerMessageId?: string;
  /** 永久失败（不要重试） */
  permanent?: boolean;
  /** 临时失败、值得稍后再试（异步队列据此决定是否排下一轮） */
  retryable?: boolean;
  attempts: AttemptRecord[];
  /** 消息记录 id（经 dispatchBy* 发送时会自动建记录） */
  messageId?: string;
  /** 429（租户限速 / 月配额）时建议的重试等待秒数 */
  retryAfterSec?: number;
};

type ChannelRow = Awaited<ReturnType<typeof prisma.channel.findMany>>[number];
type GroupRow = NonNullable<Awaited<ReturnType<typeof prisma.channelGroup.findUnique>>>;

function sleepResult(ms: number): { promise: Promise<SendResult>; cancel: () => void } {
  let t: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<SendResult>((resolve) => {
    t = setTimeout(
      () => resolve({ ok: false, error: `超时 / timeout after ${ms}ms`, code: "timeout" }),
      ms,
    );
  });
  return { promise, cancel: () => t && clearTimeout(t) };
}

/** 通过指定渠道发送，并记录用量与日志（带单次超时） */
export async function sendViaChannel(
  channel: ChannelLike,
  payload: DispatchPayload,
  ctx: DispatchCtx,
  opts: { timeoutMs?: number } = {},
): Promise<SendResult & { channelId: string; latencyMs: number }> {
  // 解密渠道凭证（机密字段以 enc:v1: 存储；历史明文原样返回）
  const config = resolveConfig(channel.config);
  const timeoutMs = Math.max(1, opts.timeoutMs ?? ctx.attemptTimeoutMs ?? dispatchConfig.attemptTimeoutMs);

  const started = Date.now();
  const ac = new AbortController();
  const timer = sleepResult(timeoutMs);
  // 兜底：任何渠道实现里未预料的异常都转成干净的失败结果，绝不让它冒泡成 500
  let result: SendResult;
  try {
    // 超时：既通过 signal 中止底层请求，也用计时器兜底（个别实现不认 signal）
    result = await Promise.race([
      runSender(channel.provider, config, payload, { signal: ac.signal, timeoutMs }),
      timer.promise,
    ]);
  } catch (e) {
    result = { ok: false, error: e instanceof Error ? e.message : "渠道发送异常 / sender crashed" };
  } finally {
    timer.cancel();
  }
  if (!result.ok && result.code === "timeout") ac.abort();
  const latencyMs = Date.now() - started;
  const method = methodOfProvider(channel.provider) ?? "WEBHOOK";

  const db = tenantDb(ctx.tenantId);
  await db.channel
    .update({
      where: { id: channel.id },
      data: { usageCount: { increment: 1 }, lastUsedAt: new Date() },
    })
    .catch(() => {});
  await bumpChannelUsage(channel.id, Date.now(), ctx.tenantId).catch(() => {});

  await db.callLog
    .create({
      data: {
        tenantId: ctx.tenantId,
        method,
        channelId: channel.id,
        groupCode: ctx.groupCode ?? null,
        templateCode: ctx.templateCode ?? null,
        source: ctx.source ?? "TEST",
        status: result.ok ? "SUCCESS" : "FAILED",
        errorMsg: result.ok ? null : (result.error ?? "failed").slice(0, 500),
        latencyMs,
        requestIp: ctx.requestIp ?? null,
        apiKeyId: ctx.apiKeyId ?? null,
      },
    })
    .catch(() => {});

  return { ...result, channelId: channel.id, latencyMs };
}

/**
 * 按分组策略给出「尝试顺序」（纯排序部分，便于单测）：
 *  - PRIORITY：按 priority 升序（数字小的先试），同优先级按创建时间
 *  - LEAST_USED：按近 24 小时用量升序（usage 由调用方给），再按 priority / 创建时间
 *  - ROUND_ROBIN：按权重展开后从 cursor 起排出不重复序列
 */
export function orderChannels<T extends { id: string; weight: number; priority: number; createdAt: Date }>(
  strategy: string,
  channels: T[],
  opts: { cursor?: number; usage?: Map<string, number> } = {},
): T[] {
  const byPriority = (a: T, b: T) =>
    a.priority - b.priority || a.createdAt.getTime() - b.createdAt.getTime();
  if (strategy === "PRIORITY") return [...channels].sort(byPriority);
  if (strategy === "LEAST_USED") {
    const u = opts.usage ?? new Map<string, number>();
    return [...channels].sort((a, b) => (u.get(a.id) ?? 0) - (u.get(b.id) ?? 0) || byPriority(a, b));
  }
  const base = [...channels].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const expanded: T[] = [];
  for (const ch of base) for (let i = 0; i < Math.max(1, ch.weight); i++) expanded.push(ch);
  if (expanded.length === 0) return [];
  const start = (opts.cursor ?? 0) % expanded.length;
  const seen = new Set<string>();
  const ordered: T[] = [];
  for (let i = 0; i < expanded.length; i++) {
    const ch = expanded[(start + i) % expanded.length];
    if (!seen.has(ch.id)) {
      seen.add(ch.id);
      ordered.push(ch);
    }
  }
  return ordered;
}

/** 按分组策略给出「尝试顺序」的可用渠道列表（用于容灾：失败自动换下一个） */
export async function selectChannelsForGroup(groupId: string, tenantId: string): Promise<ChannelRow[] | null> {
  // 分组按「租户 + id」定位：别的租户的分组 id 在这里查不到
  const group = await tenantDb(tenantId).channelGroup.findUnique({
    where: { id: groupId },
    include: { channels: { where: { enabled: true }, orderBy: { createdAt: "asc" } } },
  });
  if (!group || group.channels.length === 0) return null;
  const chans = group.channels;
  if (group.strategy === "LEAST_USED") {
    // tenant: global —— 渠道 id 已是本租户分组下的渠道
    const usage = await recentChannelUsage(chans.map((c) => c.id)).catch(() => new Map<string, number>());
    return orderChannels("LEAST_USED", chans, { usage });
  }
  if (group.strategy === "PRIORITY") return orderChannels("PRIORITY", chans);
  // 轮询：原子推进 cursor（UPDATE … RETURNING），并发请求不会拿到同一个起点
  const cursor = await nextRoundRobinCursor(group.id, tenantId).catch(() => 0);
  return orderChannels("ROUND_ROBIN", chans, { cursor });
}

function attemptOf(ch: ChannelRow, r: SendResult & { latencyMs?: number }): AttemptRecord {
  return {
    channelId: ch.id,
    channelName: ch.name,
    provider: ch.provider,
    ok: r.ok,
    permanent: !r.ok && !!r.permanent,
    code: r.code,
    error: r.ok ? undefined : (r.error ?? "failed").slice(0, 500),
    latencyMs: r.latencyMs,
    providerMessageId: r.providerMessageId,
  };
}

/**
 * 向一个分组分发：按顺序尝试渠道。
 *  - 渠道限速满 → 跳过换下一个（原子占名额，无竞态）
 *  - 临时失败 → 换下一个
 *  - 永久失败（收件人无效 / 内容被拒…）→ 立刻停止，不再浪费其他渠道
 *  - 到整体截止时间 → 停止
 */
async function dispatchToGroup(
  group: { id: string; code: string; method: string },
  payload: DispatchPayload,
  ctx: DispatchCtx,
): Promise<DispatchOutcome> {
  const channels = await selectChannelsForGroup(group.id, ctx.tenantId);
  if (!channels || channels.length === 0) {
    return {
      ok: false,
      error: `分组无可用渠道: ${group.code}`,
      code: "no_available_channels",
      status: 409,
      method: group.method,
      attempts: [],
    };
  }

  const attempts: AttemptRecord[] = [];
  const deadline = ctx.deadlineAt;
  // 上游额度快照显示「已用尽 / 已暂停」的渠道直接跳过（与本地限速同样处理）
  const quotaBlocked = await blockedByQuota(channels.map((c) => c.id)).catch(() => new Map<string, string>());
  let deadlineHit = false;

  for (const channel of channels) {
    const now = Date.now();
    if (deadline !== undefined && deadline - now < 50) {
      deadlineHit = true;
      attempts.push({
        channelId: channel.id,
        channelName: channel.name,
        provider: channel.provider,
        ok: false,
        permanent: false,
        skipped: "deadline",
      });
      continue;
    }
    const quotaReason = quotaBlocked.get(channel.id);
    if (quotaReason) {
      attempts.push({
        channelId: channel.id,
        channelName: channel.name,
        provider: channel.provider,
        ok: false,
        permanent: false,
        skipped: "quota_exhausted",
        error: quotaReason,
      });
      continue;
    }
    if (!(await tryConsumeChannelRate(channel.id, channel.rateLimitPerMin, Date.now(), ctx.tenantId).catch(() => true))) {
      attempts.push({
        channelId: channel.id,
        channelName: channel.name,
        provider: channel.provider,
        ok: false,
        permanent: false,
        skipped: "rate_limited",
        error: `已达限速 ${channel.rateLimitPerMin}/分钟，已跳过`,
      });
      continue;
    }
    const attemptTimeout = ctx.attemptTimeoutMs ?? dispatchConfig.attemptTimeoutMs;
    const timeoutMs = deadline !== undefined ? Math.max(1, Math.min(attemptTimeout, deadline - now)) : attemptTimeout;
    const r = await sendViaChannel(channel, payload, { ...ctx, groupCode: group.code }, { timeoutMs });
    const rec = attemptOf(channel, r);
    attempts.push(rec);

    if (r.ok) {
      const tried = attempts.filter((a) => !a.skipped).length;
      return {
        ok: true,
        info: tried > 1 ? `第 ${tried} 个渠道发送成功。${r.info ?? ""}`.trim() : r.info,
        channelId: channel.id,
        provider: channel.provider,
        method: group.method,
        status: 200,
        providerMessageId: r.providerMessageId,
        attempts,
      };
    }
    if (r.permanent) {
      return {
        ok: false,
        error: `消息被拒（永久失败，已停止尝试其他渠道）→ ${channel.name}: ${rec.error}`.slice(0, 500),
        info: r.info,
        code: "message_rejected",
        status: 422,
        permanent: true,
        retryable: false,
        channelId: channel.id,
        provider: channel.provider,
        method: group.method,
        attempts,
      };
    }
    if (deadline !== undefined && Date.now() >= deadline) deadlineHit = true;
  }

  const summary = attempts.map((a) => `${a.channelName}: ${a.error ?? a.skipped ?? "failed"}`).join(" | ");
  const last = [...attempts].reverse().find((a) => !a.skipped);
  const allSkipped = attempts.every((a) => a.skipped === "rate_limited" || a.skipped === "quota_exhausted");
  const code: DispatchErrorCode = allSkipped
    ? attempts.some((a) => a.skipped === "quota_exhausted")
      ? "channels_quota_exhausted"
      : "channels_rate_limited"
    : deadlineHit
      ? "deadline_exceeded"
      : "all_channels_failed";
  const head =
    code === "channels_rate_limited"
      ? `全部 ${channels.length} 个渠道均已达限速`
      : code === "channels_quota_exhausted"
        ? `全部 ${channels.length} 个渠道均不可用（上游额度用尽 / 限速）`
        : code === "deadline_exceeded"
        ? `已到截止时间，未能发出`
        : `全部 ${channels.length} 个渠道均失败`;
  return {
    ok: false,
    error: `${head} → ${summary}`.slice(0, 500),
    code,
    status: 503,
    retryable: true,
    channelId: last?.channelId,
    provider: last?.provider,
    method: group.method,
    attempts,
  };
}

/** 解析好的一个发送目标（已校验分组/模板存在且启用） */
export type ResolvedTarget = {
  /** 目标所属租户（解析时确定，执行时据此限定一切数据访问） */
  tenantId: string;
  group: GroupRow;
  method: string;
  groupCode: string;
  templateCode?: string;
  payload: DispatchPayload;
};

export type ResolveResult = { ok: true; target: ResolvedTarget } | { ok: false; outcome: DispatchOutcome };

function refusal(code: DispatchErrorCode, status: number, error: string, method?: string): ResolveResult {
  return { ok: false, outcome: { ok: false, code, status, error, method, permanent: true, attempts: [] } };
}

/** 把 group / template 解析成发送目标（模板会代入正文、主题、服务商模板 id） */
export async function resolveTarget(
  target: { group?: string; template?: string },
  payload: DispatchPayload,
  tenantId: string,
): Promise<ResolveResult> {
  // 分组/模板编号在租户内唯一：一律经 tenantDb 按「租户 + 编号」定位
  const db = tenantDb(tenantId);
  if (target.template) {
    const tpl = await db.template.findFirst({ where: { code: target.template } });
    if (!tpl) return refusal("template_not_found", 404, `模板不存在: ${target.template}`);
    if (!tpl.enabled) return refusal("template_disabled", 409, `模板已停用: ${target.template}`, tpl.method);

    let group = tpl.groupId ? await db.channelGroup.findFirst({ where: { id: tpl.groupId } }) : null;
    if (!group) group = await db.channelGroup.findFirst({ where: { method: tpl.method, enabled: true } });
    if (!group) return refusal("no_available_channels", 409, `模板「${target.template}」无可用分组`, tpl.method);
    if (!group.enabled) return refusal("group_disabled", 409, `分组已停用: ${group.code}`, group.method);

    const content = tpl.content ? renderTemplate(tpl.content, payload.variables ?? {}) : payload.content;
    return {
      ok: true,
      target: {
        tenantId,
        group,
        method: group.method,
        groupCode: group.code,
        templateCode: tpl.code,
        payload: {
          ...payload,
          content: content || payload.content,
          subject: payload.subject ?? tpl.subject ?? undefined,
          templateCode: tpl.providerTemplateId ?? payload.templateCode,
        },
      },
    };
  }
  if (target.group) {
    const group = await db.channelGroup.findFirst({ where: { code: target.group } });
    if (!group) return refusal("group_not_found", 404, `分组不存在: ${target.group}`);
    if (!group.enabled) return refusal("group_disabled", 409, `分组已停用: ${target.group}`, group.method);
    return { ok: true, target: { tenantId, group, method: group.method, groupCode: group.code, payload } };
  }
  return refusal("group_not_found", 400, "必须提供 group（分组编号）或 template（模板编号）");
}

/** 对已解析的目标执行一轮容灾分发（不建消息记录）。租户取自目标本身（解析时已确定）。 */
export async function dispatchResolved(
  rt: ResolvedTarget,
  ctx: Omit<DispatchCtx, "tenantId"> = {},
): Promise<DispatchOutcome> {
  return dispatchToGroup(rt.group, rt.payload, {
    ...ctx,
    tenantId: rt.tenantId,
    groupCode: rt.groupCode,
    templateCode: rt.templateCode ?? ctx.templateCode,
  });
}

type RecordOpts = {
  /** 传入则按该租户的月配额 / 限速受理（API 来源的兼容端点用；控制台测试不传） */
  budgetTenant?: TenantRow;
};

/** 同步发送一个目标并建消息记录（兼容端点 / 测试服务用） */
async function sendRecorded(
  target: { group?: string; template?: string },
  payload: DispatchPayload,
  ctx: DispatchCtx & RecordOpts,
): Promise<DispatchOutcome> {
  const resolved = await resolveTarget(target, payload, ctx.tenantId);
  if (!resolved.ok) return resolved.outcome;
  const rt = resolved.target;
  const create = () =>
    createMessage({
      tenantId: rt.tenantId,
      mode: "SYNC",
      status: "sending",
      source: ctx.source ?? "API",
      apiKeyId: ctx.apiKeyId ?? null,
      method: rt.method,
      groupCode: rt.groupCode,
      templateCode: rt.templateCode ?? null,
      to: rt.payload.to,
      content: rt.payload.content,
    });
  let msg: Awaited<ReturnType<typeof createMessage>> | null;
  if (ctx.budgetTenant) {
    // 租户月配额 / 限速：在租户锁内「检查 + 建消息记录」，受理即计数（见 tenancy/tenants.ts）
    const { reserveTenantSends } = await import("@/lib/tenancy/tenants");
    const r = await reserveTenantSends(ctx.budgetTenant, 1, create);
    if (!r.ok) {
      return {
        ok: false,
        code: r.error.code,
        status: r.error.status,
        error: r.error.error,
        retryAfterSec: r.error.retryAfterSec,
        method: rt.method,
        attempts: [],
      };
    }
    msg = r.value;
  } else {
    msg = await create().catch(() => null);
  }
  const deadlineAt = ctx.deadlineAt ?? Date.now() + dispatchConfig.syncDeadlineMs;
  const outcome = await dispatchResolved(rt, {
    source: ctx.source,
    apiKeyId: ctx.apiKeyId,
    requestIp: ctx.requestIp,
    attemptTimeoutMs: ctx.attemptTimeoutMs,
    deadlineAt,
  });
  if (msg) {
    await finalizeMessage(msg, outcome, { round: 1, final: true }).catch(() => {});
    outcome.messageId = msg.id;
  }
  return outcome;
}

/** 按分组编号分发（兼容端点等用；自动建消息记录） */
export async function dispatchByGroupCode(
  groupCode: string,
  payload: DispatchPayload,
  ctx: DispatchCtx & RecordOpts,
): Promise<DispatchOutcome> {
  return sendRecorded({ group: groupCode }, payload, ctx);
}

/** 按模板编号分发（测试服务等用；自动建消息记录） */
export async function dispatchByTemplateCode(
  templateCode: string,
  payload: DispatchPayload,
  ctx: DispatchCtx & RecordOpts,
): Promise<DispatchOutcome> {
  return sendRecorded({ template: templateCode }, payload, ctx);
}
