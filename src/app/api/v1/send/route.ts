import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { authenticateApiKey, getClientIp } from "@/lib/api-auth";
import { handleSendRequest } from "@/lib/dispatch/send-service";
import {
  abandonIdempotent,
  beginIdempotent,
  completeIdempotent,
  requestFingerprint,
  validIdempotencyKey,
} from "@/lib/dispatch/idempotency";

const AUTH_CODES: Record<number, string> = { 401: "unauthorized", 403: "ip_not_allowed", 429: "rate_limited" };

// 公开发送接口：外部系统带 API 密钥调用。
// 同步（默认）/ 异步（"async": true → 202）；支持 Idempotency-Key 头；支持多目标 targets[]。
export async function POST(req: Request) {
  const auth = await authenticateApiKey(req);
  if (!auth.ok) {
    return NextResponse.json(
      { success: false, code: AUTH_CODES[auth.status] ?? "unauthorized", error: auth.error },
      { status: auth.status },
    );
  }
  const key = auth.key;
  const ip = getClientIp(req) ?? undefined;

  let body: Record<string, unknown>;
  try {
    const parsed = (await req.json()) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { success: false, code: "invalid_json", error: "请求体不是合法 JSON / invalid JSON body" },
      { status: 400 },
    );
  }

  await prisma.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } }).catch(() => {});

  const idemKey = req.headers.get("idempotency-key")?.trim() || null;
  if (idemKey !== null) {
    if (!validIdempotencyKey(idemKey)) {
      return NextResponse.json(
        {
          success: false,
          code: "invalid_idempotency_key",
          error: "Idempotency-Key 须为 1–255 个可见 ASCII 字符",
        },
        { status: 400 },
      );
    }
    const begun = await beginIdempotent(key.id, idemKey, requestFingerprint(body));
    if (begun.kind === "replay") {
      return new NextResponse(begun.body, {
        status: begun.status,
        headers: { "Content-Type": "application/json", "Idempotent-Replayed": "true", "Idempotency-Key": idemKey },
      });
    }
    if (begun.kind === "mismatch") {
      return NextResponse.json(
        {
          success: false,
          code: "idempotency_key_reused",
          error: "同一个 Idempotency-Key 已用于不同的请求体 / key reused with a different body",
        },
        { status: 422 },
      );
    }
    if (begun.kind === "in_progress") {
      return NextResponse.json(
        {
          success: false,
          code: "idempotency_in_progress",
          error: "相同 Idempotency-Key 的请求正在处理中，请稍后重试 / a request with this key is in progress",
        },
        { status: 409 },
      );
    }
  }

  let result;
  try {
    result = await handleSendRequest(key, body, { requestIp: ip, source: "API" });
  } catch (e) {
    if (idemKey) await abandonIdempotent(key.id, idemKey).catch(() => {});
    throw e;
  }

  const text = JSON.stringify(result.body);
  if (idemKey) {
    // 只记录「已受理（产生了消息）」的请求；发送前的参数/校验错误不占用该键，修正后可用同一键重试
    if (result.created) await completeIdempotent(key.id, idemKey, result.status, text).catch(() => {});
    else await abandonIdempotent(key.id, idemKey).catch(() => {});
  }
  return new NextResponse(text, {
    status: result.status,
    headers: { "Content-Type": "application/json", ...(idemKey ? { "Idempotency-Key": idemKey } : {}) },
  });
}
