import "server-only";
import { createHash } from "crypto";
import { prisma } from "@/lib/db";
import { tenantDb } from "@/lib/tenancy/db";

// Idempotency-Key：同一 API 密钥 + 同一键 24 小时内只处理一次。
//  - 首次：占位（PROCESSING，唯一约束保证并发下只有一个请求占到）→ 处理 → 存下响应（DONE）
//  - 重放：同键同请求体 → 原样返回存下的响应（绝不重发）；处理中 → 409；同键不同请求体 → 422
//  - 占位超过 STALE_MS 仍未完成（进程崩溃）→ 允许接手
// 租户：键记录带密钥所属租户，读写经 tenantDb（密钥本身就属于唯一租户，键空间天然隔离）。

export const IDEMPOTENCY_TTL_MS = 24 * 3_600_000;
const STALE_MS = 5 * 60_000;

export function validIdempotencyKey(k: string): boolean {
  return k.length >= 1 && k.length <= 255 && /^[\x21-\x7e]+$/.test(k);
}

/** 请求指纹：对 JSON 做键排序后的 sha256，字段顺序不同视为同一请求 */
export function requestFingerprint(body: unknown): string {
  const canon = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(canon);
    if (v && typeof v === "object") {
      return Object.fromEntries(
        Object.keys(v as Record<string, unknown>)
          .sort()
          .map((k) => [k, canon((v as Record<string, unknown>)[k])]),
      );
    }
    return v;
  };
  return createHash("sha256").update(JSON.stringify(canon(body))).digest("hex");
}

export type IdemBegin =
  | { kind: "new" }
  | { kind: "replay"; status: number; body: string }
  | { kind: "in_progress" }
  | { kind: "mismatch" };

function isUniqueViolation(e: unknown): boolean {
  const code = (e as { code?: string })?.code;
  const msg = e instanceof Error ? e.message : String(e);
  return code === "P2002" || /unique constraint/i.test(msg);
}

export async function beginIdempotent(
  tenantId: string,
  apiKeyId: string,
  key: string,
  requestHash: string,
): Promise<IdemBegin> {
  const db = tenantDb(tenantId);
  for (let i = 0; i < 3; i++) {
    try {
      await db.idempotencyKey.create({
        data: { apiKeyId, key, requestHash, expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS) },
      });
      return { kind: "new" };
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
    }
    const row = await db.idempotencyKey.findUnique({ where: { apiKeyId_key: { apiKeyId, key } } });
    if (!row) continue; // 刚被清理掉，重试占位
    if (row.expiresAt.getTime() < Date.now()) {
      await db.idempotencyKey.deleteMany({ where: { id: row.id, expiresAt: row.expiresAt } });
      continue;
    }
    if (row.requestHash !== requestHash) return { kind: "mismatch" };
    if (row.status === "DONE" && row.responseStatus != null) {
      return { kind: "replay", status: row.responseStatus, body: row.responseBody ?? "{}" };
    }
    if (Date.now() - row.createdAt.getTime() > STALE_MS) {
      // 进程崩溃留下的占位：CAS 接手
      const r = await db.idempotencyKey.updateMany({
        where: { id: row.id, status: "PROCESSING", createdAt: row.createdAt },
        data: { createdAt: new Date() },
      });
      if (r.count === 1) return { kind: "new" };
    }
    return { kind: "in_progress" };
  }
  return { kind: "in_progress" };
}

export async function completeIdempotent(tenantId: string, apiKeyId: string, key: string, status: number, body: string) {
  await tenantDb(tenantId).idempotencyKey.update({
    where: { apiKeyId_key: { apiKeyId, key } },
    data: { status: "DONE", responseStatus: status, responseBody: body },
  });
}

/** 处理过程抛异常（未产生确定结果）时释放占位，允许调用方用同一键重试 */
export async function abandonIdempotent(tenantId: string, apiKeyId: string, key: string) {
  await tenantDb(tenantId).idempotencyKey.deleteMany({ where: { apiKeyId, key, status: "PROCESSING" } });
}

export async function purgeExpiredIdempotencyKeys(now = Date.now()) {
  // tenant: global —— 过期清理
  const r = await prisma.idempotencyKey.deleteMany({ where: { expiresAt: { lt: new Date(now) } } });
  return r.count;
}
