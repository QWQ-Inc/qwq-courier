// 分发可靠性相关的可调参数（环境变量，均有合理默认值）

function num(name: string, def: number, min: number, max: number): number {
  const raw = process.env[name];
  const v = raw === undefined || raw === "" ? def : Number(raw);
  if (!Number.isFinite(v)) return def;
  return Math.min(max, Math.max(min, Math.floor(v)));
}

function bool(name: string, def: boolean): boolean {
  const raw = (process.env[name] ?? "").trim().toLowerCase();
  if (!raw) return def;
  return ["1", "true", "yes", "on"].includes(raw);
}

export const dispatchConfig = {
  /** 同步模式整体截止时间：不会等「渠道数 × 单次超时」，到点即返回 */
  get syncDeadlineMs() {
    return num("DISPATCH_SYNC_DEADLINE_MS", 15_000, 1_000, 120_000);
  },
  /** 单个渠道单次尝试的超时 */
  get attemptTimeoutMs() {
    return num("DISPATCH_ATTEMPT_TIMEOUT_MS", 10_000, 500, 120_000);
  },
  /** 异步模式：每一轮（把分组渠道按策略试一遍）的截止时间 */
  get asyncRoundDeadlineMs() {
    return num("DISPATCH_ASYNC_ROUND_DEADLINE_MS", 60_000, 1_000, 600_000);
  },
  /** 异步模式最多几轮（含第一轮） */
  get asyncMaxAttempts() {
    return num("DISPATCH_ASYNC_MAX_ATTEMPTS", 6, 1, 50);
  },
  get retryBaseMs() {
    return num("DISPATCH_RETRY_BASE_MS", 5_000, 100, 3_600_000);
  },
  get retryMaxMs() {
    return num("DISPATCH_RETRY_MAX_MS", 600_000, 1_000, 86_400_000);
  },
  /** 异步消息从入队起最长重试多久，超过即判失败 */
  get asyncMaxAgeMs() {
    return num("DISPATCH_ASYNC_MAX_AGE_MS", 86_400_000, 10_000, 7 * 86_400_000);
  },
  /** 是否在本进程启动后台 worker（多副本时可只在部分副本开启） */
  get workerEnabled() {
    return bool("DISPATCH_WORKER", true);
  },
  get workerPollMs() {
    return num("DISPATCH_WORKER_POLL_MS", 1_000, 100, 60_000);
  },
  get workerConcurrency() {
    return num("DISPATCH_WORKER_CONCURRENCY", 4, 1, 64);
  },
  /** worker 认领租约：超过这么久没完成，视为崩溃，允许其他 worker 接手 */
  get leaseMs() {
    return num("DISPATCH_LEASE_MS", 120_000, 5_000, 3_600_000);
  },
  /** 消息记录保留天数（0 = 永久保留） */
  get retentionDays() {
    return num("MESSAGE_RETENTION_DAYS", 30, 0, 3650);
  },
  /** 是否保存正文快照（默认不存，隐私优先） */
  get storeBody() {
    return bool("MESSAGE_STORE_BODY", false);
  },
  /** 状态回调最多投递次数 */
  get webhookMaxAttempts() {
    return num("DISPATCH_WEBHOOK_MAX_ATTEMPTS", 8, 1, 30);
  },
  get webhookTimeoutMs() {
    return num("DISPATCH_WEBHOOK_TIMEOUT_MS", 10_000, 500, 60_000);
  },
};

/** 指数退避（带 ±20% 抖动）：第 n 次失败后等待多久再试。纯函数，便于单测。 */
export function backoffMs(attempt: number, baseMs: number, maxMs: number, rand: () => number = Math.random): number {
  const exp = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
  const jitter = 0.8 + rand() * 0.4;
  return Math.max(0, Math.min(maxMs, Math.round(exp * jitter)));
}
