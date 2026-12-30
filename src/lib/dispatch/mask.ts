// 接收方脱敏（纯函数，便于单测）：消息记录里只存脱敏后的接收方，不存原文。

function maskOne(raw: string): string {
  const v = raw.trim();
  if (!v) return "";
  const at = v.indexOf("@");
  if (at > 0) {
    const local = v.slice(0, at);
    return `${local.slice(0, 1)}***@${v.slice(at + 1)}`;
  }
  const digits = v.replace(/[\s-]/g, "");
  if (/^\+?\d{7,}$/.test(digits)) {
    // 手机号：保留前 3 位与后 4 位
    return `${digits.slice(0, digits.length - 8 > 0 ? digits.length - 8 : 3)}****${digits.slice(-4)}`;
  }
  if (v.length <= 4) return `${v.slice(0, 1)}***`;
  return `${v.slice(0, 2)}***${v.slice(-2)}`;
}

/** 支持逗号/分号分隔的多个接收方 */
export function maskRecipient(to?: string | null): string | null {
  if (!to) return null;
  const parts = to
    .split(/[,;，；]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  const masked = parts.slice(0, 10).map(maskOne);
  return (masked.join(",") + (parts.length > 10 ? `,…(+${parts.length - 10})` : "")).slice(0, 300);
}
