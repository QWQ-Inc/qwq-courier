import "server-only";
import { randomBytes } from "crypto";
import { keyAllowsMethod } from "@/lib/api-auth";
import { dispatchResolved, resolveTarget, type DispatchOutcome, type ResolvedTarget } from "./engine";
import { createMessage, finalizeMessage } from "./messages";
import { dispatchConfig } from "./config";
import { reserveTenantSends, type TenantRow } from "@/lib/tenancy/tenants";
import { assertPublicHttpUrl } from "./ssrf";
import type { DispatchPayload } from "./types";

// POST /api/v1/send 的业务核心（与 HTTP 解耦，便于单测）：
//  解析请求体 → 逐目标预校验（存在/启用/权限/内容）→ 租户限速 / 月配额受理 → 同步发送（带整体截止时间）或异步入队 → 组装响应。
// 租户：一切分组/模板解析、消息记录都限定在密钥所属租户（key.tenantId）。

export const MAX_TARGETS = 20;

type ApiKeyLike = {
  id: string;
  tenantId: string;
  scopeType: string;
  scopes: string;
  /** 密钥所属租户（鉴权时附带）：用于方式限制、租户限速与月配额 */
  tenant?: TenantRow;
};

type RawTarget = {
  group?: string;
  template?: string;
  to?: string;
  subject?: string;
  content?: string;
  templateCode?: string;
  variables?: Record<string, string>;
};

export type SendResponse = { status: number; body: Record<string, unknown> };

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}
function vars(v: unknown): Record<string, string> | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (val === null || val === undefined) continue;
    out[k] = typeof val === "string" ? val : String(val);
  }
  return out;
}

function err(status: number, code: string, error: string, extra: Record<string, unknown> = {}): SendResponse {
  return { status, body: { success: false, code, error, ...extra } };
}

function attemptsView(o: DispatchOutcome) {
  return o.attempts.map((a) => ({
    channelId: a.channelId,
    channel: a.channelName,
    provider: a.provider,
    ok: a.ok,
    permanent: a.permanent,
    ...(a.skipped ? { skipped: a.skipped } : {}),
    ...(a.code ? { providerCode: a.code } : {}),
    ...(a.error ? { error: a.error } : {}),
    ...(a.latencyMs !== undefined ? { latencyMs: a.latencyMs } : {}),
  }));
}

/** 一个目标的同步结果 → 对外结构 */
function outcomeView(o: DispatchOutcome) {
  if (o.ok) {
    return {
      success: true,
      messageId: o.messageId,
      status: "sent",
      channelId: o.channelId,
      method: o.method,
      detail: o.info,
      ...(o.attempts.length > 1 ? { attempts: attemptsView(o) } : {}),
    };
  }
  return {
    success: false,
    messageId: o.messageId,
    status: "failed",
    code: o.code,
    error: o.error,
    detail: o.info,
    method: o.method,
    attempts: attemptsView(o),
  };
}

type Prepared = { index: number; raw: RawTarget; rt: ResolvedTarget };

