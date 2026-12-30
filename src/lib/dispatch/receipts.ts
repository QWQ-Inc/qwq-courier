// 服务商送达回执（DLR / 退信）解析。纯函数（除 receiptToken），便于单测。
//
// 入口：POST /api/receipts/<渠道id>?token=<回执令牌>
//   这些服务商的回执推送本身不带签名（阿里云 / 腾讯云 / 火山短信状态报告均如此），
//   因此用「每渠道一枚、由 AUTH_SECRET 派生的回执令牌」做能力 URL 校验；令牌不对一律 401。
//
// 覆盖：
//   ALIYUN   短信状态报告 HTTP 批量推送（[{biz_id, success, err_code, err_msg, ...}]）——按官方格式实现
//   TENCENT  短信状态回调（[{sid, report_status: SUCCESS|FAIL, errmsg, description, ...}]）——按官方格式实现
//   VOLC     短信状态回调（推测格式：MessageID / Status / ErrorCode，字段名大小写都认）——待真实账号验证
//   ZEABUR_EMAIL / 其他 邮件事件（推测：{type: "email.delivered|email.bounced|email.complained", data:{id}}）
//   通用格式（任何渠道都可用，适合自建 Webhook 服务回报）：
//     {"providerMessageId": "...", "status": "delivered|failed|bounced", "code": "...", "error": "..."}
//     或其数组

import { createHmac } from "crypto";

export type ReceiptEvent = {
  providerMessageId: string;
  status: "delivered" | "failed" | "bounced";
  code?: string;
  error?: string;
};

export function receiptToken(channelId: string, secret: string): string {
  return createHmac("sha256", secret).update(`receipt:${channelId}`).digest("hex").slice(0, 32);
}

type Obj = Record<string, unknown>;

function asArray(body: unknown): Obj[] {
  if (Array.isArray(body)) return body.filter((x) => x && typeof x === "object") as Obj[];
  if (body && typeof body === "object") {
    const o = body as Obj;
    for (const k of ["list", "List", "data", "Data", "items", "reports", "Reports"]) {
      if (Array.isArray(o[k])) return asArray(o[k]);
    }
    return [o];
  }
  return [];
}

function s(v: unknown): string | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  return String(v);
}

function pick(o: Obj, keys: string[]): unknown {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null && o[k] !== "") return o[k];
  return undefined;
}

function generic(o: Obj): ReceiptEvent | null {
  const id = s(pick(o, ["providerMessageId", "messageId", "message_id"]));
  const st = String(pick(o, ["status"]) ?? "").toLowerCase();
  if (!id || !["delivered", "failed", "bounced"].includes(st)) return null;
  return { providerMessageId: id, status: st as ReceiptEvent["status"], code: s(o.code), error: s(o.error) };
}

export function parseReceipts(provider: string, body: unknown): ReceiptEvent[] {
  const out: ReceiptEvent[] = [];
  for (const o of asArray(body)) {
    let ev: ReceiptEvent | null = null;
    if (provider === "ALIYUN" && o.biz_id !== undefined) {
      const ok = o.success === true || o.success === "true";
      ev = {
        providerMessageId: String(o.biz_id),
        status: ok ? "delivered" : "failed",
        code: s(o.err_code),
        error: ok ? undefined : s(o.err_msg) ?? s(o.err_code),
      };
    } else if (provider === "TENCENT" && o.sid !== undefined) {
      const ok = String(o.report_status ?? "").toUpperCase() === "SUCCESS";
      ev = {
        providerMessageId: String(o.sid),
        status: ok ? "delivered" : "failed",
        code: s(o.errmsg),
        error: ok ? undefined : s(o.description) ?? s(o.errmsg),
      };
    } else if (provider === "VOLC" && pick(o, ["MessageID", "MessageId", "messageId", "message_id"]) !== undefined) {
      const id = String(pick(o, ["MessageID", "MessageId", "messageId", "message_id"]));
      const st = String(pick(o, ["Status", "status"]) ?? "").toUpperCase();
      const ec = s(pick(o, ["ErrorCode", "errorCode", "error_code"]));
      const ok = ["1", "SUCCESS", "DELIVRD", "DELIVERED", "TRUE"].includes(st) || (!st && (!ec || ec === "DELIVRD"));
      ev = {
        providerMessageId: id,
        status: ok ? "delivered" : "failed",
        code: ec,
        error: ok ? undefined : s(pick(o, ["Description", "description", "ErrorMessage"])) ?? ec,
      };
    } else if (typeof o.type === "string" && o.type.startsWith("email.")) {
      const d = (o.data && typeof o.data === "object" ? o.data : {}) as Obj;
      const id = s(pick(d, ["email_id", "id", "message_id"]));
      const t = o.type.slice(6);
      const status = t === "delivered" ? "delivered" : t === "bounced" ? "bounced" : t === "failed" ? "failed" : null;
      if (id && status) ev = { providerMessageId: id, status, code: t, error: status === "delivered" ? undefined : t };
    }
    ev ??= generic(o);
    if (ev) out.push(ev);
  }
  return out;
}

/** 回给服务商的应答（各家要求的格式不同，不按格式回会被反复重推） */
export function receiptAck(provider: string): Record<string, unknown> {
  if (provider === "ALIYUN") return { code: 0, msg: "成功" };
  if (provider === "TENCENT") return { result: 0, errmsg: "OK" };
  return { success: true };
}
