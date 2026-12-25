import { SignJWT, jwtVerify } from "jose";
import { resolveAuthSecret } from "./secret";

// 登录会话：签名后的 JWT，存在 httpOnly Cookie 里
export const SESSION_COOKIE = "qwq_session";

// 首次设置成功后，恢复码经由这个短期 httpOnly cookie 传给 /setup/recovery 页展示一次
export const SETUP_RECOVERY_COOKIE = "qwq_setup_recovery";

// 惰性求值：启动期自举（instrumentation register）会把生效密钥写进 process.env.AUTH_SECRET，
// 首次实际用到（必在请求期、晚于 register）时才解析并缓存，避免模块加载时序问题。
let _secret: Uint8Array | null = null;
function secret(): Uint8Array {
  if (!_secret) _secret = new TextEncoder().encode(resolveAuthSecret());
  return _secret;
}

export type SessionPayload = {
  uid: string;
  role: string;
  name: string;
};

export async function createSessionToken(payload: SessionPayload): Promise<string> {
  return await new SignJWT({ ...payload })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(secret());
}

export async function verifySessionToken(
  token: string,
): Promise<SessionPayload | null> {
  try {
    const { payload } = await jwtVerify(token, secret());
    return {
      uid: String(payload.uid),
      role: String(payload.role),
      name: String(payload.name),
    };
  } catch {
    return null;
  }
}

// SSO 待绑定：qwq-sso 授权成功但还没绑定平台账号时，
// 把 sso 身份暂存在这个短期签名令牌里，引导用户去绑定页登录绑定。
export const SSO_PENDING_COOKIE = "qwq_sso_pending";

export type SsoPending = {
  sub: string;
  email?: string;
  name?: string;
};

export async function createSsoPendingToken(p: SsoPending): Promise<string> {
  return await new SignJWT({ email: p.email ?? "", name: p.name ?? "" })
    .setSubject(p.sub)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("15m")
    .sign(secret());
}

export async function verifySsoPendingToken(
  token: string,
): Promise<SsoPending | null> {
  try {
    const { payload } = await jwtVerify(token, secret());
    if (!payload.sub) return null;
    return {
      sub: String(payload.sub),
      email: payload.email ? String(payload.email) : undefined,
      name: payload.name ? String(payload.name) : undefined,
    };
  } catch {
    return null;
  }
}
