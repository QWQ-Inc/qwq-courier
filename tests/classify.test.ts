import { describe, it, expect, vi } from "vitest";
import {
  aliyunSmsPermanent,
  tencentSmsPermanent,
  smtpPermanent,
  wechatMpPermanent,
  telegramPermanent,
  dingtalkPermanent,
  smsKeywordPermanent,
  permanentByHttpStatus,
} from "@/lib/dispatch/classify";
import { dispatchResolved, resolveTarget } from "@/lib/dispatch/engine";
import { fakeProvider, makeGroup } from "./helpers";

describe("错误分类表", () => {
  it("阿里云：号码/模板/签名永久，欠费/限流临时", () => {
    expect(aliyunSmsPermanent("isv.MOBILE_NUMBER_ILLEGAL")).toBe(true);
    expect(aliyunSmsPermanent("isv.SMS_TEMPLATE_ILLEGAL")).toBe(true);
    expect(aliyunSmsPermanent("isv.BUSINESS_LIMIT_CONTROL")).toBe(true);
    expect(aliyunSmsPermanent("isv.OUT_OF_SERVICE")).toBe(false);
    expect(aliyunSmsPermanent("Throttling.User")).toBe(false);
    expect(aliyunSmsPermanent(undefined)).toBe(false);
  });
  it("腾讯云：InvalidParameterValue.* 永久（SdkAppId 除外），鉴权/余额临时", () => {
    expect(tencentSmsPermanent("InvalidParameterValue.IncorrectPhoneNumber")).toBe(true);
    expect(tencentSmsPermanent("FailedOperation.TemplateIncorrectOrUnapproved")).toBe(true);
    expect(tencentSmsPermanent("LimitExceeded.PhoneNumberDailyLimit")).toBe(true);
    expect(tencentSmsPermanent("InvalidParameterValue.SdkAppIdNotExist")).toBe(false);
    expect(tencentSmsPermanent("AuthFailure.SignatureFailure")).toBe(false);
    expect(tencentSmsPermanent("FailedOperation.InsufficientBalanceInSmsPackage")).toBe(false);
  });
  it("SMTP：550/553/EENVELOPE 永久，535/4xx/连接错误临时", () => {
    expect(smtpPermanent({ responseCode: 550 })).toBe(true);
    expect(smtpPermanent({ responseCode: 553 })).toBe(true);
    expect(smtpPermanent({ code: "EENVELOPE" })).toBe(true);
    expect(smtpPermanent({ responseCode: 535, code: "EAUTH" })).toBe(false);
    expect(smtpPermanent({ responseCode: 421 })).toBe(false);
    expect(smtpPermanent({ code: "ETIMEDOUT" })).toBe(false);
  });
  it("其他：微信/Telegram/钉钉/HTTP/关键字", () => {
    expect(wechatMpPermanent(40003)).toBe(true);
    expect(wechatMpPermanent(45009)).toBe(false);
    expect(telegramPermanent(403, "Forbidden: bot was blocked by the user")).toBe(true);
    expect(telegramPermanent(400, "Bad Request: chat not found")).toBe(true);
    expect(telegramPermanent(429, "Too Many Requests")).toBe(false);
    expect(dingtalkPermanent(310000, "keywords not in content")).toBe(true);
    expect(dingtalkPermanent(310000, "sign not match")).toBe(false);
    expect(permanentByHttpStatus(422)).toBe(true);
    expect(permanentByHttpStatus(401)).toBe(false);
    expect(permanentByHttpStatus(503)).toBe(false);
    expect(smsKeywordPermanent("手机号码格式错误")).toBe(true);
    expect(smsKeywordPermanent("账户余额不足")).toBe(false);
    expect(smsKeywordPermanent("unknown weird error")).toBe(false);
  });
});

