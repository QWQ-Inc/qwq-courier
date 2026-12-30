import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { canUseMethod, canAccessFeature } from "@/lib/permissions";
import { issueVoiceGrant } from "@/lib/comm/voice";

// 软电话领取短时效凭证（会话用户）。B1：仅返回 iceServers + expiresAt（无 sip，见设计 §⑧）。
export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "未登录 / unauthorized" }, { status: 401 });
  if (!canAccessFeature(user, "voice") || !canUseMethod(user, "VOICE")) {
    return NextResponse.json({ error: "无语音权限 / no voice permission" }, { status: 403 });
  }

  let channelId = "";
  try {
    const body = (await req.json()) as Record<string, unknown>;
    channelId = typeof body.channelId === "string" ? body.channelId : "";
  } catch {
    return NextResponse.json({ error: "请求体解析失败 / invalid body" }, { status: 400 });
  }
  if (!channelId) return NextResponse.json({ error: "缺少 channelId" }, { status: 400 });

  const r = await issueVoiceGrant(user.activeTenantId, channelId, { userId: user.id, displayName: user.displayName ?? user.username });
  if (!r.ok || !r.grant) {
    return NextResponse.json({ error: r.error }, { status: r.httpStatus ?? 500 });
  }
  return NextResponse.json(r.grant, { headers: { "Cache-Control": "private, no-store" } });
}
