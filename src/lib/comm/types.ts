// 通讯中台（Comms Hub）统一驱动契约 —— provider-agnostic 的地基。
// 纯类型 + 能力声明，可被服务端任意模块引用（不含 server-only 副作用）。
//
// 设计要点（详见 docs/comms-hub-design.md）：
//  - 现有短信/邮件/Webhook/IM 只是 capability = *-send/notify 的特例，零破坏迁移；
//  - 新增传真/语音各自声明 capability + transport，UI 与派发按「能力」而非「方式」自适应；
//  - 真正的实时媒体（RTP/SRTP/T.38）永不经过本应用：driver 只做控制面。

import type { Bi, FieldDef } from "@/lib/constants";
import type { ChannelConfig, DispatchPayload, SendResult } from "@/lib/dispatch/types";

/** 一个驱动能干什么（能力位）。 */
export type Capability =
  | "sms-send"
  | "email-send"
  | "webhook-notify"
  | "im-notify"
  | "fax-send"
  | "fax-recv"
  | "voice-webrtc" // 浏览器/移动端软电话，媒体直连服务商云（我方零常驻）
  | "voice-trunk" // SIP 中继，需常驻媒体服务
  | "voice-pstn-in"
  | "voice-pstn-out";

/** 接入形态 —— 决定要不要在 Next.js 之外自建常驻实时设施。 */
export type Transport =
  | "rest-outbound" // 我方发 HTTP 出站（最贴合现有模型）
  | "inbound-webhook" // 服务商回调我方
  | "webrtc-token" // 我方签临时凭证，客户端直连服务商边缘
  | "sip-register"
  | "sip-trunk"
  | "t38-gateway";

export type CapabilityDescriptor = {
  capability: Capability;
  transport: Transport;
  direction: "outbound" | "inbound" | "bidirectional";
  /** true = 需要本应用之外的常驻媒体/信令服务（运维「重家伙」）。 */
  realtime: boolean;
  media: "none" | "audio" | "document";
};

/** 凭证字段：复用渠道表单的 FieldDef，并标记哪些是机密（落库前 AES 加密）。 */
export type CredentialField = FieldDef & { secret?: boolean };

// ---------- 传真（A 期） ----------

/** 要发出去的传真文档：优先 url（服务商可拉取），否则 bytes（本地文件）。 */
export type FaxDocument = {
  bytes?: Uint8Array;
  url?: string;
  filename?: string;
  contentType?: string; // application/pdf | image/tiff
};

export type FaxSendInput = {
  to: string;
  from?: string;
  document: FaxDocument;
};

export type FaxJobStatus = "QUEUED" | "SENDING" | "DELIVERED" | "FAILED" | "RECEIVED";

export type FaxSendResult = {
  ok: boolean;
  providerJobId?: string;
  status?: FaxJobStatus;
  pages?: number;
  error?: string;
  info?: string;
};

/** 入站（服务商回调）归一化事件：状态回填 或 收到新传真。 */
export type FaxInboundEvent =
  | { type: "status"; providerJobId: string; status: FaxJobStatus; pages?: number; error?: string }
  | {
      type: "received";
      providerJobId: string;
      from?: string;
      to?: string;
      pages?: number;
      media?: { bytes: Uint8Array; contentType?: string; filename?: string };
    };

// ---------- 语音（B 期） ----------
// 真正的 RTP/SRTP 永不经过本应用；驱动只做控制面：验签入站事件、签发客户端临时凭证、经 ARI 发起出站。

export type VoiceDirection = "OUTBOUND" | "INBOUND";
export type VoiceCallStatus = "RINGING" | "ANSWERED" | "ENDED" | "FAILED" | "NO_ANSWER" | "BUSY";

/** 入站（服务商/媒体服务器回调）归一化事件：来电 或 状态回填。 */
export type VoiceInboundEvent =
  | { type: "incoming"; providerCallId: string; from?: string; to?: string }
  | {
      type: "status";
      providerCallId: string;
      status: VoiceCallStatus;
      from?: string;
      to?: string;
      durationSec?: number;
      recordingRef?: string;
      error?: string;
    };

export type VoiceOriginateInput = { to: string; from?: string; userExtension: string };
export type VoiceOriginateResult = { ok: boolean; providerCallId?: string; error?: string; info?: string };

/** 下发给浏览器/移动端软电话的短时效凭证。B1 只含 iceServers（TURN 可用）；sip 字段 B2 再补。 */
export type RealtimeGrant = {
  sip?: { wssUrl: string; uri: string; authUser: string; password: string; realm?: string };
  iceServers: { urls: string | string[]; username?: string; credential?: string }[];
  identity: { extension: string; displayName?: string };
  expiresAt: number; // epoch 秒
};
export type RealtimeGrantContext = { userId: string; displayName?: string };

/**
 * 统一驱动契约。能力相关方法全部可选：驱动只实现自己 capabilities 里声明的那几个。
 * - send：文本/通知类出站（短信/邮件/Webhook/IM），签名与现有 runSender 完全一致，便于零改动桥接。
 * - sendFax / verifyFaxWebhook / parseFaxInbound / fetchFaxMedia：传真收发。
 * - verifyVoiceWebhook / parseVoiceInbound / issueRealtimeGrant / originateCall：语音控制面。
 */
export interface CommDriver {
  readonly id: string; // = Channel.provider，稳定 key，向后兼容现有取值
  readonly label: Bi;
  readonly capabilities: CapabilityDescriptor[];
  readonly credentialSpec: CredentialField[];

  /** 文本/通知类出站。config 为「已解密」的渠道配置。 */
  send?(config: ChannelConfig, payload: DispatchPayload): Promise<SendResult>;

  /** 传真出站。 */
  sendFax?(config: ChannelConfig, input: FaxSendInput): Promise<FaxSendResult>;
  /** 入站 webhook 验签（rawBody 为原始请求体字符串，用于 HMAC）。默认拒绝未实现者。 */
  verifyFaxWebhook?(config: ChannelConfig, req: Request, rawBody: string): Promise<boolean>;
  /** 解析入站 webhook 为归一化事件。 */
  parseFaxInbound?(config: ChannelConfig, req: Request, rawBody: string): Promise<FaxInboundEvent | null>;
  /** 拉取入站/出站媒体（服务商媒体 URL 常会过期，需及时落盘）。 */
  fetchFaxMedia?(config: ChannelConfig, ref: string): Promise<Uint8Array | null>;

  /** 语音入站 webhook 验签（rawBody 为原始请求体字符串）。默认拒绝未实现者。 */
  verifyVoiceWebhook?(config: ChannelConfig, req: Request, rawBody: string): Promise<boolean>;
  /** 解析语音入站 webhook 为归一化事件。 */
  parseVoiceInbound?(config: ChannelConfig, req: Request, rawBody: string): Promise<VoiceInboundEvent | null>;
  /** 为登录用户签发软电话短时效凭证（WebRTC/TURN）。 */
  issueRealtimeGrant?(config: ChannelConfig, ctx: RealtimeGrantContext): Promise<RealtimeGrant>;
  /** 经媒体服务器（ARI）发起出站通话。 */
  originateCall?(config: ChannelConfig, input: VoiceOriginateInput): Promise<VoiceOriginateResult>;
  /** 拉取通话录音媒体。 */
  fetchVoiceMedia?(config: ChannelConfig, ref: string): Promise<Uint8Array | null>;
}

export function hasCapability(driver: CommDriver, cap: Capability): boolean {
  return driver.capabilities.some((c) => c.capability === cap);
}
