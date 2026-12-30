import "server-only";
import { createHmac } from "crypto";
import {
  type ChannelConfig,
  type DispatchPayload,
  type SendOptions,
  type SendResult,
  renderTemplate,
  mergedVars,
} from "./types";
import { dingtalkPermanent, feishuPermanent, networkFailure, permanentByHttpStatus } from "./classify";
import { sendSmtp } from "./providers/smtp";
import { sendZeaburEmail } from "./providers/zeabur";
import { sendAliyunSms } from "./providers/aliyun-sms";
import { sendTencentSms } from "./providers/tencent-sms";
import { sendVolcSms } from "./providers/volc-sms";
import { sendWechatMp } from "./providers/wechat-mp";
import { sendWecom } from "./providers/wecom";
import { sendTelegram } from "./providers/telegram";
import { sendPhoton } from "./providers/photon";
import { assertPublicHttpUrl } from "./ssrf";

export type { ChannelConfig, DispatchPayload, SendOptions, SendResult } from "./types";
export { renderTemplate } from "./types";

// ---------- 自定义 Webhook ----------
async function sendWebhook(config: ChannelConfig, payload: DispatchPayload, opts: SendOptions = {}): Promise<SendResult> {
  const url = config.url;
  if (!url) return { ok: false, error: "缺少 Webhook 地址 / Missing webhook URL" };
  const ssrf = await assertPublicHttpUrl(url);
  if (ssrf) return { ok: false, error: ssrf };
  const method = (config.method || "POST").toUpperCase();
  const vars = mergedVars(payload);

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (config.headers) {
    try {
      Object.assign(headers, JSON.parse(config.headers));
    } catch {
      return { ok: false, error: "自定义请求头不是合法 JSON / Invalid headers JSON" };
    }
  }

  // 发送 JSON 时，模板变量按 JSON 字符串转义，防止 content 里的引号破坏/注入出站结构
  const ctype = String(headers["Content-Type"] ?? headers["content-type"] ?? "").toLowerCase();
  const asJson = ctype.includes("json");
  const body =
    config.bodyTemplate && config.bodyTemplate.trim()
      ? renderTemplate(config.bodyTemplate, vars, asJson)
      : JSON.stringify({
          to: payload.to,
          subject: payload.subject,
          content: payload.content,
          ...(payload.variables ?? {}),
        });

  if (config.secret) {
    headers["X-Signature"] = createHmac("sha256", config.secret).update(body).digest("hex");
  }

  try {
    const res = await fetch(url, {
      method,
      headers,
      body: method === "GET" ? undefined : body,
      cache: "no-store",
      redirect: "error", // 禁止经 3xx 跳转到内网，绕过 SSRF 预检
      signal: opts.signal,
    });
    const text = await res.text().catch(() => "");
    if (!res.ok) {
      return {
        ok: false,
        error: `HTTP ${res.status}`,
        info: text.slice(0, 500),
        code: String(res.status),
        permanent: permanentByHttpStatus(res.status),
      };
    }
    // 对端若在 JSON 响应里返回消息 id（id / messageId / message_id），记为服务商消息 id，便于用通用回执格式回报送达状态
    let providerMessageId: string | undefined;
    try {
      const j = JSON.parse(text) as Record<string, unknown>;
      const v = j?.messageId ?? j?.message_id ?? j?.id;
      if (typeof v === "string" || typeof v === "number") providerMessageId = String(v).slice(0, 200);
    } catch {
      /* 非 JSON 响应 */
    }
    return { ok: true, info: `HTTP ${res.status} ${text.slice(0, 300)}`.trim(), providerMessageId };
  } catch (e) {
    return networkFailure(e);
  }
}

// ---------- 飞书自定义机器人 ----------
async function sendFeishu(config: ChannelConfig, payload: DispatchPayload, opts: SendOptions = {}): Promise<SendResult> {
  const url = config.webhook;
  if (!url) return { ok: false, error: "缺少飞书 Webhook / Missing Feishu webhook" };
  const ssrf = await assertPublicHttpUrl(url);
  if (ssrf) return { ok: false, error: ssrf };
  const body: Record<string, unknown> = { msg_type: "text", content: { text: payload.content } };
  if (config.secret) {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const sign = createHmac("sha256", `${timestamp}\n${config.secret}`).update("").digest("base64");
    body.timestamp = timestamp;
    body.sign = sign;
  }
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
      redirect: "error",
      signal: opts.signal,
    });
    const data = (await res.json().catch(() => null)) as { code?: number; msg?: string } | null;
    if (data && typeof data.code === "number" && data.code !== 0) {
      return {
        ok: false,
        error: data.msg || `code ${data.code}`,
        code: String(data.code),
        permanent: feishuPermanent(data.code, data.msg),
      };
    }
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}`, code: String(res.status) };
    return { ok: true, info: JSON.stringify(data ?? {}) };
  } catch (e) {
    return networkFailure(e);
  }
}

// ---------- 钉钉自定义机器人 ----------
async function sendDingtalk(config: ChannelConfig, payload: DispatchPayload, opts: SendOptions = {}): Promise<SendResult> {
  let url = config.webhook;
  if (!url) return { ok: false, error: "缺少钉钉 Webhook / Missing DingTalk webhook" };
  const ssrf = await assertPublicHttpUrl(url);
  if (ssrf) return { ok: false, error: ssrf };
  if (config.secret) {
    const timestamp = Date.now().toString();
    const sign = encodeURIComponent(
      createHmac("sha256", config.secret).update(`${timestamp}\n${config.secret}`).digest("base64"),
    );
    url += (url.includes("?") ? "&" : "?") + `timestamp=${timestamp}&sign=${sign}`;
  }
  const body = JSON.stringify({ msgtype: "text", text: { content: payload.content } });
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      cache: "no-store",
      redirect: "error",
      signal: opts.signal,
    });
    const data = (await res.json().catch(() => null)) as { errcode?: number; errmsg?: string } | null;
    if (data && typeof data.errcode === "number" && data.errcode !== 0) {
      return {
        ok: false,
        error: data.errmsg || `errcode ${data.errcode}`,
        code: String(data.errcode),
        permanent: dingtalkPermanent(data.errcode, data.errmsg),
      };
    }
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}`, code: String(res.status) };
    return { ok: true, info: JSON.stringify(data ?? {}) };
  } catch (e) {
    return networkFailure(e);
  }
}

export type Sender = (config: ChannelConfig, payload: DispatchPayload, opts?: SendOptions) => Promise<SendResult>;

export const SENDERS: Record<string, Sender> = {
  WEBHOOK: sendWebhook,
  FEISHU: sendFeishu,
  DINGTALK: sendDingtalk,
  SMTP: sendSmtp,
  ZEABUR_EMAIL: sendZeaburEmail,
  ALIYUN: sendAliyunSms,
  TENCENT: sendTencentSms,
  VOLC: sendVolcSms,
  WECHAT_MP: sendWechatMp,
  WECOM: sendWecom,
  TELEGRAM: sendTelegram,
  PHOTON: sendPhoton,
};

export async function runSender(
  provider: string,
  config: ChannelConfig,
  payload: DispatchPayload,
  opts: SendOptions = {},
): Promise<SendResult> {
  const fn = SENDERS[provider];
  if (!fn) return { ok: false, error: `未知渠道类型 ${provider}` };
  return fn(config, payload, opts);
}
