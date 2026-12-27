import "server-only";
import { createHmac, timingSafeEqual } from "crypto";
import type { ChannelConfig } from "@/lib/dispatch/types";
import type { CommDriver, FaxInboundEvent, FaxJobStatus, FaxSendInput, FaxSendResult } from "../types";

// Asterisk 传真（经 SIP 中继 / T.38，复用语音那套自建媒体栈）。详见 docs/voice-media-design.md。
//
// 与 HTTP-API 传真（telnyx-fax / mock-fax）并列的「第二条传真路」：不把文档交给服务商的传真云，
// 而是经我方 Asterisk 的 res_fax_spandsp 在 SIP 中继上自行收发传真。
//   - 发：ARI 把被叫经 trunk 拨通后，落到 dialplan 的 fax-send 上下文执行 SendFAX(TIFF)。
//   - 收：Photon 把入站传真 DID 路由到 Asterisk → dialplan ReceiveFAX 落 TIFF → 媒体侧 hook 回调本应用（HMAC 验签）。
// ⚠️ 参考适配器：控制面（ARI 发起 / 入站验签 / 事件解析 / 媒体拉取）可在 B1 验证；
//    真正的 T.38 收发、PDF↔TIFF 转换、字节→Asterisk 文件系统的传输（共享媒体卷）属 B2（需真机 + spandsp）。
// 安全：ARI 基础地址是**内网**（http://asterisk:8088），非公网 8089；ARI 口令/验签密钥均 enc:v1: 加密落库，绝不回显。

