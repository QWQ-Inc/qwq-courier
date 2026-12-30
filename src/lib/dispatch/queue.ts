import "server-only";
import { randomBytes } from "crypto";
import { prisma } from "@/lib/db";
import { dispatchResolved, resolveTarget, type DispatchOutcome } from "./engine";
import { decryptPayload, finalizeMessage } from "./messages";
import { backoffMs, dispatchConfig } from "./config";
import { processDueWebhooks } from "./webhook-out";
import { purgeExpiredCounters } from "./counters";
import { purgeExpiredIdempotencyKeys } from "./idempotency";
import { purgeOldMessages } from "./messages";
import { syncDueQuotas } from "./quota";

// 异步发送队列：以数据库为队列（Message 表 status=queued + nextAttemptAt），单进程内一个轮询 worker。
//
// 多副本安全：认领用 compare-and-set ——
//   UPDATE "Message" SET status='sending', lockVersion=lockVersion+1, lockedUntil=…
//   WHERE id=? AND lockVersion=<读到的值> AND status=<读到的值>
// 单条 UPDATE 在 Postgres 下持行锁并在提交后重新评估 WHERE，多个副本抢同一行只有一个 count=1。
// SQLite 是单写者，同一语句天然串行（但 SQLite 本身就要求单副本部署）。
// 崩溃恢复：worker 认领时写租约 lockedUntil；超过租约仍是 sending 的消息会被重新认领（至少一次投递）。
// 租户：认领是跨租户的（tenant: global —— 一个 worker 服务所有租户），但每条消息都在其自身 tenantId 下执行：
//   按「租户 + 编号」重新解析目标、只用该租户的分组/渠道、尝试/日志/回调都记到该租户。

const WORKER_ID = `${process.pid}-${randomBytes(4).toString("hex")}`;

type State = {
  timer?: ReturnType<typeof setInterval>;
  running: boolean;
  inflight: number;
  lastCleanup: number;
  lastQuotaSync: number;
};
const g = globalThis as unknown as { __qwqDispatchWorker?: State };
const state: State = (g.__qwqDispatchWorker ??= { running: false, inflight: 0, lastCleanup: 0, lastQuotaSync: 0 });

/** 认领一条到期消息；成功返回 true */
async function claim(m: { id: string; lockVersion: number; status: string }): Promise<boolean> {
  // tenant: global —— 按 id + 版本号 CAS 认领
  const r = await prisma.message.updateMany({
    where: { id: m.id, lockVersion: m.lockVersion, status: m.status },
    data: {
      status: "sending",
      lockVersion: { increment: 1 },
      lockedBy: WORKER_ID,
      lockedUntil: new Date(Date.now() + dispatchConfig.leaseMs),
    },
  });
  return r.count === 1;
}

/** 找出到期可处理的消息并认领（最多 limit 条） */
export async function claimDueMessages(limit: number): Promise<string[]> {
  const now = new Date();
  // tenant: global —— 跨租户认领到期任务
  const candidates = await prisma.message.findMany({
    where: {
      mode: "ASYNC",
      OR: [
        { status: "queued", nextAttemptAt: { lte: now } },
        // 租约过期的 sending（worker 崩溃）→ 重新认领
        { status: "sending", lockedUntil: { lt: now } },
      ],
    },
    orderBy: { nextAttemptAt: "asc" },
    take: limit,
    select: { id: true, lockVersion: true, status: true },
  });
  const claimed: string[] = [];
  for (const c of candidates) if (await claim(c)) claimed.push(c.id);
  return claimed;
}

