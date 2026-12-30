import { NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import { prisma } from "@/lib/db";
import { resolveAuthSecret } from "@/lib/secret";
import { parseReceipts, receiptAck, receiptToken } from "@/lib/dispatch/receipts";
import { applyReceipt } from "@/lib/dispatch/messages";

// 服务商送达回执入口：/api/receipts/<渠道id>?token=<回执令牌>
// 把这个完整地址（后台渠道编辑页可复制）配置到服务商控制台的「状态报告 / 回执推送」里。
// 令牌不对一律 401；验证通过后按渠道类型解析回执，更新对应消息状态，并按服务商要求的格式应答。
type Ctx = { params: Promise<{ channelId: string }> };

function tokenOk(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(req: Request, { params }: Ctx) {
  const { channelId } = await params;
  const token = new URL(req.url).searchParams.get("token") ?? "";
  if (!tokenOk(token, receiptToken(channelId, resolveAuthSecret()))) {
    return NextResponse.json({ success: false, error: "invalid receipt token" }, { status: 401 });
  }
  // tenant: global —— 回执入口按渠道 id 定位（同入站 webhook），随后只在该渠道所属租户内匹配消息
  const channel = await prisma.channel.findUnique({ where: { id: channelId } });
  if (!channel) return NextResponse.json({ success: false, error: "channel not found" }, { status: 404 });

  const raw = await req.text();
  let body: unknown;
  try {
    body = JSON.parse(raw || "null");
  } catch {
    return NextResponse.json({ success: false, error: "invalid JSON" }, { status: 400 });
  }

  const events = parseReceipts(channel.provider, body);
  let matched = 0;
  for (const ev of events) {
    if (await applyReceipt({ tenantId: channel.tenantId, channelId: channel.id, ...ev }).catch(() => false)) matched++;
  }
  return NextResponse.json({ ...receiptAck(channel.provider), received: events.length, matched });
}
