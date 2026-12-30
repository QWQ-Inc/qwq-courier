// 发送失败分类：临时（换渠道 / 稍后重试）还是对这条消息永久（立刻停止，别再花钱试别的渠道）。
//
// 原则：
//  - 永久 = 这条消息本身有问题，换哪个渠道都一样：收件人无效 / 内容或模板被拒 / 签名未审核 / 黑名单 /
//    收件人维度的频控（同一号码短时间发太多——换服务商绕过去等于帮人刷屏）。
//  - 临时 = 渠道或网络的问题：超时、5xx、服务商整体限流、该渠道的凭证/配置/余额问题。
//  - 不认识的错误一律按临时处理（宁可多试一个渠道，也不误杀）。
//
// 纯函数、无 server-only 依赖，便于单测。各服务商错误码表见下方注释里的「已核实 / 推测」标记。

import type { SendResult } from "./types";

/** 构造一个失败结果 */
export function failure(
  error: string,
  opts: { permanent?: boolean; code?: string; info?: string } = {},
): SendResult {
  return { ok: false, error, ...opts };
}

/** 本地参数校验失败（缺收件人 / 缺模板）——对这条消息永久 */
export function invalidMessage(error: string): SendResult {
  return { ok: false, error, permanent: true, code: "invalid_message" };
}

/** HTTP 状态码 → 是否永久（通用 HTTP 型渠道：Webhook / Photon 等） */
export function permanentByHttpStatus(status: number): boolean {
  // 400 / 413 / 422：请求本身（即这条消息）被拒；401/403/404/405/408/409/429 多是渠道配置或限流 → 临时
  return status === 400 || status === 413 || status === 422;
}

/** 网络层错误（fetch 抛出的）一律临时；AbortError → 超时 */
export function networkFailure(e: unknown, mask?: string): SendResult {
  const name = e instanceof Error ? e.name : "";
  let msg = e instanceof Error ? e.message : "请求失败 / request failed";
  if (mask) msg = msg.split(mask).join("***");
  if (name === "AbortError" || name === "TimeoutError") {
    return { ok: false, error: `超时 / timeout${msg ? `: ${msg}` : ""}`, code: "timeout" };
  }
  return { ok: false, error: msg, code: "network_error" };
}

// ---------------- 短信 ----------------

// 阿里云 dysmsapi SendSms 的 Code（已核实：阿里云短信错误码文档常见项）
const ALIYUN_PERMANENT = new Set([
  "isv.MOBILE_NUMBER_ILLEGAL", // 手机号格式错误
  "isv.MOBILE_COUNT_OVER_LIMIT",
  "isv.SMS_TEMPLATE_ILLEGAL", // 模板不存在/未审核
  "isv.SMS_SIGNATURE_ILLEGAL", // 签名不合法
  "isv.SMS_SIGN_ILLEGAL",
  "isv.SMS_SIGNATURE_SCENE_ILLEGAL",
  "isv.TEMPLATE_MISSING_PARAMETERS",
  "isv.TEMPLATE_PARAMS_ILLEGAL",
  "isv.INVALID_PARAMETERS",
  "isv.INVALID_JSON_PARAM",
  "isv.PARAM_LENGTH_LIMIT",
  "isv.PARAM_NOT_SUPPORT_URL",
  "isv.BLACK_KEY_CONTROL_LIMIT", // 关键字黑名单
  "isv.SMS_CONTENT_ILLEGAL",
  "isv.BUSINESS_LIMIT_CONTROL", // 同一号码频控（收件人维度）
  "isv.DOMESTIC_NUMBER_NOT_SUPPORTED",
  "isv.SMS_TEST_NUMBER_LIMIT",
  "isv.SMS_OVER_LIMIT",
]);
// 其余（isv.OUT_OF_SERVICE 欠费、isv.AMOUNT_NOT_ENOUGH、isv.ACCOUNT_*、isv.DAY_LIMIT_CONTROL、
// isp.RAM_PERMISSION_DENY、SignatureDoesNotMatch、InvalidAccessKeyId.*、Throttling.*、isp.SYSTEM_ERROR）→ 临时

export function aliyunSmsPermanent(code?: string | null): boolean {
  return !!code && ALIYUN_PERMANENT.has(code);
}

// 腾讯云 SMS v2021-01-11 错误码（已核实：腾讯云短信 API 错误码文档）
export function tencentSmsPermanent(code?: string | null): boolean {
  if (!code) return false;
  if (code === "InvalidParameterValue.SdkAppIdNotExist") return false; // 渠道配置
  if (code.startsWith("InvalidParameterValue.")) return true; // 号码/模板参数/内容长度/URL 等
  if (code.startsWith("LimitExceeded.PhoneNumber")) return true; // 同一号码频控 / 单次号码数
  const exact = new Set([
    "FailedOperation.PhoneNumberInBlacklist",
    "FailedOperation.SignatureIncorrectOrUnapproved",
    "FailedOperation.TemplateIncorrectOrUnapproved",
    "FailedOperation.TemplateParamSetNotMatchApprovedTemplate",
    "FailedOperation.ContainSensitiveWord",
    "FailedOperation.MissingSignature",
    "FailedOperation.MissingTemplateToModify",
    "FailedOperation.JsonParseFail",
    "FailedOperation.TemplateUnapprovedOrNotExist",
    "UnsupportedOperation.ContainDomesticAndInternationalPhoneNumber",
    "UnsupportedOperation.UnsupportedRegion",
    "UnsupportedOperation.ChineseMainlandTemplateToGlobalPhone",
    "UnsupportedOperation.GlobalTemplateToChineseMainlandPhone",
  ]);
  // 其余（AuthFailure.*、UnauthorizedOperation.*、FailedOperation.InsufficientBalanceInSmsPackage、
  // LimitExceeded.AppDailyLimit、RequestLimitExceeded、InternalError.*）→ 临时
  return exact.has(code);
}

