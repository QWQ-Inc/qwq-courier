import { describe, it, expect, vi, afterEach } from "vitest";
import { createHash } from "crypto";
import { prisma } from "@/lib/db";
import { parseReceipts, receiptToken } from "@/lib/dispatch/receipts";
import { POST as receiptPOST } from "@/app/api/receipts/[channelId]/route";
import { handleSendRequest } from "@/lib/dispatch/send-service";
import { processDueWebhooks, signWebhook, verifyWebhookSignature } from "@/lib/dispatch/webhook-out";
import { resolveAuthSecret } from "@/lib/secret";
import { fakeProvider, makeGroup, makeKey } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

describe("回执解析", () => {
  it("阿里云 / 腾讯云 / 火山 / 邮件事件 / 通用格式", () => {
    expect(
      parseReceipts("ALIYUN", [
        { biz_id: "123^0", success: true, err_code: "DELIVERED" },
        { biz_id: "124^0", success: false, err_code: "MK:0001", err_msg: "空号" },
      ]),
    ).toEqual([
      { providerMessageId: "123^0", status: "delivered", code: "DELIVERED", error: undefined },
      { providerMessageId: "124^0", status: "failed", code: "MK:0001", error: "空号" },
    ]);
    expect(parseReceipts("TENCENT", [{ sid: "s1", report_status: "FAIL", errmsg: "MN:0001", description: "空号" }])[0]).toMatchObject({
      providerMessageId: "s1",
      status: "failed",
    });
    expect(parseReceipts("VOLC", { List: [{ MessageID: "v1", Status: 1 }] })[0]).toMatchObject({ providerMessageId: "v1", status: "delivered" });
    expect(parseReceipts("ZEABUR_EMAIL", { type: "email.bounced", data: { id: "e1" } })[0]).toMatchObject({ providerMessageId: "e1", status: "bounced" });
    expect(parseReceipts("WEBHOOK", { providerMessageId: "w1", status: "delivered" })[0]).toMatchObject({ status: "delivered" });
    expect(parseReceipts("WEBHOOK", { providerMessageId: "w1", status: "weird" })).toEqual([]);
  });
});

describe("回执入口 + 状态回调", () => {
  it("令牌校验、更新消息状态、发出 HMAC 签名的 message.status 回调", async () => {
    const { key, raw } = await makeKey();
    const p = fakeProvider(async () => ({ ok: true, providerMessageId: "biz-777" }));
    const { group, channels } = await makeGroup({ method: "SMS", channels: [{ provider: p }] });
    // 让渠道类型解析成阿里云格式：直接改 provider 字段（发送已完成，不再调用）
    const r = await handleSendRequest(key, {
      group: group.code,
      content: "x",
      to: "13800000000",
      callbackUrl: "http://127.0.0.1:9/cb",
    });
    expect(r.status).toBe(200);
    const messageId = r.body.messageId as string;
    await prisma.channel.update({ where: { id: channels[0].id }, data: { provider: "ALIYUN" } });

    const url = (token: string) => `http://localhost/api/receipts/${channels[0].id}?token=${token}`;
    const call = (token: string, body: unknown) =>
      receiptPOST(new Request(url(token), { method: "POST", body: JSON.stringify(body) }), {
        params: Promise.resolve({ channelId: channels[0].id }),
      });

    const bad = await call("deadbeef", [{ biz_id: "biz-777", success: true }]);
    expect(bad.status).toBe(401);

    const token = receiptToken(channels[0].id, resolveAuthSecret());
    const good = await call(token, [{ biz_id: "biz-777", success: true, err_code: "DELIVERED" }]);
    expect(good.status).toBe(200);
    expect(await good.json()).toMatchObject({ code: 0, matched: 1 });
    const m = (await prisma.message.findUnique({ where: { id: messageId } }))!;
    expect(m.status).toBe("delivered");
    expect(m.deliveredAt).toBeTruthy();

    // 迟到的失败回执不会把 delivered 改回去
    await call(token, [{ biz_id: "biz-777", success: false }]);
    expect((await prisma.message.findUnique({ where: { id: messageId } }))!.status).toBe("delivered");

    // 投递状态回调：sent + delivered 两条事件
    const seen: { body: string; sig: string }[] = [];
    const fetchMock = vi.fn(async (u: string, init: RequestInit) => {
      if (!String(u).endsWith("/cb")) return new Response("ok"); // 其他测试留下的回调
      seen.push({ body: String(init.body), sig: String((init.headers as Record<string, string>)["X-QWQ-Signature"]) });
      return new Response("ok", { status: seen.length === 1 ? 500 : 200 }); // 第一次失败，验证重投
    });
    vi.stubGlobal("fetch", fetchMock);
    await processDueWebhooks();
    const pending = await prisma.webhookDelivery.findMany({ where: { messageId }, orderBy: { createdAt: "asc" } });
    expect(pending).toHaveLength(2);
    const failedOnce = pending.find((d) => d.attempts === 1 && d.status === "PENDING");
    expect(failedOnce).toBeTruthy();
    await prisma.webhookDelivery.update({ where: { id: failedOnce!.id }, data: { nextAttemptAt: new Date(Date.now() - 1) } });
    await processDueWebhooks();
    const after = await prisma.webhookDelivery.findMany({ where: { messageId } });
    expect(after.every((d) => d.status === "DELIVERED")).toBe(true);

    const secret = createHash("sha256").update(raw).digest("hex");
    for (const s of seen) expect(verifyWebhookSignature(secret, s.sig, s.body)).toBe(true);
    expect(verifyWebhookSignature(secret, seen[0].sig, seen[0].body + " ")).toBe(false);
    const events = seen.map((s) => JSON.parse(s.body));
    expect(events.map((e) => e.status)).toEqual(expect.arrayContaining(["sent", "delivered"]));
    expect(events[0]).toMatchObject({ event: "message.status", messageId });
  });

  it("签名格式 t=…,v1=…", () => {
    expect(signWebhook("k", 1700000000, "{}")).toMatch(/^t=1700000000,v1=[0-9a-f]{64}$/);
  });
});
