import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { canUseMethod, canAccessFeature } from "@/lib/permissions";
import { getClientIp } from "@/lib/api-auth";
import { originateVoiceCall } from "@/lib/comm/voice";

// 会话用户发起出站通话（经媒体服务器 ARI originate；真正响铃/桥接在媒体服务器侧）。
export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "未登录 / unauthorized" }, { status: 401 });
  if (!canAccessFeature(user, "voice") || !canUseMethod(user, "VOICE")) {
    return NextResponse.json({ error: "无语音权限 / no voice permission" }, { status: 403 });
  }

  let channelId: string | undefined;
  let group: string | undefined;
  let to = "";
  let from: string | undefined;
  try {
    const body = (await req.json()) as Record<string, unknown>;
    channelId = typeof body.channelId === "string" ? body.channelId : undefined;
    group = typeof body.group === "string" ? body.group : undefined;
    to = typeof body.to === "string" ? body.to.trim() : "";
    from = typeof body.from === "string" ? body.from : undefined;
  } catch {
    return NextResponse.json({ error: "请求体解析失败 / invalid body" }, { status: 400 });
  }
  if (!to) return NextResponse.json({ error: "缺少被叫号码 to / missing callee" }, { status: 400 });

  const r = await originateVoiceCall({
    tenantId: user.activeTenantId,
    channelId,
    group,
    to,
    from,
    userExtension: `u_${user.id}`,
    userId: user.id,
    requestIp: getClientIp(req) ?? undefined,
  });
  if (!r.ok) return NextResponse.json({ ok: false, error: r.error, detail: r.info }, { status: r.httpStatus ?? 502 });
  return NextResponse.json({ ok: true, callId: r.callId, providerCallId: r.providerCallId, status: r.status });
}