// 火山引擎短信（推测：公开文档里只确认了 RE:0005「模板错误」；其余按关键字兜底）
export function volcSmsPermanent(code?: string | null, message?: string | null): boolean {
  if (code === "RE:0005") return true;
  return smsKeywordPermanent(message);
}

/**
 * 关键字兜底（中英文）：服务商错误码不认识时，按错误描述判断是否是「消息本身」的问题。
 * 只匹配明确指向收件人 / 模板 / 签名 / 内容的词，鉴权、余额、频率之类不算。
 */
export function smsKeywordPermanent(message?: string | null): boolean {
  if (!message) return false;
  const m = message.toLowerCase();
  if (/(余额|欠费|鉴权|签名验证|signature ?does ?not ?match|access ?key|权限|throttl|too many requests|系统繁忙|内部错误)/i.test(m)) {
    return false;
  }
  return /(手机号|号码.*(错误|无效|不合法|格式)|invalid (phone|mobile|number)|黑名单|blacklist|模板.*(错误|不存在|未审核|未通过|不匹配)|template.*(invalid|illegal|not ?exist|unapproved|mismatch)|签名.*(错误|不存在|未审核|未通过|不合法)|sign(ature)? .*(illegal|unapproved|not ?exist)|敏感词|sensitive)/i.test(
    m,
  );
}

// ---------------- 邮件 ----------------

/**
 * nodemailer 抛出的错误：responseCode 为 SMTP 回复码。
 * 5xx 中与收件人 / 内容相关的（550/551/552/553/554/556）→ 永久；535/530/534（鉴权）→ 临时（渠道配置）；
 * 4xx → 临时；EENVELOPE（无有效收件人）→ 永久；连接 / 超时 → 临时。（已核实：RFC 5321 + nodemailer 错误码）
 */
export function smtpPermanent(err: { code?: string; responseCode?: number } | null | undefined): boolean {
  if (!err) return false;
  if (err.code === "EENVELOPE") return true;
  const rc = err.responseCode;
  if (typeof rc === "number") {
    if ([530, 534, 535, 538].includes(rc)) return false;
    if (rc >= 550 && rc <= 556) return true;
    if (rc === 501 || rc === 503 || rc === 504) return false; // 命令/语法问题多为渠道实现或配置
  }
  return false;
}

/** Zeabur Email（推测：按 HTTP 语义 + 文案判断） */
export function zeaburEmailPermanent(status: number, message?: string | null): boolean {
  if (status === 422) return true;
  if (status === 400) {
    // 发件域名未验证 = 渠道配置问题（临时），收件人地址问题 = 永久
    if (message && /(domain|from|sender|verify|verified|api key)/i.test(message)) return false;
    return true;
  }
  return false;
}

// ---------------- IM / 机器人 ----------------

// 微信公众号模板消息 errcode（已核实：微信公众平台全局返回码）
const WECHAT_MP_PERMANENT = new Set([
  40003, // invalid openid
  40036, // invalid template_id size
  40037, // invalid template_id
  43004, // require subscribe（用户未关注）
  43101, // user refuse to accept the msg
  47003, // argument invalid（模板字段不合法）
  47001, // data format error
]);
export function wechatMpPermanent(errcode?: number | null): boolean {
  return typeof errcode === "number" && WECHAT_MP_PERMANENT.has(errcode);
}

// 企业微信群机器人 errcode（部分核实）：93000 webhook 无效（渠道）、45009 频率（临时）
const WECOM_PERMANENT = new Set([
  44004, // empty content
  45002, // content too long
  40008, // invalid message type
  40058, // 参数不合法
]);
export function wecomPermanent(errcode?: number | null): boolean {
  return typeof errcode === "number" && WECOM_PERMANENT.has(errcode);
}

// 飞书自定义机器人 code（推测）：19024 关键词校验不通过（内容被拒）→ 永久；19021 签名 / 19022 IP / 11232 频率 → 临时
export function feishuPermanent(code?: number | null, msg?: string | null): boolean {
  if (code === 19024) return true;
  if (code === 9499 && msg && /(content|text|param)/i.test(msg)) return true;
  return false;
}

// 钉钉自定义机器人 errcode（部分核实）：310000 文案区分——关键词不匹配 → 永久；签名 / IP 不符 → 临时
export function dingtalkPermanent(errcode?: number | null, msg?: string | null): boolean {
  if (errcode === 310000) {
    return !!msg && /(keyword|关键词)/i.test(msg) && !/(sign|ip)/i.test(msg);
  }
  return errcode === 400101 || errcode === 400102; // 消息体不合法（推测）
}

// Telegram Bot API（已核实：HTTP 语义 + 描述）：400 chat not found / 403 被用户拉黑 → 永久；401 token、429、5xx → 临时
export function telegramPermanent(errorCode?: number | null, description?: string | null): boolean {
  if (errorCode === 403) return true;
  if (errorCode === 400) {
    return !!description && /(chat not found|peer_id_invalid|user not found|message is too long|message text is empty|can't parse entities|bot can't initiate)/i.test(description);
  }
  return false;
}
