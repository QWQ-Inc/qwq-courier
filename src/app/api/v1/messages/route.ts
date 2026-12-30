import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { authenticateApiKey } from "@/lib/api-auth";
import { MESSAGE_STATUSES, serializeMessage } from "@/lib/dispatch/messages";

// 列出本密钥发出的消息（按创建时间倒序，游标分页）。
// 过滤：status / method / group / template / batchId / since / until（ISO 时间）；limit ≤ 100；cursor = 上一页最后一条 id。
export async function GET(req: Request) {
  const auth = await authenticateApiKey(req);
  if (!auth.ok) return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  const q = new URL(req.url).searchParams;

  const status = q.get("status") ?? undefined;
  if (status && !MESSAGE_STATUSES.includes(status as never)) {
    return NextResponse.json({ success: false, code: "invalid_filter", error: `无效的 status: ${status}` }, { status: 400 });
  }
  const date = (k: string) => {
    const v = q.get(k);
    if (!v) return undefined;
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  };
  const since = date("since");
  const until = date("until");
  if (since === null || until === null) {
    return NextResponse.json({ success: false, code: "invalid_filter", error: "since/until 须为 ISO 时间" }, { status: 400 });
  }
  const limit = Math.min(100, Math.max(1, Number(q.get("limit")) || 20));
  const cursor = q.get("cursor") || undefined;

  const rows = await prisma.message.findMany({
    where: {
      apiKeyId: auth.key.id,
      ...(status ? { status } : {}),
      ...(q.get("method") ? { method: q.get("method")! } : {}),
      ...(q.get("group") ? { groupCode: q.get("group")! } : {}),
      ...(q.get("template") ? { templateCode: q.get("template")! } : {}),
      ...(q.get("batchId") ? { batchId: q.get("batchId")! } : {}),
      ...(since || until ? { createdAt: { ...(since ? { gte: since } : {}), ...(until ? { lt: until } : {}) } } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });
  const page = rows.slice(0, limit);
  return NextResponse.json({
    success: true,
    count: page.length,
    nextCursor: rows.length > limit ? page[page.length - 1].id : null,
    messages: page.map((m) => serializeMessage(m)),
  });
}
