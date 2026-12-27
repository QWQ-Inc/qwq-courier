import "server-only";
import { createHmac, timingSafeEqual, randomBytes } from "crypto";
import type { ChannelConfig } from "@/lib/dispatch/types";
import type {
  CommDriver,
  VoiceInboundEvent,
  VoiceCallStatus,
  VoiceOriginateInput,
  VoiceOriginateResult,
  RealtimeGrant,
  RealtimeGrantContext,
} from "../types";

// Photon 语音（SIP 中继 + 自建 Asterisk/coturn 媒体服务器）。详见 docs/voice-media-design.md。
//
// 能力：voice-trunk / voice-pstn-in / voice-pstn-out（realtime:true —— 需我方常驻媒体服务器）。
// ⚠️ 本驱动只做控制面：验签入站事件、签发浏览器 TURN 临时凭证、经 Asterisk ARI 发起出站。
//    真正的 RTP/SRTP 永不经过本应用。真机(Asterisk)相关路径（SIP 口令现配、ARI 桥接验证）属 B2。
// 安全：ARI 基础地址是**内网**（http://asterisk:8088），非公网 8089；ARI 口令/TURN 密钥/验签密钥均 enc:v1: 加密落库，绝不回显。

function safeEq(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export const photonVoiceDriver: CommDriver = {
  id: "PHOTON_VOICE",
  label: { zh: "Photon 语音（SIP 中继 + 自建媒体）", en: "Photon Voice (SIP trunk + self-hosted media)" },
  capabilities: [
    { capability: "voice-trunk", transport: "sip-trunk", direction: "bidirectional", realtime: true, media: "audio" },
    { capability: "voice-pstn-in", transport: "inbound-webhook", direction: "inbound", realtime: true, media: "audio" },
    { capability: "voice-pstn-out", transport: "sip-trunk", direction: "outbound", realtime: true, media: "audio" },
  ],
  credentialSpec: [
    {
      key: "mediaBaseUrl",
      label: { zh: "媒体服务器 ARI 基础地址（内网）", en: "Media server ARI base URL (internal)" },
      required: true,
      placeholder: "http://asterisk:8088",
      help: {
        zh: "内网 ARI 地址，绝不要填公网 :8089（那是浏览器 WSS）。外部 VM：填媒体节点内网 :8088。主机网络（PR #1560）：ARI 绑回环、PaaS 多半跨网络到不了，需 overlay 私网地址 / 同机 mTLS originate sidecar / VPN（待平台确认，设计 §⑫.5(2)）——勿让 :8088 明文跨公网传口令。",
        en: "Internal ARI URL — never the public :8089 (browser WSS). External VM: media node internal :8088. Host-network (PR #1560): ARI binds loopback and PaaS likely can't reach it cross-network — needs overlay private IP / same-host mTLS originate sidecar / VPN (platform-pending, design §⑫.5(2)); never send :8088 plaintext creds across the public internet.",
      },
    },
    { key: "ariUser", label: { zh: "ARI 用户名", en: "ARI user" }, required: true },
    { key: "ariPassword", label: { zh: "ARI 口令", en: "ARI password" }, type: "password", secret: true, required: true },
    { key: "stasisApp", label: { zh: "Stasis 应用名", en: "Stasis app" }, placeholder: "qwqcourier" },
    { key: "sipWssUrl", label: { zh: "浏览器 SIP-over-WSS 地址", en: "Browser SIP-over-WSS URL" }, placeholder: "wss://media.example.com:8089/ws" },
    { key: "sipRealm", label: { zh: "SIP realm/域", en: "SIP realm" }, placeholder: "media.example.com" },
    { key: "trunkName", label: { zh: "指向 Photon 的 PJSIP trunk 名", en: "PJSIP trunk toward Photon" }, placeholder: "photon-trunk" },
    { key: "photonDid", label: { zh: "Photon 中继 DID（入站路由/默认主叫）", en: "Photon trunk DID" }, required: true, placeholder: "+1XXXXXXXXXX" },
    {
      key: "turnUrls",
      label: { zh: "TURN/STUN 地址（逗号分隔）", en: "TURN/STUN URLs (comma-separated)" },
      placeholder: "turn:media.example.com:3478,turns:media.example.com:5349,stun:media.example.com:3478",
    },
    { key: "turnSecret", label: { zh: "TURN 共享密钥（= coturn static-auth-secret）", en: "TURN shared secret" }, type: "password", secret: true },
    { key: "webhookSecret", label: { zh: "入站验签密钥", en: "Inbound signing secret" }, type: "password", secret: true },
    { key: "recordCalls", label: { zh: "录音（true/false）", en: "Record calls (true/false)" }, placeholder: "false" },
  ],

  async verifyVoiceWebhook(config: ChannelConfig, req: Request, rawBody: string): Promise<boolean> {
    const secret = config.webhookSecret;
    if (!secret) return false; // 未配验签密钥一律拒（同 mock-fax）

    // 通道 B：媒体服务器 sidecar 转发的归一化 ARI 事件（x-qwq-signature: sha256=...）
    const own = req.headers.get("x-qwq-signature");
    if (own) {
      const expect = "sha256=" + createHmac("sha256", secret).update(rawBody).digest("hex");
      return safeEq(own, expect);
    }

    // 通道 A：Photon Standard Webhooks（webhook-id / webhook-timestamp / webhook-signature）
    const id = req.headers.get("webhook-id");
    const ts = req.headers.get("webhook-timestamp");
    const sig = req.headers.get("webhook-signature");
    if (!id || !ts || !sig) return false;
    const tsNum = Number(ts);
    if (!Number.isFinite(tsNum) || Math.abs(Date.now() / 1000 - tsNum) > 300) return false; // ±5min 抗重放
    const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
    const expect = createHmac("sha256", key).update(`${id}.${ts}.${rawBody}`).digest("base64");
    return sig.split(" ").some((p) => safeEq(p.replace(/^v1,/, ""), expect));
  },

  async parseVoiceInbound(_config: ChannelConfig, _req: Request, rawBody: string): Promise<VoiceInboundEvent | null> {
    let b: Record<string, unknown> = {};
    try {
      b = JSON.parse(rawBody || "{}");
    } catch {
      return null;
    }
    const ev = String((b.event ?? b.type) ?? "");
    const data = (b.data as Record<string, unknown> | undefined) ?? undefined;
    const id = String(b.callId ?? b.providerCallId ?? data?.id ?? "");
    if (!id) return null;

    const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
    const num = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined);

    if (ev === "call.incoming" || ev === "incoming") {
      return { type: "incoming", providerCallId: id, from: str(b.from), to: str(b.to) };
    }
    const MAP: Record<string, VoiceCallStatus> = {
      "call.ringing": "RINGING",
      "call.started": "RINGING",
      "call.answered": "ANSWERED",
      "call.ended": "ENDED",
      "call.failed": "FAILED",
      "call.no_answer": "NO_ANSWER",
      "call.busy": "BUSY",
    };
    if (ev in MAP) {
      return {
        type: "status",
        providerCallId: id,
        status: MAP[ev],
        from: str(b.from),
        to: str(b.to),
        durationSec: num(b.durationSec),
        recordingRef: str(b.recording),
        error: str(b.cause),
      };
    }
    return null;
  },

  async issueRealtimeGrant(config: ChannelConfig, ctx: RealtimeGrantContext): Promise<RealtimeGrant> {
    const ttl = Number(process.env.VOICE_GRANT_TTL ?? 3600); // 统一可配，默认 1h（须 ≥ 最长通话，见设计 §⑪）
    const expiry = Math.floor(Date.now() / 1000) + (Number.isFinite(ttl) && ttl > 0 ? ttl : 3600);
    const ext = `u_${ctx.userId}`;

    // coturn TURN REST 临时凭证：username="<expiry>:<id>"，credential=base64(HMAC-SHA1(key=static-auth-secret, msg=username))
    const iceServers: RealtimeGrant["iceServers"] = [];
    if (config.turnUrls && config.turnSecret) {
      const username = `${expiry}:${ext}`;
      const credential = createHmac("sha1", config.turnSecret).update(username).digest("base64");
      const urls = config.turnUrls
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const stun = urls.filter((u) => u.startsWith("stun"));
      const turn = urls.filter((u) => u.startsWith("turn")); // 含 turn: 与 turns:
      // ★ 空数组不要 push：{urls:[]} 会让 new RTCPeerConnection 抛 SyntaxError、整渠道崩
      if (stun.length) iceServers.push({ urls: stun });
      if (turn.length) iceServers.push({ urls: turn, username, credential });
    }

    const grant: RealtimeGrant = {
      iceServers,
      identity: { extension: ext, displayName: ctx.displayName },
      expiresAt: expiry,
    };

    // B1 不返回「Asterisk 不认的」SIP 口令。动态下发口令的正解是 PJSIP realtime(sorcery) 写 ps_auths 行（非 ARI），留 B2。
    // 仅当显式切到 b2 且配了 WSS/realm 时才带 sip 字段（B2 落地 provisionRealtimeSipAuth 后开启）。
    if (process.env.VOICE_SIP_PROVISIONING === "b2" && config.sipWssUrl && config.sipRealm) {
      const password = randomBytes(18).toString("base64url");
      // B2: await provisionRealtimeSipAuth(config, ext, password, ttl); // 写 Asterisk 专用 Postgres 的 ps_auths，到期回收
      grant.sip = { wssUrl: config.sipWssUrl, uri: `sip:${ext}@${config.sipRealm}`, authUser: ext, password, realm: config.sipRealm };
    }
    return grant;
  },

  async originateCall(config: ChannelConfig, input: VoiceOriginateInput): Promise<VoiceOriginateResult> {
    if (!config.mediaBaseUrl || !config.ariUser || !config.ariPassword) {
      return { ok: false, error: "媒体服务器配置不完整 / missing ARI config" };
    }
    const auth = "Basic " + Buffer.from(`${config.ariUser}:${config.ariPassword}`).toString("base64");
    const body = {
      endpoint: `PJSIP/${input.to}@${config.trunkName || "photon-trunk"}`,
      app: config.stasisApp || "qwqcourier",
      appArgs: `outbound,${input.userExtension}`,
      callerId: input.from || config.photonDid || "",
      variables: { QWQ_USER_EXT: input.userExtension },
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
      return { ok: true, providerCallId: data?.id, info: "originated" };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "请求失败 / request failed" };
    }
  },

  // 录音拉流：媒体服务器把录音放在可内网拉取的地址（ref）。
  async fetchVoiceMedia(_config: ChannelConfig, ref: string): Promise<Uint8Array | null> {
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
