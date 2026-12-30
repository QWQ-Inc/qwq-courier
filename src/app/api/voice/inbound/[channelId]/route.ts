import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getDriver } from "@/lib/comm/registry";
import { resolveConfig } from "@/lib/comm/credentials";
import { recordVoiceInbound } from "@/lib/comm/voice";

// 语音入站 webhook：/api/voice/inbound/<渠道id>
// 两条摄取路径都走这里（见 docs/voice-media-design.md §⑧）：
//  A) Photon Standard Webhooks（webhook-id/-timestamp/-signature）
//  B) 媒体服务器 sidecar 转发的归一化 ARI 事件（x-qwq-signature: sha256=HMAC(rawBody)）
// 由驱动按自己的签名方案验签；验签不过一律拒，绝不处理未验证入站。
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
  if (!driver?.parseVoiceInbound || !driver.verifyVoiceWebhook) {
    return NextResponse.json({ success: false, error: "driver has no inbound support" }, { status: 400 });
  }

  const config = resolveConfig(channel.config);
  const verified = await driver.verifyVoiceWebhook(config, req, rawBody).catch(() => false);
  if (!verified) {
    return NextResponse.json({ success: false, error: "signature verification failed" }, { status: 401 });
  }

  const event = await driver.parseVoiceInbound(config, req, rawBody).catch(() => null);
  if (!event) {
    // 验签通过但无可处理事件：回 200，避免服务商/网关反复重投
    return NextResponse.json({ success: true, ignored: true });
  }

  const callId = await recordVoiceInbound({ id: channel.id, provider: channel.provider, tenantId: channel.tenantId }, event);
  return NextResponse.json({ success: true, callId });
}

export const POST = handle;
