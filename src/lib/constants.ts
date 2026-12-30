import type { Locale } from "./i18n/config";

// 全站通用常量：分发方式、服务商、策略、角色等
// （SQLite 不支持数据库枚举，所以统一在这里用字符串常量约束）

/** 双语文本 */
export type Bi = { zh: string; en: string };
export function pick(v: Bi, locale: Locale): string {
  return v[locale] ?? v.zh;
}

/** 分发方式（大类）——展示名走 i18n 字典 dict.methods */
export const METHODS = {
  WEBHOOK: "Webhook",
  SMS: "短信",
  EMAIL: "邮箱",
  WECHAT_MP: "微信公众号",
  FEISHU: "飞书",
  DINGTALK: "钉钉",
  WECOM: "企业微信",
  TELEGRAM: "Telegram",
  PHOTON: "Photon",
  FAX: "传真",
  VOICE: "电话",
} as const;
export type MethodKey = keyof typeof METHODS;
export const METHOD_KEYS = Object.keys(METHODS) as MethodKey[];

/** 每种分发方式下可选的服务商（渠道类型） */
export const PROVIDERS: Record<MethodKey, { key: string; label: Bi }[]> = {
  WEBHOOK: [{ key: "WEBHOOK", label: { zh: "自定义 Webhook", en: "Custom Webhook" } }],
  SMS: [
    { key: "VOLC", label: { zh: "火山引擎", en: "Volcengine" } },
    { key: "ALIYUN", label: { zh: "阿里云", en: "Alibaba Cloud" } },
    { key: "TENCENT", label: { zh: "腾讯云", en: "Tencent Cloud" } },
  ],
  EMAIL: [
    { key: "SMTP", label: { zh: "SMTP", en: "SMTP" } },
    { key: "ZEABUR_EMAIL", label: { zh: "Zeabur Email API", en: "Zeabur Email API" } },
  ],
  WECHAT_MP: [{ key: "WECHAT_MP", label: { zh: "微信公众号", en: "WeChat Official Account" } }],
  FEISHU: [{ key: "FEISHU", label: { zh: "飞书自定义机器人", en: "Feishu Custom Bot" } }],
  DINGTALK: [{ key: "DINGTALK", label: { zh: "钉钉自定义机器人", en: "DingTalk Custom Bot" } }],
  WECOM: [{ key: "WECOM", label: { zh: "企业微信群机器人", en: "WeCom Group Bot" } }],
  TELEGRAM: [{ key: "TELEGRAM", label: { zh: "Telegram Bot（官方直连）", en: "Telegram Bot (official)" } }],
  PHOTON: [{ key: "PHOTON", label: { zh: "Photon（多平台）", en: "Photon (multi-platform)" } }],
  FAX: [
    { key: "MOCK_FAX", label: { zh: "模拟传真（测试）", en: "Mock Fax (test)" } },
    { key: "TELNYX_FAX", label: { zh: "Telnyx 传真", en: "Telnyx Fax" } },
    { key: "ASTERISK_FAX", label: { zh: "Asterisk 传真（SIP 中继 / T.38）", en: "Asterisk Fax (SIP trunk / T.38)" } },
  ],
  VOICE: [{ key: "PHOTON_VOICE", label: { zh: "Photon 语音（SIP 中继 + 自建媒体）", en: "Photon Voice (SIP trunk + self-hosted media)" } }],
};

export function providersOfMethod(method: MethodKey) {
  return PROVIDERS[method] ?? [];
}

export function providerLabel(provider: string, locale: Locale): string {
  for (const m of METHOD_KEYS) {
    const found = PROVIDERS[m].find((p) => p.key === provider);
    if (found) return pick(found.label, locale);
  }
  return provider;
}

/** 分组内的渠道调度策略——展示名走 dict.strategies */
export const STRATEGIES = { ROUND_ROBIN: "轮询", LEAST_USED: "调用最少", PRIORITY: "优先级" } as const;
export type StrategyKey = keyof typeof STRATEGIES;
export const STRATEGY_KEYS = Object.keys(STRATEGIES) as StrategyKey[];

/** 用户角色——展示名走 dict.roles */
export const ROLES = { OWNER: "拥有者", ADMIN: "管理员", IAM: "子账号" } as const;
export type RoleKey = keyof typeof ROLES;

