// AUTH_SECRET 统一解析与强度校验（会话签名 + 受限密钥 AES 加密都依赖它）。
// 安全要点：绝不能用公开已知的默认/占位值在生产环境运行——否则可伪造会话、
// 离线解出受限密钥明文。因此生产环境缺失或过弱时直接拒绝启动（见 instrumentation.ts）。

const DEV_FALLBACK = "dev-insecure-secret-change-me";

/** 公开已知的弱值：源码默认值、文档/compose 占位串等 */
const KNOWN_WEAK = new Set([
  "",
  DEV_FALLBACK,
  "change-me-to-a-random-hex-secret",
  "change-me",
  "changeme",
  "secret",
  "changethis",
  "your-secret-here",
]);

/** 判断是否为弱密钥：过短（<16）或在公开已知弱值名单里 */
export function isWeakAuthSecret(v: string | undefined | null): boolean {
  const s = (v ?? "").trim();
  return s.length < 16 || KNOWN_WEAK.has(s.toLowerCase());
}

let warned = false;

/**
 * 解析当前要使用的密钥字符串。
 * - 已设置且足够强：直接用。
 * - 否则：开发环境打印一次告警并回落到开发默认值；生产环境的拦截交由
 *   assertStrongAuthSecret()（启动期）处理，这里不抛错以免构建期 import 崩溃。
 */
export function resolveAuthSecret(): string {
  const v = process.env.AUTH_SECRET;
  if (!isWeakAuthSecret(v)) return (v as string).trim();
  if (process.env.NODE_ENV !== "production" && !warned) {
    warned = true;
    console.warn(
      "[security] AUTH_SECRET 未设置或过弱，正在使用开发默认值。生产环境必须设置一个足够随机的 AUTH_SECRET" +
        "（建议 `node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\"`），否则服务会拒绝启动。",
    );
  }
  return (v && v.trim()) || DEV_FALLBACK;
}

/**
 * 启动期强校验：生产环境下，AUTH_SECRET 缺失或过弱则抛错，阻止服务起来。
 * 开发环境只告警、不阻断（见 resolveAuthSecret）。
 */
export function assertStrongAuthSecret(): void {
  if (process.env.NODE_ENV !== "production") return;
  if (isWeakAuthSecret(process.env.AUTH_SECRET)) {
    throw new Error(
      "[security] 拒绝启动：AUTH_SECRET 未设置或过弱。请设置一个足够随机的密钥" +
        "（如 `openssl rand -hex 32` 或 `node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\"`）后重启。" +
        "该密钥用于会话签名与受限 API 密钥加密，使用默认/占位值会导致账户可被伪造、受限密钥明文可被离线解出。",
    );
  }
}
