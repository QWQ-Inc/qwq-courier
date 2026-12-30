"use server";

import { z } from "zod";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { prisma } from "@/lib/db";
import { getTenant } from "@/lib/tenancy/tenants";
import { hashPassword, verifyPassword } from "@/lib/hash";
import { setSession, clearSession } from "@/lib/auth";
import { getLocale } from "@/lib/i18n/server";
import { getDictionary } from "@/lib/i18n/dictionaries";
import { verifySsoPendingToken, SSO_PENDING_COOKIE, SETUP_RECOVERY_COOKIE } from "@/lib/session";
import { verifySetupCode, finalizeSetup, redeemRecoveryCode } from "@/lib/setup-state";

export type ActionState = { error?: string } | undefined;

/** 登录后跳转白名单：仅允许站内同源路径，挡掉 //evil.com、/\evil.com、绝对 URL 等开放重定向 */
function safeNext(raw: string): string {
  const next = String(raw ?? "").trim();
  if (!next.startsWith("/")) return "/";
  if (next.length >= 2 && (next[1] === "/" || next[1] === "\\")) return "/";
  return next;
}

/** 首次安装：验安装码 → 创建拥有者账号 → 生成恢复码并转到展示页 */
export async function createOwnerAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const t = getDictionary(await getLocale()).auth;

  const count = await prisma.user.count();
  if (count > 0) redirect("/login");

  // 先验安装码：只有能看到服务器启动日志的部署者才知道，挡住陌生人抢先建管理员
  const setupCode = String(formData.get("setupCode") ?? "");
  if (!(await verifySetupCode(setupCode))) return { error: t.errSetupCode };

  const schema = z.object({
    email: z.string().email(t.errEmail),
    username: z.string().min(2, t.errUsername),
    password: z.string().min(6, t.errPassword),
  });
  const parsed = schema.safeParse({
    email: formData.get("email"),
    username: formData.get("username"),
    password: formData.get("password"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0].message };

  const { email, username, password } = parsed.data;
  const user = await prisma.user.create({
    data: {
      email,
      username,
      displayName: username,
      passwordHash: hashPassword(password),
      role: "OWNER",
    },
  });
  const recoveryCodes = await finalizeSetup(user.id);
  await setSession({ uid: user.id, role: user.role, name: user.displayName ?? user.username });

  // 把恢复码放进短期 httpOnly cookie，转到专门的展示页（绕开 /setup 自身的守卫重定向）
  const store = await cookies();
  store.set(SETUP_RECOVERY_COOKIE, JSON.stringify(recoveryCodes), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 600,
  });
  redirect("/setup/recovery");
}

/** 看完恢复码点「进入后台」：清掉展示用 cookie 并进首页 */
export async function dismissRecoveryAction() {
  const store = await cookies();
  store.set(SETUP_RECOVERY_COOKIE, "", { path: "/", maxAge: 0 });
  redirect("/");
}

/** 用恢复码找回：校验账号+恢复码 → 重置密码并登录 */
export async function recoverWithCodeAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const t = getDictionary(await getLocale()).auth;

  const account = String(formData.get("account") ?? "").trim();
  const code = String(formData.get("code") ?? "");
  const password = String(formData.get("password") ?? "");
  if (!account || !code || password.length < 6) return { error: t.errRecover };

  const res = await redeemRecoveryCode(account, code);
  if (!res) return { error: t.errRecover };

  const user = await prisma.user.update({
    where: { id: res.userId },
    data: { passwordHash: hashPassword(password), status: "ACTIVE" },
  });
  await setSession({ uid: user.id, role: user.role, name: user.displayName ?? user.username });
  redirect("/");
}

/** 账号密码登录 */
export async function loginAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const t = getDictionary(await getLocale()).auth;

  const account = String(formData.get("account") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  if (!account || !password) return { error: t.errFillAll };

  const user = await prisma.user.findFirst({
    where: { OR: [{ email: account }, { username: account }] },
  });
  if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
    return { error: t.errBadCredentials };
  }
  if (user.status !== "ACTIVE") return { error: t.errDisabled };
  // 所属租户被暂停：租户内账号不能登录（实例管理员所在默认租户不可暂停）
  const tenant = await getTenant(user.tenantId);
  if (!tenant || tenant.status !== "ACTIVE") return { error: t.errDisabled };

  await setSession({ uid: user.id, role: user.role, name: user.displayName ?? user.username });

  redirect(safeNext(String(formData.get("next") ?? "/")));
}

/** qwq-sso 未绑定引导：用平台账号登录并把当前 SSO 身份绑定到该账号 */
export async function linkSsoAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const dict = getDictionary(await getLocale());
  const t = dict.auth;
  const l = dict.linkSso;

  const store = await cookies();
  const token = store.get(SSO_PENDING_COOKIE)?.value;
  const pending = token ? await verifySsoPendingToken(token) : null;
  if (!pending) return { error: l.errExpired };

  const account = String(formData.get("account") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  if (!account || !password) return { error: t.errFillAll };

  const user = await prisma.user.findFirst({
    where: { OR: [{ email: account }, { username: account }] },
  });
  if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
    return { error: t.errBadCredentials };
  }
  if (user.status !== "ACTIVE") return { error: t.errDisabled };

  // 该 SSO 身份是否已被别的账号绑走
  const already = await prisma.user.findFirst({
    where: { ssoProvider: "qwq-sso", ssoSubject: pending.sub },
  });
  if (already && already.id !== user.id) return { error: l.errBoundOther };
  // 当前账号是否已绑了别的 SSO
  if (user.ssoSubject && user.ssoSubject !== pending.sub) {
    return { error: l.errAccountBound };
  }

  await prisma.user.update({
    where: { id: user.id },
    data: { ssoProvider: "qwq-sso", ssoSubject: pending.sub },
  });
  await setSession({ uid: user.id, role: user.role, name: user.displayName ?? user.username });
  store.set(SSO_PENDING_COOKIE, "", { path: "/", maxAge: 0 });
  redirect("/");
}

/** 退出登录 */
export async function logoutAction() {
  await clearSession();
  redirect("/login");
}
