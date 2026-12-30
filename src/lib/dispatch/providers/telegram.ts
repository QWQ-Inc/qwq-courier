import "server-only";
import type { ChannelConfig, DispatchPayload, SendOptions, SendResult } from "../types";
import { invalidMessage, networkFailure, telegramPermanent } from "../classify";

// Telegram 官方 Bot API（免费、无第三方）。
// 发送：POST https://api.telegram.org/bot<token>/sendMessage
//   chat_id = payload.to（优先）或 config.chatId；text = payload.content；parse_mode 可选。
// 说明：bot 只能发给「已经先和它开过私聊」的用户/群（Telegram 平台限制，非本实现限制）。
// 安全：固定域名 api.telegram.org，无用户可控 URL（无 SSRF 面）；token 在路径里，绝不写进任何返回的 error/info。

type TgResp = { ok: boolean; description?: string; error_code?: number; result?: { message_id?: number } };

export async function sendTelegram(
  config: ChannelConfig,
  payload: DispatchPayload,
  opts: SendOptions = {},
): Promise<SendResult> {
  const token = (config.botToken || "").trim();
  if (!token) return { ok: false, error: "缺少 Bot Token / Missing bot token" };

  const chatId = (payload.to || config.chatId || "").trim();
  if (!chatId) return invalidMessage("缺少 chat_id（收信人）/ Missing chat_id (recipient)");

  const text = payload.content ?? "";
  if (!text) return invalidMessage("消息内容为空 / Empty message");

  const body: Record<string, unknown> = { chat_id: chatId, text };
  const mode = (config.parseMode || "").trim();
  // 仅在明确指定时附带；取值 Markdown / MarkdownV2 / HTML
  if (mode && mode.toLowerCase() !== "none") body.parse_mode = mode;

  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
      redirect: "error",
      signal: opts.signal,
    });
    const data = (await res.json().catch(() => null)) as TgResp | null;
    if (data && data.ok) {
      const mid = data.result?.message_id;
      return { ok: true, info: `message_id=${mid ?? "?"}`, providerMessageId: mid != null ? String(mid) : undefined };
    }
    // Telegram 的 description 不含 token，可安全回显
    const desc = data?.description || `HTTP ${res.status}`;
    const ec = data?.error_code ?? res.status;
    return {
      ok: false,
      error: desc,
      info: data?.error_code ? `error_code ${data.error_code}` : undefined,
      code: String(ec),
      permanent: telegramPermanent(ec, desc),
    };
  } catch (e) {
    // 注意：不要把包含 token 的 URL 放进错误信息
    return networkFailure(e, token);
  }
}
