import "server-only";
import type { ChannelConfig } from "@/lib/dispatch/types";
import type { CommDriver, FaxInboundEvent, FaxJobStatus, FaxSendInput, FaxSendResult } from "../types";

// ⚠️ 参考适配器：字段/端点按 Telnyx 公开文档编写，接入前须对官方 API 文档逐条复核（见 docs/comms-hub-design.md §9.4）。
// Telnyx 传真要求 media_url 为「可公开访问的 URL」；本适配器不内置临时托管，需调用方给 document.url。
const TELNYX_API = "https://api.telnyx.com/v2/faxes";

export const telnyxFaxDriver: CommDriver = {
  id: "TELNYX_FAX",
  label: { zh: "Telnyx 传真", en: "Telnyx Fax" },
  capabilities: [
    { capability: "fax-send", transport: "rest-outbound", direction: "outbound", realtime: false, media: "document" },
    { capability: "fax-recv", transport: "inbound-webhook", direction: "inbound", realtime: false, media: "document" },
  ],
  credentialSpec: [
    { key: "apiKey", label: { zh: "API Key", en: "API Key" }, type: "password", secret: true, required: true },
    { key: "connectionId", label: { zh: "Connection ID（Fax App）", en: "Connection ID (Fax App)" }, required: true },
    { key: "from", label: { zh: "发送号码 From", en: "From number" }, required: true, placeholder: "+1XXXXXXXXXX" },
  ],

  async sendFax(config: ChannelConfig, input: FaxSendInput): Promise<FaxSendResult> {
    if (!config.apiKey || !config.connectionId) {
      return { ok: false, error: "Telnyx 配置不完整 / missing apiKey or connectionId" };
    }
    const mediaUrl = input.document.url;
    if (!mediaUrl) {
      return { ok: false, error: "Telnyx 需要可公开访问的 media_url（本参考适配器未内置文件托管）" };
    }
    try {
      const res = await fetch(TELNYX_API, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.apiKey}` },
        body: JSON.stringify({
          connection_id: config.connectionId,
          to: input.to,
          from: input.from || config.from,
          media_url: mediaUrl,
        }),
        cache: "no-store",
        redirect: "error",
      });
      const data = (await res.json().catch(() => null)) as
        | { data?: { id?: string; status?: string }; errors?: unknown }
        | null;
      if (!res.ok) {
        return { ok: false, error: `Telnyx HTTP ${res.status}`, info: JSON.stringify(data?.errors ?? {}).slice(0, 300) };
      }
      return { ok: true, providerJobId: data?.data?.id, status: "QUEUED", info: data?.data?.status };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "请求失败 / request failed" };
    }
  },

  // Telnyx 实际使用 Ed25519（telnyx-signature-ed25519 / telnyx-timestamp 头）验签。
  // 本参考实现未内置 Ed25519，默认拒绝入站以保证安全；接入前请按官方文档实现验签后再放开。
  async verifyFaxWebhook(): Promise<boolean> {
    return false;
  },

  async parseFaxInbound(_config: ChannelConfig, _req: Request, rawBody: string): Promise<FaxInboundEvent | null> {
    let body: { data?: { event_type?: string; payload?: Record<string, unknown> } } = {};
    try {
      body = JSON.parse(rawBody || "{}");
    } catch {
      return null;
    }
    const ev = body.data?.event_type;
    const p = body.data?.payload ?? {};
    const id = String(p.fax_id ?? p.id ?? "");
    if (ev === "fax.received") {
      return {
        type: "received",
        providerJobId: id,
        from: typeof p.from === "string" ? p.from : undefined,
        to: typeof p.to === "string" ? p.to : undefined,
      };
    }
    if (ev && ev.startsWith("fax.")) {
      const map: Record<string, FaxJobStatus> = {
        "fax.delivered": "DELIVERED",
        "fax.failed": "FAILED",
        "fax.sending.started": "SENDING",
        "fax.queued": "QUEUED",
      };
      return { type: "status", providerJobId: id, status: map[ev] ?? "SENDING" };
    }
    return null;
  },

  async fetchFaxMedia(_config: ChannelConfig, ref: string): Promise<Uint8Array | null> {
    if (!ref) return null;
    try {
      const res = await fetch(ref, { cache: "no-store", redirect: "error" });
      if (!res.ok) return null;
      return new Uint8Array(await res.arrayBuffer());
    } catch {
      return null;
    }
  },
};
