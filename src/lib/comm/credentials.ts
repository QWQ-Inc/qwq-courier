import "server-only";
import { encryptSecret, decryptSecret } from "@/lib/hash";
import { secretKeysOf } from "./registry";

// 渠道凭证落库加密：机密字段以 enc:v1: 版本前缀 + AES-256-GCM 存储，
// 非机密字段明文；读取时按前缀解密，无前缀（历史明文）原样返回 —— 零迁移向后兼容。
// 复用 src/lib/hash.ts 的 encryptSecret/decryptSecret（密钥 = sha256(AUTH_SECRET)）。

const ENC_PREFIX = "enc:v1:";

/** 把渠道配置对象序列化为入库字符串：机密字段加密。空值丢弃。 */
export function serializeConfig(provider: string, obj: Record<string, string>): string {
  const secret = new Set(secretKeysOf(provider));
  const out: Record<string, string> = {};
  for (const [k, raw] of Object.entries(obj)) {
    const v = (raw ?? "").trim();
    if (!v) continue;
    out[k] = secret.has(k) ? ENC_PREFIX + encryptSecret(v) : v;
  }
  return JSON.stringify(out);
}

/** 读取入库字符串为「已解密」配置对象。解密失败的机密字段会被丢弃（宁缺毋滥，避免把密文当凭证误用）。 */
export function resolveConfig(raw: string | null | undefined): Record<string, string> {
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(raw || "{}") as Record<string, unknown>;
  } catch {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed)) {
    if (typeof v !== "string") continue;
    if (v.startsWith(ENC_PREFIX)) {
      const dec = decryptSecret(v.slice(ENC_PREFIX.length));
      if (dec !== null) out[k] = dec;
    } else {
      out[k] = v;
    }
  }
  return out;
}

/** 该字符串是否为本模块加密后的密文（用于判断是否需要重新加密迁移）。 */
export function isEncrypted(v: string): boolean {
  return typeof v === "string" && v.startsWith(ENC_PREFIX);
}
