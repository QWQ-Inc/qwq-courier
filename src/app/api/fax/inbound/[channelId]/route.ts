import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getDriver } from "@/lib/comm/registry";
import { resolveConfig } from "@/lib/comm/credentials";
import { recordFaxInbound } from "@/lib/comm/fax";

// 传真入站 webhook：/api/fax/inbound/<渠道id>
// 由各驱动按自己的签名方案验签（HMAC / 服务商签名）；验签不过一律拒绝，绝不处理未验证入站。
type Ctx = { params: Promise<{ channelId: string }> };

async function handle(req: Request, { params }: Ctx) {
  const { channelId } = await params;
  const rawBody = await req.text();

  // tenant: global —— 入站 webhook 按渠道 id 定位（渠道 id 为随机 cuid、且需驱动验签），租户取自渠道本身
  const channel = await prisma.channel.findUnique({ where: { id: channelId } });
  if (!channel || !channel.enabled) {
    return NextResponse.json({ success: false, error: "channel not found" }, { status: 404 });
  }

  const driver = getDriver(channel.provider);
  if (!driver?.parseFaxInbound || !driver.verifyFaxWebhook) {
    return NextResponse.json({ success: false, error: "driver has no inbound support" }, { status: 400 });
  }

  const config = resolveConfig(channel.config);
  const verified = await driver.verifyFaxWebhook(config, req, rawBody).catch(() => false);
  if (!verified) {
    return NextResponse.json({ success: false, error: "signature verification failed" }, { status: 401 });
  }

  const event = await driver.parseFaxInbound(config, req, rawBody).catch(() => null);
  if (!event) {
    // 验签通过但无可处理事件：回 200，避免服务商反复重投
    return NextResponse.json({ success: true, ignored: true });
  }

  const jobId = await recordFaxInbound({ id: channel.id, provider: channel.provider, tenantId: channel.tenantId }, event);
  return NextResponse.json({ success: true, jobId });
}

export const POST = handle;
