import { NextResponse } from "next/server";
import { authenticateApiKey } from "@/lib/api-auth";
import { loadMessage, serializeMessage } from "@/lib/dispatch/messages";

// 查询单条消息的状态与每次渠道尝试。只能查本密钥发出的消息。
type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const auth = await authenticateApiKey(req);
  if (!auth.ok) return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  const { id } = await params;
  const m = await loadMessage(id);
  if (!m || m.apiKeyId !== auth.key.id) {
    return NextResponse.json(
      { success: false, code: "message_not_found", error: `消息不存在: ${id}` },
      { status: 404 },
    );
  }
  return NextResponse.json({ success: true, message: serializeMessage(m) });
}
