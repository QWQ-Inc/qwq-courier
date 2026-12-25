// AUTH_SECRET 统一解析与启动期自举（会话签名 + 受限密钥 AES 加密都依赖它）。
//
// 安全要点：绝不能用公开已知的默认/占位值在生产环境运行——否则可伪造会话、
// 离线解出受限密钥明文。
//
// 自举策略（见 instrumentation.ts 的 register()）——零配置部署：
//   1. 环境变量 AUTH_SECRET 已设且足够强 → 直接用它（迁移/多实例时最可控，优先）。
//   2. 否则（生产环境）从数据库读取已持久化的密钥；没有则自动生成一枚强密钥并持久化。
//      —— 首次生成后永久固定，重启一直用它、绝不乱变（否则已存受限密钥明文、登录态会全部失效）。
//   3. 开发环境未设 env 时保持回落到开发默认值，不写库、不影响本地既有数据。
// 自举把最终生效的密钥写回 process.env.AUTH_SECRET（进程级全局、跨 bundle 可见，
// Next 16 的 proxy 默认跑在同一个 Node 进程），之后 resolveAuthSecret() 处处返回它。

import { randomBytes } from "crypto";

const DEV_FALLBACK = "dev-insecure-secret-change-me";

/** 持久化密钥在 Setting 表里的键 */
export const AUTH_SECRET_SETTING_KEY = "auth.secret";

/** 公开已知的弱值：源码默认值、文档/compose 占位串等 */
const KNOWN_WEAK = new Set([
  "",
  DEV_FALLBACK,
  "change-me-to-a-random-hex-secret",
  "change-me",
  "changeme",
  "secret",
  "changethis",
  "your-secret-here",
]);

/** 判断是否为弱密钥：过短（<16）或在公开已知弱值名单里 */
export function isWeakAuthSecret(v: string | undefined | null): boolean {
  const s = (v ?? "").trim();
  return s.length < 16 || KNOWN_WEAK.has(s.toLowerCase());
}

let warned = false;

/**
 * 解析当前要使用的密钥字符串。
 * - 已设置且足够强：直接用（自举会把生成/读取到的值写进 process.env.AUTH_SECRET）。
 * - 否则：开发环境打印一次告警并回落到开发默认值；生产环境正常情况下不会走到这里
 *   （自举已写入 env）；真走到了也不抛错，避免构建期 import 崩溃。
 */
export function resolveAuthSecret(): string {
  const v = process.env.AUTH_SECRET;
  if (!isWeakAuthSecret(v)) return (v as string).trim();
  if (process.env.NODE_ENV === "production") {
    // 正常情况下自举已把强密钥写进 env，绝不该走到这里；一旦走到说明自举未生效
    // （DB 不可达被吞、非 Node 运行时、构建期预渲染等），高声 error 让运维可见，
    // 但不抛错以免拖垮构建/边缘运行时——会话与加密此刻并不安全。
    if (!warned) {
      warned = true;
      console.error(
        "[security] 严重：生产环境在用开发默认/弱 AUTH_SECRET 解析密钥——启动自举应已设置强密钥。" +
          "请检查数据库连接与 register() 是否正常，或显式设置 AUTH_SECRET 环境变量。此刻会话签名与受限密钥加密不安全。",
      );
    }
  } else if (!warned) {
    warned = true;
    console.warn(
      "[security] AUTH_SECRET 未设置或过弱，正在使用开发默认值。生产环境会在启动时自动生成并持久化一枚强密钥。",
    );
  }
  return (v && v.trim()) || DEV_FALLBACK;
}

/**
 * 启动期自举：确保有一枚可用的强 AUTH_SECRET，并写入 process.env.AUTH_SECRET。
 * 在 instrumentation.ts 的 register() 里、处理任何请求之前调用。
 */
export async function bootstrapAuthSecret(): Promise<void> {
  // 1) env 已提供且足够强 → 用它
  if (!isWeakAuthSecret(process.env.AUTH_SECRET)) {
    process.env.AUTH_SECRET = (process.env.AUTH_SECRET as string).trim();
    return;
  }

  // 3) 开发环境：保持回落到开发默认值，不写库、不影响本地既有数据
  if (process.env.NODE_ENV !== "production") return;

  // 2) 生产环境且未提供 env：读取已持久化的密钥，没有则生成并持久化
  //    动态 import 以免把数据库适配器拉进 secret.ts 的静态依赖图（会污染 edge bundle）。
  try {
    const { prisma } = await import("./db");
    const row = await prisma.setting.findUnique({ where: { key: AUTH_SECRET_SETTING_KEY } });
    const existing = row ? safeParse(row.value) : null;
    if (existing && !isWeakAuthSecret(existing)) {
      process.env.AUTH_SECRET = existing;
      return;
    }

    // 并发/多实例首启安全：用 create（对主键 key 原子）抢占，而非 upsert（last-writer-wins 会让
    // 各实例分叉成不同密钥）。抢占失败（已有行）→ 回读胜出者真正持久化的值并用它，保证所有实例收敛到同一枚。
    const generated = randomBytes(32).toString("hex");
    try {
      await prisma.setting.create({
        data: { key: AUTH_SECRET_SETTING_KEY, value: JSON.stringify(generated) },
      });
      process.env.AUTH_SECRET = generated;
    } catch {
      const winnerRow = await prisma.setting.findUnique({
        where: { key: AUTH_SECRET_SETTING_KEY },
      });
      const winner = winnerRow ? safeParse(winnerRow.value) : null;
      if (winner && !isWeakAuthSecret(winner)) {
        process.env.AUTH_SECRET = winner;
        return;
      }
      throw new Error("并发创建冲突后回读 AUTH_SECRET 失败");
    }

    console.warn(
      "\n========================================================================\n" +
        "[QWQCourier] 已自动生成并持久化 AUTH_SECRET（存于数据库 / 数据卷），\n" +
        "            重启后保持不变，无需手动配置。\n" +
        "            如需在多实例间共享或便于迁移，可在平台环境变量里设置\n" +
        "            AUTH_SECRET（设了就优先用 env）。该密钥用于会话签名与受限\n" +
        "            API 密钥加密，请勿泄露。\n" +
        "========================================================================\n",
    );
  } catch (e) {
    throw new Error(
      "[security] 无法初始化 AUTH_SECRET：数据库不可用，且未设置 AUTH_SECRET 环境变量。" +
        "请设置一个足够随机的 AUTH_SECRET（如 `openssl rand -hex 32`）后重启，或修复数据库连接。原因：" +
        (e as Error).message,
    );
  }
}

/** 解析 Setting.value（JSON 字符串）为普通字符串；失败返回 null */
function safeParse(value: string): string | null {
  try {
    const v = JSON.parse(value);
    return typeof v === "string" ? v : null;
  } catch {
    return null;
  }
}
