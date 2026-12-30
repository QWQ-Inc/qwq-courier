import { NextResponse } from "next/server";
import { tenantDb } from "@/lib/tenancy/db";
import { getCurrentUser } from "@/lib/auth";
import { canUseMethod } from "@/lib/permissions";
import { authenticateApiKey, extractBearer, keyAllowsMethod } from "@/lib/api-auth";
import { readMedia } from "@/lib/comm/media";

// 下载某通通话的录音。鉴权：后台会话用户（有 VOICE 权限）或带 VOICE 权限的 API 密钥。
type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;

  let tenantId: string;
  if (extractBearer(req)) {
    const auth = await authenticateApiKey(req);
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    if (!keyAllowsMethod(auth.key, "VOICE")) {
      return NextResponse.json({ error: "密钥无 VOICE 权限" }, { status: 403 });
    }
    tenantId = auth.key.tenantId;
  } else {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "未登录 / unauthorized" }, { status: 401 });
    if (!canUseMethod(user, "VOICE")) return NextResponse.json({ error: "无 VOICE 权限" }, { status: 403 });
    tenantId = user.activeTenantId;
  }

  const call = await tenantDb(tenantId).voiceCall.findFirst({ where: { id } });
  if (!call || !call.recordingPath) return NextResponse.json({ error: "no recording" }, { status: 404 });

  const buf = await readMedia(call.recordingPath);
  if (!buf) return NextResponse.json({ error: "recording missing" }, { status: 404 });

  return new NextResponse(new Uint8Array(buf), {
    status: 200,
    headers: {
      "Content-Type": call.recordingType || "audio/wav",
      "Content-Disposition": `inline; filename="call-${call.id}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
