import "server-only";
import { createHmac } from "crypto";
import { prisma } from "@/lib/db";
import { tenantDb } from "@/lib/tenancy/db";
import { assertPublicHttpUrl } from "./ssrf";
import { backoffMs, dispatchConfig } from "./config";

// 发给调用方的状态回调（message.status）。
// 签名：X-QWQ-Signature: t=<unix秒>,v1=<hex(HMAC-SHA256(key, `${t}.${body}`))>
//   key = 发送该消息所用 API 密钥的 SHA-256 十六进制串（调用方可自行用密钥算出，平台不另存密钥明文）。
// 失败（非 2xx / 网络错误）按指数退避重投，最多 DISPATCH_WEBHOOK_MAX_ATTEMPTS 次。

export function signWebhook(keyHex: string, timestamp: number, body: string): string {
  const v1 = createHmac("sha256", keyHex).update(`${timestamp}.${body}`).digest("hex");
  return `t=${timestamp},v1=${v1}`;
}

/** 调用方校验参考实现（也用于单测） */
export function verifyWebhookSignature(keyHex: string, header: string, body: string, toleranceSec = 300): boolean {
  const parts = Object.fromEntries(header.split(",").map((kv) => kv.split("=") as [string, string]));
  const t = Number(parts.t);
  if (!Number.isFinite(t) || Math.abs(Date.now() / 1000 - t) > toleranceSec) return false;
  return signWebhook(keyHex, t, body) === header;
}

type Delivery = NonNullable<Awaited<ReturnType<typeof prisma.webhookDelivery.findUnique>>>;

async function deliver(d: Delivery): Promise<{ ok: boolean; error?: string }> {
  const ssrf = await assertPublicHttpUrl(d.url);
  if (ssrf) return { ok: false, error: ssrf };
  // 签名密钥：消息回调用发送方 API 密钥的哈希；运营告警（channel.*）用 QUOTA_ALERT_WEBHOOK_SECRET
  // 签名所用密钥只在回调所属租户内查找
  const key = d.apiKeyId ? await tenantDb(d.tenantId).apiKey.findUnique({ where: { id: d.apiKeyId } }) : null;
  const signKey = key?.keyHash ?? (d.event.startsWith("channel.") ? process.env.QUOTA_ALERT_WEBHOOK_SECRET : undefined);
  const ts = Math.floor(Date.now() / 1000);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": "QWQCourier-Webhook/1",
    "X-QWQ-Event": d.event,
    "X-QWQ-Delivery": d.id,
  };
  if (signKey) headers["X-QWQ-Signature"] = signWebhook(signKey, ts, d.payload);
  try {
    const res = await fetch(d.url, {
      method: "POST",
      headers,
      body: d.payload,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(dispatchConfig.webhookTimeoutMs),
    });
    await res.text().catch(() => "");
    if (res.status >= 200 && res.status < 300) return { ok: true };
    return { ok: false, error: `HTTP ${res.status}` };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "request failed" };
  }
}

/** 认领并投递到期的回调（CAS 认领，多副本安全）。返回处理条数 */
export async function processDueWebhooks(limit = 10): Promise<number> {
  const now = new Date();
  // tenant: global —— 跨租户认领到期回调（回调地址与签名密钥都来自该回调自身的租户）
  const due = await prisma.webhookDelivery.findMany({
    where: {
      status: "PENDING",
      nextAttemptAt: { lte: now },
      OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }],
    },
    orderBy: { nextAttemptAt: "asc" },
    take: limit,
  });
  let n = 0;
  for (const d of due) {
    const claimed = await prisma.webhookDelivery.updateMany({
      where: { id: d.id, lockVersion: d.lockVersion, status: "PENDING" },
      data: { lockVersion: { increment: 1 }, lockedUntil: new Date(Date.now() + 60_000) },
    });
    if (claimed.count !== 1) continue;
    n++;
    const r = await deliver(d);
    const attempts = d.attempts + 1;
    if (r.ok) {
      await prisma.webhookDelivery.update({
        where: { id: d.id },
        data: { status: "DELIVERED", attempts, lockedUntil: null, lastError: null },
      });
    } else if (attempts >= dispatchConfig.webhookMaxAttempts) {
      await prisma.webhookDelivery.update({
        where: { id: d.id },
        data: { status: "FAILED", attempts, lockedUntil: null, lastError: r.error?.slice(0, 500) },
      });
    } else {
      await prisma.webhookDelivery.update({
        where: { id: d.id },
        data: {
          attempts,
          lockedUntil: null,
          lastError: r.error?.slice(0, 500),
          nextAttemptAt: new Date(Date.now() + backoffMs(attempts, 10_000, 3_600_000)),
        },
      });
    }
  }
  return n;
}