function safeEq(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export const asteriskFaxDriver: CommDriver = {
  id: "ASTERISK_FAX",
  label: { zh: "Asterisk 传真（SIP 中继 / T.38）", en: "Asterisk Fax (SIP trunk / T.38)" },
  capabilities: [
    { capability: "fax-send", transport: "t38-gateway", direction: "outbound", realtime: true, media: "document" },
    { capability: "fax-recv", transport: "inbound-webhook", direction: "inbound", realtime: true, media: "document" },
  ],
  credentialSpec: [
    {
      key: "mediaBaseUrl",
      label: { zh: "媒体服务器 ARI 基础地址（内网）", en: "Media server ARI base URL (internal)" },
      required: true,
      placeholder: "http://asterisk:8088",
      help: { zh: "内网 ARI 地址，绝不要填公网 :8089（那是浏览器 WSS）", en: "Internal ARI URL — never the public :8089 (browser WSS)" },
    },
    { key: "ariUser", label: { zh: "ARI 用户名", en: "ARI user" }, required: true },
    { key: "ariPassword", label: { zh: "ARI 口令", en: "ARI password" }, type: "password", secret: true, required: true },
    { key: "trunkName", label: { zh: "指向 Photon 的 PJSIP trunk 名", en: "PJSIP trunk toward Photon" }, placeholder: "photon-trunk" },
    { key: "faxSendContext", label: { zh: "发传真 dialplan 上下文", en: "Send-fax dialplan context" }, placeholder: "fax-send" },
    { key: "from", label: { zh: "发送号码 From / 传真 DID", en: "From / fax DID" }, placeholder: "+1XXXXXXXXXX" },
    { key: "stationId", label: { zh: "本地传真台头 TSI（可选）", en: "Local station id / TSI (optional)" } },
    { key: "webhookSecret", label: { zh: "入站验签密钥", en: "Inbound signing secret" }, type: "password", secret: true },
    { key: "mediaFetchBase", label: { zh: "入站 TIFF 内网拉取基址（可选）", en: "Internal base URL to fetch inbound TIFF (optional)" }, placeholder: "http://asterisk:8088/qwq-fax" },
  ],

  async sendFax(config: ChannelConfig, input: FaxSendInput): Promise<FaxSendResult> {
    if (!config.mediaBaseUrl || !config.ariUser || !config.ariPassword) {
      return { ok: false, error: "媒体服务器配置不完整 / missing ARI config" };
    }
    // B1：文档必须是 Asterisk 可拉取的 URL（媒体侧据此取回→转 TIFF→SendFAX）。
    // 本地字节 → Asterisk 文件系统的传输（共享媒体卷 / 上传接口）属 B2，未内置时明确报错，不静默发空传真。
    const docUrl = input.document.url;
    if (!docUrl) {
      return { ok: false, error: "Asterisk 传真 B1 需要可拉取的文档 URL；本地字节→媒体服务器文件系统的传输留 B2（共享媒体卷）" };
    }
    const auth = "Basic " + Buffer.from(`${config.ariUser}:${config.ariPassword}`).toString("base64");
    // 经 trunk 拨通被叫后，落到本地 dialplan 的 fax-send 上下文执行 SendFAX（用 context/extension/priority，而非 Stasis）。
    const body = {
      endpoint: `PJSIP/${input.to}@${config.trunkName || "photon-trunk"}`,
      context: config.faxSendContext || "fax-send",
      extension: input.to,
      priority: 1,
      callerId: input.from || config.from || "",
      variables: {
        QWQ_FAX_URL: docUrl,
        QWQ_FAX_STATIONID: config.stationId || "",
      },
    };
    try {
      const res = await fetch(`${config.mediaBaseUrl.replace(/\/$/, "")}/ari/channels`, {
        method: "POST",
        headers: { Authorization: auth, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
        redirect: "error",
      });
      const data = (await res.json().catch(() => null)) as { id?: string } | null;
      if (!res.ok) return { ok: false, error: `ARI HTTP ${res.status}` };
      // 实际 DELIVERED/FAILED 由媒体侧 post-fax hook 经入站 webhook 回填（providerJobId = 通道 id）。
      return { ok: true, providerJobId: data?.id, status: "SENDING", info: "originated" };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "请求失败 / request failed" };
    }
  },

  async verifyFaxWebhook(config: ChannelConfig, req: Request, rawBody: string): Promise<boolean> {
    const secret = config.webhookSecret;
    if (!secret) return false; // 未配验签密钥一律拒（同 mock-fax / photon-voice）
    const sig = req.headers.get("x-qwq-signature");
    if (!sig) return false;
    const expect = "sha256=" + createHmac("sha256", secret).update(rawBody).digest("hex");
    return safeEq(sig, expect);
  },

  async parseFaxInbound(config: ChannelConfig, _req: Request, rawBody: string): Promise<FaxInboundEvent | null> {
    let b: Record<string, unknown> = {};
    try {
      b = JSON.parse(rawBody || "{}");
    } catch {
      return null;
    }
    const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
    const num = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined);
    const ev = String((b.event ?? b.type) ?? "");
    const id = String(b.faxId ?? b.providerJobId ?? b.channelId ?? "");

    if (ev === "fax.received") {
      // 媒体侧 ReceiveFAX 落的 TIFF：若给了内网可拉取地址则现拉回字节，随入站记录落盘。
      let media: { bytes: Uint8Array; contentType?: string; filename?: string } | undefined;
      const ref = str(b.mediaUrl) ?? str(b.media);
      const bytes = ref ? await this.fetchFaxMedia?.(config, ref) : null;
      if (bytes) media = { bytes, contentType: str(b.contentType) || "image/tiff", filename: str(b.filename) };
      return {
        type: "received",
        providerJobId: id,
        from: str(b.from),
        to: str(b.to),
        pages: num(b.pages),
        media,
      };
    }
    const MAP: Record<string, FaxJobStatus> = {
      "fax.sending": "SENDING",
      "fax.delivered": "DELIVERED",
      "fax.failed": "FAILED",
      "fax.queued": "QUEUED",
    };
    if (ev in MAP) {
      return { type: "status", providerJobId: id, status: MAP[ev], pages: num(b.pages), error: str(b.error) };
    }
    return null;
  },

  async fetchFaxMedia(config: ChannelConfig, ref: string): Promise<Uint8Array | null> {
    if (!ref) return null;
    // 只接受 http(s) 内网地址；相对路径可拼 mediaFetchBase。
    let url = ref;
    if (!/^https?:\/\//i.test(ref)) {
      if (!config.mediaFetchBase) return null;
      url = `${config.mediaFetchBase.replace(/\/$/, "")}/${ref.replace(/^\//, "")}`;
    }
    const auth =
      config.ariUser && config.ariPassword
        ? "Basic " + Buffer.from(`${config.ariUser}:${config.ariPassword}`).toString("base64")
        : undefined;
    try {
      const res = await fetch(url, {
        cache: "no-store",
        redirect: "error",
        headers: auth ? { Authorization: auth } : undefined,
      });
      if (!res.ok) return null;
      return new Uint8Array(await res.arrayBuffer());
    } catch {
      return null;
    }
  },
};
