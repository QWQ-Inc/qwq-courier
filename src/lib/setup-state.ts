import "server-only";
import { randomBytes, createHash, timingSafeEqual } from "crypto";
import { prisma } from "./db";

// 首次设置状态：安装码（防抢注）+ 恢复码（忘密码找回）。
// 这些安全材料存在 Setting 表里，不随「全站数据导出」外带（见 data-io.ts 的过滤）。

const SETUP_CODE_KEY = "setup.code";
const RECOVERY_KEY = "auth.recovery";
const RECOVERY_COUNT = 10;

type RecoveryData = { userId: string; codes: { hash: string; used: boolean }[] };

/** 归一化：去掉非字母数字、转小写——容忍用户输入里的空格/短横/大小写差异 */
function normalize(s: string): string {
  return String(s ?? "").replace(/[^a-z0-9]/gi, "").toLowerCase();
}

/** sha256(归一化后的码) -> Buffer，用于恒定时间比较 */
function codeHash(s: string): Buffer {
  return createHash("sha256").update(normalize(s)).digest();
}

/** 把 hex 串按每 4 位加短横，便于阅读/抄写 */
function groupHex(hex: string): string {
  return (hex.match(/.{1,4}/g) ?? [hex]).join("-");
}

function safeParse<T>(value: string | undefined | null): T | null {
  if (value == null) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

/**
 * 启动时确保有安装码（仅当系统还没有任何用户）。
 * - 已有用户：清掉可能残留的安装码，返回 null。
 * - 没有用户：读已存的明文安装码，没有则生成并持久化；返回明文（供日志打印/重启重现）。
 * 说明：此阶段系统尚无任何数据，安装码本身只授予「创建第一个管理员」的能力，
 *       管理员一旦创建该码立即失效，故存明文可接受且更便于运维重看。
 */
export async function ensureSetupCode(): Promise<string | null> {
  const userCount = await prisma.user.count();
  if (userCount > 0) {
    await prisma.setting.deleteMany({ where: { key: SETUP_CODE_KEY } }).catch(() => {});
    return null;
  }
  const row = await prisma.setting.findUnique({ where: { key: SETUP_CODE_KEY } });
  const existing = safeParse<string>(row?.value);
  if (existing) return existing;

  const code = groupHex(randomBytes(6).toString("hex")); // 12 hex -> XXXX-XXXX-XXXX
  await prisma.setting.upsert({
    where: { key: SETUP_CODE_KEY },
    create: { key: SETUP_CODE_KEY, value: JSON.stringify(code) },
    update: { value: JSON.stringify(code) },
  });
  return code;
}

/** 校验安装码（恒定时间）。无码或不匹配均返回 false。 */
export async function verifySetupCode(input: string): Promise<boolean> {
  if (!normalize(input)) return false;
  const row = await prisma.setting.findUnique({ where: { key: SETUP_CODE_KEY } });
  const code = safeParse<string>(row?.value);
  if (!code) return false;
  const a = codeHash(input);
  const b = codeHash(code);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * 初始化完成：为拥有者生成一组恢复码（只存哈希），清除安装码。
 * 返回明文恢复码（仅此一次展示）。
 */
export async function finalizeSetup(ownerId: string): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_COUNT }, () =>
    groupHex(randomBytes(16).toString("hex")),
  ); // 32 hex -> 8 组（128 位熵）——无盐 sha256 足以抵御离线爆破
  const data: RecoveryData = {
    userId: ownerId,
    codes: codes.map((c) => ({ hash: codeHash(c).toString("hex"), used: false })),
  };
  const value = JSON.stringify(data);
  await prisma.setting.upsert({
    where: { key: RECOVERY_KEY },
    create: { key: RECOVERY_KEY, value },
    update: { value },
  });
  await prisma.setting.deleteMany({ where: { key: SETUP_CODE_KEY } }).catch(() => {});
  return codes;
}

/** 当前是否已配置恢复码 */
export async function hasRecoveryCodes(): Promise<boolean> {
  const row = await prisma.setting.findUnique({ where: { key: RECOVERY_KEY } });
  const data = safeParse<RecoveryData>(row?.value);
  return !!(data?.userId && Array.isArray(data.codes) && data.codes.some((c) => !c.used));
}

/**
 * 用恢复码找回：账号须匹配当初生成恢复码的拥有者，且恢复码未用过。
 * 成功则把该码标记为已用，返回 { userId }；否则返回 null（不泄露具体哪一步错）。
 */
export async function redeemRecoveryCode(
  account: string,
  code: string,
): Promise<{ userId: string } | null> {
  if (!account.trim() || !normalize(code)) return null;
  const row = await prisma.setting.findUnique({ where: { key: RECOVERY_KEY } });
  const data = safeParse<RecoveryData>(row?.value);
  if (!data?.userId || !Array.isArray(data.codes)) return null;

  const user = await prisma.user.findFirst({
    where: { id: data.userId, OR: [{ email: account.trim() }, { username: account.trim() }] },
  });
  if (!user) return null;

  const h = codeHash(code);
  let matched = -1;
  for (let i = 0; i < data.codes.length; i++) {
    const e = data.codes[i];
    if (!e || e.used || typeof e.hash !== "string") continue;
    let stored: Buffer;
    try {
      stored = Buffer.from(e.hash, "hex");
    } catch {
      continue;
    }
    if (stored.length === h.length && timingSafeEqual(stored, h)) {
      matched = i;
      break;
    }
  }
  if (matched < 0) return null;

  data.codes[matched].used = true;
  await prisma.setting.update({ where: { key: RECOVERY_KEY }, data: { value: JSON.stringify(data) } });
  return { userId: user.id };
}