describe("引擎：永久失败立即停止，临时失败换渠道", () => {
  it("永久失败 → 422 message_rejected，后面的渠道不再尝试", async () => {
    const second = vi.fn(async () => ({ ok: true }));
    const p1 = fakeProvider(async () => ({ ok: false, error: "invalid phone", permanent: true, code: "X" }));
    const p2 = fakeProvider(second);
    const { group } = await makeGroup({ strategy: "PRIORITY", channels: [{ provider: p1, priority: 1 }, { provider: p2, priority: 2 }] });
    const r = await resolveTarget({ group: group.code }, { content: "hi", to: "x" }, "default");
    if (!r.ok) throw new Error("resolve failed");
    const o = await dispatchResolved(r.target);
    expect(o.ok).toBe(false);
    expect(o.status).toBe(422);
    expect(o.code).toBe("message_rejected");
    expect(o.retryable).toBe(false);
    expect(second).not.toHaveBeenCalled();
    expect(o.attempts).toHaveLength(1);
  });

  it("临时失败 → 换下一个渠道直到成功", async () => {
    const p1 = fakeProvider(async () => ({ ok: false, error: "HTTP 503" }));
    const p2 = fakeProvider(async () => ({ ok: true, info: "done", providerMessageId: "pm-1" }));
    const { group, channels } = await makeGroup({ strategy: "PRIORITY", channels: [{ provider: p1, priority: 1 }, { provider: p2, priority: 2 }] });
    const r = await resolveTarget({ group: group.code }, { content: "hi" }, "default");
    if (!r.ok) throw new Error("resolve failed");
    const o = await dispatchResolved(r.target);
    expect(o.ok).toBe(true);
    expect(o.channelId).toBe(channels[1].id);
    expect(o.providerMessageId).toBe("pm-1");
    expect(o.attempts.map((a) => a.ok)).toEqual([false, true]);
  });

  it("全部临时失败 → 503 all_channels_failed（可重试）", async () => {
    const p1 = fakeProvider(async () => ({ ok: false, error: "boom" }));
    const { group } = await makeGroup({ channels: [{ provider: p1 }, { provider: p1 }] });
    const r = await resolveTarget({ group: group.code }, { content: "hi" }, "default");
    if (!r.ok) throw new Error("resolve failed");
    const o = await dispatchResolved(r.target);
    expect(o.status).toBe(503);
    expect(o.code).toBe("all_channels_failed");
    expect(o.retryable).toBe(true);
    expect(o.attempts).toHaveLength(2);
  });

  it("渠道抛异常 / 超时都按临时处理", async () => {
    const p1 = fakeProvider(async () => {
      throw new Error("crash");
    });
    const p2 = fakeProvider(() => new Promise(() => {})); // 永不返回
    const p3 = fakeProvider(async () => ({ ok: true }));
    const { group } = await makeGroup({
      strategy: "PRIORITY",
      channels: [{ provider: p1, priority: 1 }, { provider: p2, priority: 2 }, { provider: p3, priority: 3 }],
    });
    const r = await resolveTarget({ group: group.code }, { content: "hi" }, "default");
    if (!r.ok) throw new Error("resolve failed");
    const o = await dispatchResolved(r.target, { attemptTimeoutMs: 200 });
    expect(o.ok).toBe(true);
    expect(o.attempts[1].code).toBe("timeout");
  });

  it("整体截止时间：到点即停，返回 deadline_exceeded", async () => {
    const slow = fakeProvider(() => new Promise(() => {}));
    const { group } = await makeGroup({ channels: [{ provider: slow }, { provider: slow }, { provider: slow }] });
    const r = await resolveTarget({ group: group.code }, { content: "hi" }, "default");
    if (!r.ok) throw new Error("resolve failed");
    const t0 = Date.now();
    const o = await dispatchResolved(r.target, { deadlineAt: Date.now() + 300, attemptTimeoutMs: 10_000 });
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(o.code).toBe("deadline_exceeded");
    expect(o.status).toBe(503);
  });
});
