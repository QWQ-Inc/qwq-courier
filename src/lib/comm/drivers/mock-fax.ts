import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "crypto";
import type { ChannelConfig } from "@/lib/dispatch/types";
import type { CommDriver, FaxInboundEvent, FaxSendInput, FaxSendResult } from "../types";

// 模拟传真驱动：不连任何真实服务商，用于端到端自测收发闭环。
// 发送：立即「已送达」。接收：webhook 以 HMAC-SHA256(原始body) 验签（x-mock-signature 头）。

export const mockFaxDriver: CommDriver = {
  id: "MOCK_FAX",
  label: { zh: "模拟传真（测试）", en: "Mock Fax (test)" },
  capabilities: [
    { capability: "fax-send", transport: "rest-outbound", direction: "outbound", realtime: false, media: "document" },
    { capability: "fax-recv", transport: "inbound-webhook", direction: "inbound", realtime: false, media: "document" },
  ],
  credentialSpec: [
    {
      key: "inboundSecret",
      label: { zh: "入站验签密钥", en: "Inbound signing secret" },
      type: "password",
      secret: true,
      help: {
        zh: "入站 webhook 以 HMAC-SHA256(原始 body) 验签，签名放 x-mock-signature 头",
        en: "Inbound webhook verified via HMAC-SHA256(raw body) in the x-mock-signature header",
      },
    },
  ],

  async sendFax(_config: ChannelConfig, input: FaxSendInput): Promise<FaxSendResult> {
    if (!input.to) return { ok: false, error: "缺少接收号码 / missing recipient" };
    if (!input.document?.bytes && !input.document?.url) {
      return { ok: false, error: "缺少传真文档 / missing document" };
    }
    return {
      ok: true,
      providerJobId: "mock_" + randomBytes(8).toString("hex"),
      status: "DELIVERED",
      pages: 1,
      info: "mock delivered",
    };
  },

  async verifyFaxWebhook(config: ChannelConfig, req: Request, rawBody: string): Promise<boolean> {
    const secret = config.inboundSecret;
    if (!secret) return false; // 未配置密钥一律拒绝
    const sig = req.headers.get("x-mock-signature") || "";
    const expect = createHmac("sha256", secret).update(rawBody).digest("hex");
    try {
      const a = Buffer.from(sig);
      const b = Buffer.from(expect);
      return a.length === b.length && timingSafeEqual(a, b);
    } catch {
      return false;
    }
  },

  async parseFaxInbound(_config: ChannelConfig, _req: Request, rawBody: string): Promise<FaxInboundEvent | null> {
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(rawBody || "{}") as Record<string, unknown>;
    } catch {
      return null;
    }
    const from = typeof body.from === "string" ? body.from : undefined;
    const to = typeof body.to === "string" ? body.to : undefined;
    const text = typeof body.text === "string" ? body.text : "（mock inbound fax）";
    return {
      type: "received",
      providerJobId: "mockin_" + randomBytes(6).toString("hex"),
      from,
      to,
      pages: 1,
      media: { bytes: new TextEncoder().encode(text), contentType: "text/plain", filename: "mock-fax.txt" },
    };
  },
};
