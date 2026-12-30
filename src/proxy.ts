import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { SESSION_COOKIE, verifySessionToken } from "@/lib/session";

// 公开路径（无需登录）
const PUBLIC_PREFIXES = [
  "/login",
  "/setup",
  "/recover",
  "/link-sso",
  "/connect",
  "/.well-known",
  "/api/v1",
  "/api/auth",
  "/api/compat",
  "/api/fax", // 传真入站 webhook（由驱动按 HMAC/签名验签，不走会话）
  "/api/voice", // 语音入站 webhook（由驱动按 HMAC/签名验签，不走会话）
  "/api/receipts", // 服务商送达回执（每渠道回执令牌校验，不走会话）
];

// Next.js 16 把 middleware 改名为 proxy（同样的 API）
export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // 仅精确匹配或真实子路径（p + "/"）视为公开；不要用无边界的 startsWith(p)，
  // 否则 /setupX、/connect-stats 这类路径会被误判为公开而免登录暴露。
  if (PUBLIC_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + "/"))) {
    return NextResponse.next();
  }

  const token = req.cookies.get(SESSION_COOKIE)?.value;
  const session = token ? await verifySessionToken(token) : null;

  if (!session) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

// 除静态资源外的所有页面都过一遍守卫
export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
