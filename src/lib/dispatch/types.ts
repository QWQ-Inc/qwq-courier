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

export type SendResult = { ok: boolean; error?: string; info?: string };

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