export async function handleSendRequest(
  key: ApiKeyLike,
  body: Record<string, unknown>,
  ctx: { requestIp?: string; source?: string } = {},
): Promise<SendResponse & { created: boolean; retryAfterSec?: number }> {
  const isAsync = body.async === true;
  const callbackUrl = str(body.callbackUrl);
  if (callbackUrl) {
    const bad = await assertPublicHttpUrl(callbackUrl);
    if (bad) return { ...err(400, "invalid_callback_url", `callbackUrl 不可用：${bad}`), created: false };
  }

  // 公共默认值（多目标时各目标可覆盖）
  const defaults: RawTarget = {
    to: str(body.to),
    subject: str(body.subject),
    content: str(body.content),
    templateCode: str(body.templateCode),
    variables: vars(body.variables),
  };

  const multi = Array.isArray(body.targets);
  let raws: RawTarget[];
  if (multi) {
    const list = body.targets as unknown[];
    if (list.length === 0) return { ...err(400, "missing_target", "targets 不能为空"), created: false };
    if (list.length > MAX_TARGETS) {
      return { ...err(400, "too_many_targets", `targets 最多 ${MAX_TARGETS} 个`), created: false };
    }
    const strategy = str(body.strategy) ?? "ALL";
    if (strategy !== "ALL") {
      return { ...err(400, "unsupported_strategy", `不支持的 strategy: ${strategy}（目前仅 ALL）`), created: false };
    }
    raws = list.map((t) => {
      const o = (t && typeof t === "object" ? t : {}) as Record<string, unknown>;
      return {
        group: str(o.group),
        template: str(o.template),
        to: str(o.to) ?? defaults.to,
        subject: str(o.subject) ?? defaults.subject,
        content: str(o.content) ?? defaults.content,
        templateCode: str(o.templateCode) ?? defaults.templateCode,
        variables: { ...(defaults.variables ?? {}), ...(vars(o.variables) ?? {}) },
      };
    });
  } else {
    raws = [{ ...defaults, group: str(body.group), template: str(body.template), variables: defaults.variables ?? {} }];
  }

  // ---- 预校验：任何一个目标不合格，整个请求拒绝（不产生任何发送）----
  const prepared: Prepared[] = [];
  for (let i = 0; i < raws.length; i++) {
    const raw = raws[i];
    const at = multi ? { targetIndex: i } : {};
    if (!raw.group && !raw.template) {
      return {
        ...err(400, "missing_target", "必须提供 group（分组编号）或 template（模板编号）", at),
        created: false,
      };
    }
    const payload: DispatchPayload = {
      to: raw.to,
      subject: raw.subject,
      content: raw.content ?? "",
      variables: raw.variables ?? {},
      templateCode: raw.templateCode,
    };
    // 模板优先（与旧行为一致：两者都给时以 template 为准）
    const target = raw.template ? { template: raw.template } : { group: raw.group };
    const r = await resolveTarget(target, payload, key.tenantId);
    if (!r.ok) {
      const o = r.outcome;
      return { ...err(o.status ?? 400, o.code ?? "invalid_target", o.error ?? "invalid target", at), created: false };
    }
    if (!keyAllowsMethod(key as Parameters<typeof keyAllowsMethod>[0], r.target.method)) {
      return {
        ...err(403, "method_not_allowed", `密钥无 ${r.target.method} 权限`, { ...at, method: r.target.method }),
        created: false,
      };
    }
    if (!raw.template && !payload.content) {
      return { ...err(400, "missing_content", "缺少 content", at), created: false };
    }
    prepared.push({ index: i, raw: { ...raw, ...target }, rt: r.target });
  }

  const batchId = multi ? `b_${Date.now().toString(36)}${randomBytes(6).toString("hex")}` : null;
  const source = ctx.source ?? "API";

  // ---- 建消息记录（= 受理）。API 来源受租户限速 / 月配额约束：检查与建记录在租户锁内完成 ----
  const createAll = async () => {
    const out: { p: Prepared; m: Awaited<ReturnType<typeof createMessage>> }[] = [];
    for (const p of prepared) {
      const m = await createMessage({
        tenantId: key.tenantId,
        mode: isAsync ? "ASYNC" : "SYNC",
        status: isAsync ? "queued" : "sending",
        source,
        apiKeyId: key.id,
        method: p.rt.method,
        groupCode: p.rt.groupCode,
        templateCode: p.rt.templateCode ?? null,
        to: p.rt.payload.to,
        content: p.rt.payload.content,
        batchId,
        targetIndex: multi ? p.index : null,
        callbackUrl: callbackUrl ?? null,
        ...(isAsync
          ? {
              maxAttempts: dispatchConfig.asyncMaxAttempts,
              nextAttemptAt: new Date(),
              queued: {
                target: p.raw.template ? { template: p.raw.template } : { group: p.raw.group },
                payload: {
                  to: p.raw.to,
                  subject: p.raw.subject,
                  content: p.raw.content ?? "",
                  variables: p.raw.variables ?? {},
                  templateCode: p.raw.templateCode,
                },
                requestIp: ctx.requestIp,
              },
            }
          : {}),
      });
      out.push({ p, m });
    }
    return out;
  };
  let created: Awaited<ReturnType<typeof createAll>>;
  if (key.tenant && source === "API") {
    const r = await reserveTenantSends(key.tenant, prepared.length, createAll);
    if (!r.ok) {
      return {
        ...err(r.error.status, r.error.code, r.error.error, { retryAfter: r.error.retryAfterSec }),
        created: false,
        retryAfterSec: r.error.retryAfterSec,
      };
    }
    created = r.value;
  } else {
    created = await createAll();
  }

  // ---- 异步：入队即返回 202 ----
  if (isAsync) {
    import("./queue").then((q) => q.wakeWorker()).catch(() => {});
    if (!multi) {
      return { status: 202, created: true, body: { success: true, messageId: created[0].m.id, status: "queued" } };
    }
    return {
      status: 202,
      created: true,
      body: {
        success: true,
        batchId,
        status: "queued",
        results: created.map((x) => ({
          index: x.p.index,
          success: true,
          messageId: x.m.id,
          method: x.p.rt.method,
          status: "queued",
        })),
      },
    };
  }

  // ---- 同步：共享一个整体截止时间，多目标并行 ----
  const deadlineAt = Date.now() + dispatchConfig.syncDeadlineMs;
  const outcomes = await Promise.all(
    created.map(async ({ p, m }) => {
      const o = await dispatchResolved(p.rt, {
        source,
        apiKeyId: key.id,
        requestIp: ctx.requestIp,
        deadlineAt,
      });
      o.messageId = m.id;
      await finalizeMessage(m, o, { round: 1, final: true }).catch(() => {});
      return { index: p.index, o };
    }),
  );

  if (!multi) {
    const o = outcomes[0].o;
    return { status: o.ok ? 200 : (o.status ?? 503), created: true, body: outcomeView(o) };
  }

  const okCount = outcomes.filter((x) => x.o.ok).length;
  let status = 200;
  if (okCount === 0) {
    status = outcomes.some((x) => x.o.status === 503) ? 503 : (outcomes[0].o.status ?? 503);
  } else if (okCount < outcomes.length) {
    status = 207;
  }
  return {
    status,
    created: true,
    body: {
      success: okCount === outcomes.length,
      batchId,
      strategy: "ALL",
      results: outcomes.map((x) => ({ index: x.index, ...outcomeView(x.o) })),
    },
  };
}