/** 密钥类型——展示名走 dict.keyTypes */
export const KEY_TYPES = { TEST: "测试密钥", PRODUCTION: "生产密钥" } as const;
export type KeyTypeKey = keyof typeof KEY_TYPES;

/** 表单字段定义：不同服务商需要填的参数不一样 */
export type FieldDef = {
  key: string;
  label: Bi;
  type?: "text" | "password" | "textarea" | "number";
  placeholder?: string;
  help?: Bi;
  required?: boolean;
};

/** 每个服务商需要配置的字段（渠道配置表单据此动态渲染） */
export const PROVIDER_FIELDS: Record<string, FieldDef[]> = {
  WEBHOOK: [
    { key: "url", label: { zh: "Webhook 地址", en: "Webhook URL" }, placeholder: "https://example.com/hook", required: true },
    { key: "method", label: { zh: "请求方法", en: "HTTP method" }, placeholder: "POST" },
    { key: "headers", label: { zh: "自定义请求头 (JSON)", en: "Custom headers (JSON)" }, type: "textarea", placeholder: '{"Authorization":"Bearer xxx"}' },
    { key: "bodyTemplate", label: { zh: "请求体模板 (可选)", en: "Body template (optional)" }, type: "textarea", help: { zh: "留空则直接发送内容；可用 {{变量}} 占位", en: "Leave blank to send content as-is; supports {{variable}} placeholders" } },
    { key: "secret", label: { zh: "签名密钥 (可选)", en: "Signing secret (optional)" }, type: "password" },
  ],
  VOLC: [
    { key: "accessKeyId", label: { zh: "AccessKeyId", en: "AccessKeyId" }, required: true },
    { key: "secretAccessKey", label: { zh: "SecretAccessKey", en: "SecretAccessKey" }, type: "password", required: true },
    { key: "smsAccount", label: { zh: "短信账号 SMSAccount", en: "SMSAccount" }, required: true },
    { key: "sign", label: { zh: "短信签名", en: "SMS signature" }, required: true },
    { key: "region", label: { zh: "区域", en: "Region" }, placeholder: "cn-north-1" },
  ],
  ALIYUN: [
    { key: "accessKeyId", label: { zh: "AccessKeyId", en: "AccessKeyId" }, required: true },
    { key: "accessKeySecret", label: { zh: "AccessKeySecret", en: "AccessKeySecret" }, type: "password", required: true },
    { key: "signName", label: { zh: "短信签名", en: "SMS signature" }, required: true },
    { key: "region", label: { zh: "区域", en: "Region" }, placeholder: "cn-hangzhou" },
  ],
  TENCENT: [
    { key: "secretId", label: { zh: "SecretId", en: "SecretId" }, required: true },
    { key: "secretKey", label: { zh: "SecretKey", en: "SecretKey" }, type: "password", required: true },
    { key: "sdkAppId", label: { zh: "短信应用 SdkAppId", en: "SMS SdkAppId" }, required: true },
    { key: "signName", label: { zh: "短信签名", en: "SMS signature" }, required: true },
    { key: "region", label: { zh: "区域", en: "Region" }, placeholder: "ap-guangzhou" },
  ],
  SMTP: [
    { key: "host", label: { zh: "SMTP 服务器", en: "SMTP host" }, placeholder: "smtp.example.com", required: true },
    { key: "port", label: { zh: "端口", en: "Port" }, type: "number", placeholder: "465", required: true },
    { key: "secure", label: { zh: "使用 SSL", en: "Use SSL" }, placeholder: "true / false" },
    { key: "user", label: { zh: "账号", en: "Username" }, required: true },
    { key: "pass", label: { zh: "密码 / 授权码", en: "Password / app key" }, type: "password", required: true },
    { key: "from", label: { zh: "发件人", en: "From" }, placeholder: "Notify <no-reply@example.com>", required: true },
  ],
  ZEABUR_EMAIL: [
    { key: "apiKey", label: { zh: "Zeabur Email API Key", en: "Zeabur Email API Key" }, type: "password", placeholder: "zs_xxxxxxxx", required: true },
    {
      key: "from",
      label: { zh: "发件人（域名需已在 Zeabur 验证）", en: "From (domain must be verified in Zeabur)" },
      placeholder: "no-reply@yourdomain.com",
      required: true,
    },
    { key: "replyTo", label: { zh: "回复地址 (可选)", en: "Reply-To (optional)" }, placeholder: "support@yourdomain.com" },
    {
      key: "endpoint",
      label: { zh: "接口地址 (可选，留空用官方默认)", en: "API endpoint (optional)" },
      placeholder: "https://api.zeabur.com/api/v1/zsend/emails",
    },
  ],
  WECHAT_MP: [
    { key: "appId", label: { zh: "AppID", en: "AppID" }, required: true },
    { key: "appSecret", label: { zh: "AppSecret", en: "AppSecret" }, type: "password", required: true },
    { key: "templateId", label: { zh: "默认模板消息ID (可选)", en: "Default template message ID (optional)" } },
  ],
  FEISHU: [
    { key: "webhook", label: { zh: "机器人 Webhook 地址", en: "Bot webhook URL" }, required: true },
    { key: "secret", label: { zh: "签名校验密钥 (可选)", en: "Signing secret (optional)" }, type: "password" },
  ],
  DINGTALK: [
    { key: "webhook", label: { zh: "机器人 Webhook 地址", en: "Bot webhook URL" }, required: true },
    { key: "secret", label: { zh: "加签密钥 (可选)", en: "Signing secret (optional)" }, type: "password" },
  ],
  WECOM: [
    { key: "webhook", label: { zh: "机器人 Webhook 地址", en: "Bot webhook URL" }, required: true },
    { key: "msgtype", label: { zh: "消息类型 (text / markdown)", en: "Message type (text / markdown)" }, placeholder: "text" },
  ],
  TELEGRAM: [
    {
      key: "botToken",
      label: { zh: "Bot Token", en: "Bot Token" },
      type: "password",
      placeholder: "123456:ABC-DEF…",
      required: true,
      help: { zh: "从 Telegram 的 @BotFather 创建机器人后获得", en: "Obtained from @BotFather after creating a bot" },
    },
    {
      key: "chatId",
      label: { zh: "默认 chat_id（可选）", en: "Default chat_id (optional)" },
      help: { zh: "留空则发送时用收信人字段；对方须先和该 bot 私聊过", en: "Leave blank to use the recipient field at send time; the user must message the bot first" },
    },
    {
      key: "parseMode",
      label: { zh: "解析模式（可选）", en: "Parse mode (optional)" },
      placeholder: "Markdown / MarkdownV2 / HTML",
    },
  ],
  PHOTON: [
    { key: "projectId", label: { zh: "Project ID", en: "Project ID" }, placeholder: "pho_prj_…", required: true },
    {
      key: "apiToken",
      label: { zh: "API Token（pho_sk_…）", en: "API Token (pho_sk_…)" },
      type: "password",
      required: true,
      help: { zh: "Photon 控制台 → API keys 创建；仅显示一次", en: "Create in Photon dashboard → API keys; shown once" },
    },
    {
      key: "platform",
      label: { zh: "平台", en: "Platform" },
      placeholder: "imessage / sms / whatsapp / whatsapp_business / telegram / email",
      required: true,
    },
    { key: "senderId", label: { zh: "发送线路 ID senderId（可选）", en: "Sender line ID (optional)" } },
    {
      key: "spaceId",
      label: { zh: "会话 spaceId（可选）", en: "Conversation spaceId (optional)" },
      help: { zh: "填了就直接投递到该会话（最稳）；留空则按收信人 handle 发起新会话", en: "If set, delivers into this space (most reliable); otherwise starts a conversation by recipient handle" },
    },
    { key: "apiVersion", label: { zh: "API 版本（可选）", en: "API version (optional)" }, placeholder: "2026-07-01" },
  ],
  MOCK_FAX: [
    {
      key: "inboundSecret",
      label: { zh: "入站验签密钥 (可选)", en: "Inbound signing secret (optional)" },
      type: "password",
      help: { zh: "入站 webhook 以 HMAC-SHA256(原始body) 验签，放 x-mock-signature 头", en: "Inbound webhook verified via HMAC-SHA256(raw body) in x-mock-signature header" },
    },
  ],
  TELNYX_FAX: [
    { key: "apiKey", label: { zh: "API Key", en: "API Key" }, type: "password", required: true },
    { key: "connectionId", label: { zh: "Connection ID（Fax App）", en: "Connection ID (Fax App)" }, required: true },
    { key: "from", label: { zh: "发送号码 From", en: "From number" }, placeholder: "+1XXXXXXXXXX", required: true },
  ],
  // Asterisk 传真：字段与 asteriskFaxDriver.credentialSpec 对应（机密位由 driver.credentialSpec 的 secret 决定，见 secretKeysOf）
  ASTERISK_FAX: [
    {
      key: "mediaBaseUrl",
      label: { zh: "媒体服务器 ARI 基础地址（内网）", en: "Media server ARI base URL (internal)" },
      placeholder: "http://asterisk:8088",
      required: true,
      help: { zh: "内网 ARI 地址，绝不要填公网 :8089（那是浏览器 WSS）", en: "Internal ARI URL — never the public :8089 (browser WSS)" },
    },
    { key: "ariUser", label: { zh: "ARI 用户名", en: "ARI user" }, required: true },
    { key: "ariPassword", label: { zh: "ARI 口令", en: "ARI password" }, type: "password", required: true },
    { key: "trunkName", label: { zh: "指向 Photon 的 PJSIP trunk 名", en: "PJSIP trunk toward Photon" }, placeholder: "photon-trunk" },
    { key: "faxSendContext", label: { zh: "发传真 dialplan 上下文", en: "Send-fax dialplan context" }, placeholder: "fax-send" },
    { key: "from", label: { zh: "发送号码 From / 传真 DID", en: "From / fax DID" }, placeholder: "+1XXXXXXXXXX" },
    { key: "stationId", label: { zh: "本地传真台头 TSI（可选）", en: "Local station id / TSI (optional)" } },
    { key: "webhookSecret", label: { zh: "入站验签密钥", en: "Inbound signing secret" }, type: "password" },
    { key: "mediaFetchBase", label: { zh: "入站 TIFF 内网拉取基址（可选）", en: "Internal base URL to fetch inbound TIFF (optional)" }, placeholder: "http://asterisk:8088/qwq-fax" },
  ],
  // 语音：字段与 photonVoiceDriver.credentialSpec 对应（机密位由 driver.credentialSpec 的 secret 决定，见 secretKeysOf）
  PHOTON_VOICE: [
    {
      key: "mediaBaseUrl",
      label: { zh: "媒体服务器 ARI 基础地址（内网）", en: "Media server ARI base URL (internal)" },
      placeholder: "http://asterisk:8088",
      required: true,
      help: { zh: "内网 ARI 地址，绝不要填公网 :8089（那是浏览器 WSS）", en: "Internal ARI URL — never the public :8089 (browser WSS)" },
    },
    { key: "ariUser", label: { zh: "ARI 用户名", en: "ARI user" }, required: true },
    { key: "ariPassword", label: { zh: "ARI 口令", en: "ARI password" }, type: "password", required: true },
    { key: "stasisApp", label: { zh: "Stasis 应用名", en: "Stasis app" }, placeholder: "qwqcourier" },
    { key: "sipWssUrl", label: { zh: "浏览器 SIP-over-WSS 地址（B2）", en: "Browser SIP-over-WSS URL (B2)" }, placeholder: "wss://media.example.com:8089/ws" },
    { key: "sipRealm", label: { zh: "SIP realm/域", en: "SIP realm" }, placeholder: "media.example.com" },
    { key: "trunkName", label: { zh: "指向 Photon 的 PJSIP trunk 名", en: "PJSIP trunk toward Photon" }, placeholder: "photon-trunk" },
    { key: "photonDid", label: { zh: "Photon 中继 DID（入站路由/默认主叫）", en: "Photon trunk DID" }, placeholder: "+1XXXXXXXXXX", required: true },
    {
      key: "turnUrls",
      label: { zh: "TURN/STUN 地址（逗号分隔）", en: "TURN/STUN URLs (comma-separated)" },
      placeholder: "turn:media.example.com:3478,turns:media.example.com:5349,stun:media.example.com:3478",
    },
    { key: "turnSecret", label: { zh: "TURN 共享密钥（= coturn static-auth-secret）", en: "TURN shared secret" }, type: "password" },
    { key: "webhookSecret", label: { zh: "入站验签密钥", en: "Inbound signing secret" }, type: "password" },
    { key: "recordCalls", label: { zh: "录音（true/false）", en: "Record calls (true/false)" }, placeholder: "false" },
  ],
};

/** 取某个 provider 属于哪个 method（用于校验） */
export function methodOfProvider(provider: string): MethodKey | null {
  for (const m of METHOD_KEYS) {
    if (PROVIDERS[m].some((p) => p.key === provider)) return m;
  }
  return null;
}
