import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { authenticateApiKey, keyAllowsMethod, getClientIp } from "@/lib/api-auth";
import { originateVoiceCall } from "@/lib/comm/voice";

// 外部系统带 API 密钥发起 click-to-call：{ group | channel, to, from? }
export async function POST(req: Request) {
  const auth = await authenticateApiKey(req);
  if (!auth.ok) return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  const key = auth.key;
  if (!keyAllowsMethod(key, "VOICE")) {
    return NextResponse.json({ success: false, error: "密钥无 VOICE 权限 / key not allowed for VOICE" }, { status: 403 });
  }
  const ip = getClientIp(req) ?? undefined;

  let group: string | undefined;
  let channelId: string | undefined;
  let to = "";
  let from: string | undefined;
  try {
    const body = (await req.json()) as Record<string, unknown>;
    group = typeof body.group === "string" ? body.group : undefined;
    channelId = typeof body.channel === "string" ? body.channel : undefined;
    to = typeof body.to === "string" ? body.to.trim() : "";
    from = typeof body.from === "string" ? body.from : undefined;
  } catch {
    return NextResponse.json({ success: false, error: "请求体解析失败 / invalid request body" }, { status: 400 });
  }
  if (!to) return NextResponse.json({ success: false, error: "缺少被叫号码 to / missing callee" }, { status: 400 });

  await prisma.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } }).catch(() => {});

  const r = await originateVoiceCall({ group, channelId, to, from, userExtension: "api", apiKeyId: key.id, requestIp: ip });
  if (!r.ok) return NextResponse.json({ success: false, error: r.error, detail: r.info }, { status: r.httpStatus ?? 502 });
  return NextResponse.json({ success: true, callId: r.callId, providerCallId: r.providerCallId, status: r.status });
}
