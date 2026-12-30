// 分发相关的共享类型与工具

export type ChannelConfig = Record<string, string>;

export type DispatchPayload = {
  to?: string;
  subject?: string;
  content: string;
  variables?: Record<string, string>;
  /** 服务商侧模板编号/ID（短信必需） */
  templateCode?: string;
};

export type SendResult = {
  ok: boolean;
  error?: string;
  info?: string;
  /**
   * 失败是否「对这条消息永久」：收件人无效、内容/模板被拒、签名未审核、黑名单等。
   * true → 引擎立刻停止容灾，不再尝试其他渠道（换渠道也只会白白花钱）；
   * false/缺省 → 视为临时故障（超时、5xx、服务商限流、该渠道凭证/配置问题），换下一个渠道 / 稍后重试。
   * 未知错误一律按临时处理。
   */
  permanent?: boolean;
  /** 服务商错误码（原样），便于排查与回执对账 */
  code?: string;
  /** 服务商侧消息 id（用于匹配送达回执） */
  providerMessageId?: string;
};

/** 单次发送的附加选项：引擎用 signal 实现每次尝试的超时 / 整体截止时间 */
export type SendOptions = { signal?: AbortSignal; timeoutMs?: number };

/**
 * 把 {{变量}} 占位替换成实际值。
 * jsonEscape=true 时对值做 JSON 字符串转义（不含外层引号），用于把变量安全地插入
 * JSON 请求体模板，避免调用方在 content 里塞引号破坏/注入出站 JSON 结构（CWE-116）。
 */
export function renderTemplate(
  tpl: string,
  vars: Record<string, string>,
  jsonEscape = false,
): string {
  return tpl.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => {
    const v = vars[k] ?? "";
    return jsonEscape ? JSON.stringify(v).slice(1, -1) : v;
  });
}

export function mergedVars(payload: DispatchPayload): Record<string, string> {
  return {
    ...(payload.variables ?? {}),
    content: payload.content,
    to: payload.to ?? "",
    subject: payload.subject ?? "",
  };
}
