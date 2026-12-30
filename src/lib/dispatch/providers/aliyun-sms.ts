import "server-only";
import { createHmac } from "crypto";
import type { ChannelConfig, DispatchPayload, SendOptions, SendResult } from "../types";
import { aliyunSmsPermanent, invalidMessage, networkFailure, smsKeywordPermanent } from "../classify";

// 阿里云短信 SendSms（RPC 风格，HMAC-SHA1 签名）
// 注：需在阿里云控制台预先申请短信签名与模板；templateCode 为模板 CODE。

function percentEncode(s: string): string {
  return encodeURIComponent(s)
    .replace(/\+/g, "%20")
    .replace(/\*/g, "%2A")
    .replace(/%7E/g, "~");
}

/** 阿里云 RPC 风格 OpenAPI 的通用签名请求（HMAC-SHA1）。发送短信与查询账户余额共用。 */
export async function aliyunRpcRequest(
  host: string,
  version: string,
  action: string,
  creds: { accessKeyId: string; accessKeySecret: string; region?: string },
  extra: Record<string, string>,
  signal?: AbortSignal,
): Promise<Response> {
  const params: Record<string, string> = {
    AccessKeyId: creds.accessKeyId,
    Action: action,
    Format: "JSON",
    RegionId: creds.region || "cn-hangzhou",
    SignatureMethod: "HMAC-SHA1",
    SignatureNonce: `${Date.now()}${Math.random().toString(36).slice(2)}`,
    SignatureVersion: "1.0",
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    Version: version,
    ...extra,
  };
  const canonical = Object.keys(params)
    .sort()
    .map((k) => `${percentEncode(k)}=${percentEncode(params[k])}`)
    .join("&");
  const stringToSign = `GET&${percentEncode("/")}&${percentEncode(canonical)}`;
  const signature = createHmac("sha1", `${creds.accessKeySecret}&`).update(stringToSign).digest("base64");
  return fetch(`https://${host}/?${canonical}&Signature=${percentEncode(signature)}`, {
    method: "GET",
    cache: "no-store",
    signal,
  });
}

export async function sendAliyunSms(
  config: ChannelConfig,
  payload: DispatchPayload,
  opts: SendOptions = {},
): Promise<SendResult> {
  const { accessKeyId, accessKeySecret, signName, region } = config;
  if (!accessKeyId || !accessKeySecret || !signName) {
    return { ok: false, error: "阿里云短信配置不完整 / incomplete config" };
  }
  if (!payload.to) return invalidMessage("缺少接收手机号 / missing phone");
  if (!payload.templateCode) return invalidMessage("缺少短信模板 CODE(TemplateCode)");

  const extra: Record<string, string> = {
    PhoneNumbers: payload.to,
    SignName: signName,
    TemplateCode: payload.templateCode,
  };
  if (payload.variables && Object.keys(payload.variables).length) {
    extra.TemplateParam = JSON.stringify(payload.variables);
  }

  try {
    const res = await aliyunRpcRequest(
      "dysmsapi.aliyuncs.com",
      "2017-05-25",
      "SendSms",
      { accessKeyId, accessKeySecret, region },
      extra,
      opts.signal,
    );
    const data = (await res.json().catch(() => null)) as { Code?: string; Message?: string; BizId?: string } | null;
    if (data?.Code === "OK") return { ok: true, info: JSON.stringify(data), providerMessageId: data.BizId };
    return {
      ok: false,
      error: data?.Message || data?.Code || `HTTP ${res.status}`,
      info: JSON.stringify(data),
      code: data?.Code,
      permanent: data?.Code ? aliyunSmsPermanent(data.Code) : smsKeywordPermanent(data?.Message),
    };
  } catch (e) {
    return networkFailure(e);
  }
}