/** 处理一条已认领的异步消息：跑一轮容灾分发，决定成功 / 失败 / 排下一轮 */
export async function processMessage(id: string, now = Date.now()): Promise<string | null> {
  // tenant: global —— 按已认领的 id 读取，随后一切都按 m.tenantId 执行
  const m = await prisma.message.findUnique({ where: { id } });
  if (!m || m.status !== "sending" || m.lockedBy !== WORKER_ID) return null;
  const round = m.attempts + 1;
  const queued = decryptPayload(m.payload);

  let outcome: DispatchOutcome;
  if (!queued) {
    outcome = {
      ok: false,
      error: "载荷缺失或无法解密（AUTH_SECRET 变更？）/ payload missing",
      code: "message_rejected",
      permanent: true,
      attempts: [],
    };
  } else {
    const resolved = await resolveTarget(queued.target, queued.payload, m.tenantId);
    outcome = resolved.ok
      ? await dispatchResolved(resolved.target, {
          source: m.source,
          apiKeyId: m.apiKeyId ?? undefined,
          requestIp: queued.requestIp,
          deadlineAt: Date.now() + dispatchConfig.asyncRoundDeadlineMs,
        })
      : resolved.outcome;
  }

  const ageMs = now - m.createdAt.getTime();
  const canRetry =
    !outcome.ok &&
    !!outcome.retryable &&
    round < m.maxAttempts &&
    ageMs < dispatchConfig.asyncMaxAgeMs;
  const nextAttemptAt = canRetry
    ? new Date(Date.now() + backoffMs(round, dispatchConfig.retryBaseMs, dispatchConfig.retryMaxMs))
    : undefined;
  return finalizeMessage(m, outcome, { round, final: !canRetry, nextAttemptAt });
}

async function cleanup() {
  await purgeExpiredCounters().catch(() => {});
  await purgeExpiredIdempotencyKeys().catch(() => {});
  await purgeOldMessages().catch(() => {});
}

/** 跑一轮：认领并处理到期消息 + 投递到期回调 + 定期清理。可被测试直接调用。 */
export async function runWorkerOnce(): Promise<{ messages: number; webhooks: number }> {
  const free = Math.max(0, dispatchConfig.workerConcurrency - state.inflight);
  let messages = 0;
  if (free > 0) {
    const ids = await claimDueMessages(free);
    messages = ids.length;
    await Promise.all(
      ids.map(async (id) => {
        state.inflight++;
        try {
          await processMessage(id);
        } catch (e) {
          console.error("[dispatch-worker] process failed", id, e);
          // 交还队列：租约到期后会被重新认领
        } finally {
          state.inflight--;
        }
      }),
    );
  }
  const webhooks = await processDueWebhooks().catch(() => 0);
  // 上游额度同步（到期的才拉；后台慢慢跑，不阻塞队列）
  if (Date.now() - state.lastQuotaSync > 60_000) {
    state.lastQuotaSync = Date.now();
    void syncDueQuotas().catch(() => {});
  }
  if (Date.now() - state.lastCleanup > 10 * 60_000) {
    state.lastCleanup = Date.now();
    await cleanup();
  }
  return { messages, webhooks };
}

let ticking = false;
async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    // 有活就连续跑几轮，把积压的消化掉
    for (let i = 0; i < 20; i++) {
      const r = await runWorkerOnce();
      if (r.messages === 0 && r.webhooks === 0) break;
    }
  } catch (e) {
    console.error("[dispatch-worker] tick failed", e);
  } finally {
    ticking = false;
  }
}

/** 立即触发一次处理（入队后调用，省去等待轮询间隔） */
export function wakeWorker() {
  if (!state.running) return;
  setTimeout(() => void tick(), 0);
}

/** 启动后台 worker（instrumentation 里调用；重复调用无副作用） */
export function startDispatchWorker() {
  if (state.running || !dispatchConfig.workerEnabled) return;
  state.running = true;
  state.timer = setInterval(() => void tick(), dispatchConfig.workerPollMs);
  state.timer.unref?.();
  console.log(`[dispatch-worker] started (${WORKER_ID}), poll ${dispatchConfig.workerPollMs}ms`);
}

export function stopDispatchWorker() {
  if (state.timer) clearInterval(state.timer);
  state.timer = undefined;
  state.running = false;
}

export const __workerId = WORKER_ID;
