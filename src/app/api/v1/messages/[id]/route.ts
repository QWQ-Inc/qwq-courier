import { NextResponse } from "next/server";
import { authenticateApiKey, authErrorResponse, keyDb } from "@/lib/api-auth";
import { loadMessage, serializeMessage } from "@/lib/dispatch/messages";

// 查询单条消息的状态与每次渠道尝试。只能查本密钥发出的消息（且限定在密钥所属租户内）。
type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const auth = await authenticateApiKey(req);
  if (!auth.ok) return authErrorResponse(auth);
  const { id } = await params;
  const m = await loadMessage(keyDb(auth.key), id);
  if (!m || m.apiKeyId !== auth.key.id) {
    return NextResponse.json(
      { success: false, code: "message_not_found", error: `消息不存在: ${id}` },
      { status: 404 },
    );
  }
  return NextResponse.json({ success: true, message: serializeMessage(m) });
}
