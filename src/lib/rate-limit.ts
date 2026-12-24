import "server-only";

// 进程内固定窗口限速器。检查与自增在同一个同步调用里完成、中间没有 await，
// 因此在单线程事件循环下是原子的——消除了「先查库计数再放行」的 TOCTOU 竞态
// （并发请求读到同一旧计数而全部放行）。部署为单副本（SQLite 约束 replicas=1），
// 进程内计数即等于全局计数。

type Bucket = { count: number; reset: number };
const buckets = new Map<string, Bucket>();

/**
 * 命中一次限速：返回 true 表示已超限（应拒绝），false 表示放行并已计数。
 * 同步、原子（无 await）。
 */
export function hitRateLimit(key: string, limit: number, windowMs = 60_000): boolean {
  if (!limit || limit <= 0) return false;
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || now >= b.reset) {
    buckets.set(key, { count: 1, reset: now + windowMs });
    return false;
  }
  if (b.count >= limit) return true;
  b.count += 1;
  return false;
}
