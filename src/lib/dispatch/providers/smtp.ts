import "server-only";
import nodemailer from "nodemailer";
import type { ChannelConfig, DispatchPayload, SendOptions, SendResult } from "../types";
import { invalidMessage, smtpPermanent } from "../classify";

// SMTP 邮件（nodemailer）
export async function sendSmtp(
  config: ChannelConfig,
  payload: DispatchPayload,
  opts: SendOptions = {},
): Promise<SendResult> {
  const { host, port, secure, user, pass, from } = config;
  if (!host || !port || !user || !pass || !from) {
    return { ok: false, error: "SMTP 配置不完整 / incomplete SMTP config" };
  }
  if (!payload.to) return invalidMessage("缺少收件人 / missing recipient");

  const portNum = Number(port) || 465;
  const isSecure = secure ? /^(true|1|yes|ssl)$/i.test(secure) : portNum === 465;

  const transport = nodemailer.createTransport({
    host,
    port: portNum,
    secure: isSecure,
    auth: { user, pass },
    // 引擎给的单次超时（避免 SMTP 连接/握手卡住整个容灾链）
    ...(opts.timeoutMs
      ? { connectionTimeout: opts.timeoutMs, greetingTimeout: opts.timeoutMs, socketTimeout: opts.timeoutMs }
      : {}),
  });

  try {
    const info = await transport.sendMail({
      from,
      to: payload.to,
      subject: payload.subject || "(no subject)",
      text: payload.content,
      html: payload.content,
    });
    const preview = nodemailer.getTestMessageUrl(info);
    return {
      ok: true,
      info: `messageId: ${info.messageId}${preview ? ` | preview: ${preview}` : ""}`,
      providerMessageId: info.messageId,
    };
  } catch (e) {
    const err = e as { code?: string; responseCode?: number; message?: string };
    return {
      ok: false,
      error: err?.message || "发送失败 / send failed",
      code: err?.responseCode ? String(err.responseCode) : err?.code,
      permanent: smtpPermanent(err),
    };
  }
}
