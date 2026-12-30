import "server-only";
import { prisma } from "@/lib/db";
import { tenantDb } from "@/lib/tenancy/db";
import { resolveConfig } from "@/lib/comm/credentials";
import { aliyunRpcRequest } from "./providers/aliyun-sms";
import { tencentSmsRequest } from "./providers/tencent-sms";
import { getAccessToken } from "./providers/wechat-mp";
import type { ChannelConfig } from "./types";

// 上游额度 / 状态同步：从服务商官方接口拉取账户额度、余额、日配额，存一份快照（不含凭证）。
//  - 发送时：快照显示「已用尽 / 已暂停」且仍新鲜 → 该渠道像本地限速一样被跳过（尝试记录里写明原因）
//  - 额度低于阈值 → 发 channel.quota_low 告警回调 + 后台提示
// 只实现能从官方文档确认的接口；其余服务商标为「上游未提供」，不猜。
// 租户：快照带渠道的 tenantId；后台定时同步跨租户遍历渠道（tenant: global），每个渠道按其租户读写。

export type QuotaStatus = "ok" | "low" | "exhausted" | "paused" | "error" | "unsupported" | "unknown";

export type QuotaReading = {
  limit?: number | null;
  used?: number | null;
  remaining?: number | null;
  unit: string;
  label: string;
  /** remaining ≤ 0 时是否意味着发不出去（余额类可能还有信用额度/套餐，不算） */
  exhaustible: boolean;
  /** 上游明确给出的状态（如发送已被暂停） */
  status?: "paused" | "exhausted";
  /** 金额类额度（低额度阈值按金额算） */
  money?: boolean;
  detail?: unknown;
};

type QuotaFetcher = (config: ChannelConfig, signal?: AbortSignal) => Promise<QuotaReading>;

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(String(v).replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

/** 北京时间 yyyymmddhh（腾讯云短信统计接口的时间格式） */
function bjHour(d: Date): string {
  const t = new Date(d.getTime() + 8 * 3_600_000).toISOString();
  return t.slice(0, 4) + t.slice(5, 7) + t.slice(8, 10) + t.slice(11, 13);
}

// ---------- 腾讯云短信：套餐包统计 DescribeSmsPackageStatistics（sms 2021-01-11） ----------
async function tencentQuota(config: ChannelConfig, signal?: AbortSignal): Promise<QuotaReading> {
  const { secretId, secretKey, sdkAppId, region } = config;
  if (!secretId || !secretKey || !sdkAppId) throw new Error("腾讯云短信配置不完整 / incomplete config");
  const res = await tencentSmsRequest(
    { secretId, secretKey, region },
    "DescribeSmsPackageStatistics",
    { SmsSdkAppId: sdkAppId, BeginTime: "2019010100", EndTime: bjHour(new Date()), Limit: 100, Offset: 0 },
    signal,
  );
  const data = (await res.json().catch(() => null)) as {
    Response?: { Error?: { Code?: string; Message?: string }; SmsPackagesStatisticsSet?: Record<string, unknown>[] };
  } | null;
  const r = data?.Response;
  if (!r) throw new Error(`HTTP ${res.status}`);
  if (r.Error) throw new Error(`${r.Error.Code}: ${r.Error.Message}`);
  const now = Date.now() / 1000;
  const pkgs = (r.SmsPackagesStatisticsSet ?? []).map((p) => {
    const amount = num(p.AmountOfPackage ?? p.PackageAmount) ?? 0;
    const usage = num(p.CurrentUsage) ?? 0;
    const exp = num(p.PackageExpiredUnixTime);
    return { id: p.PackageId, type: p.TypeOfPackage ?? p.PackageType, amount, usage, expiredAt: exp, active: !exp || exp > now };
  });
  const active = pkgs.filter((p) => p.active);
  const limit = active.reduce((a, p) => a + p.amount, 0);
  const used = active.reduce((a, p) => a + p.usage, 0);
  return {
    limit: active.length ? limit : null,
    used: active.length ? used : null,
    remaining: active.length ? Math.max(0, limit - used) : null,
    unit: "条",
    label: "短信套餐包剩余",
    // 只有确实有套餐包时，剩余 0 才判定为用尽；没有任何套餐包时状态未知（可能是后付费）
    exhaustible: active.length > 0,
    detail: { packages: active.slice(0, 20) },
  };
}

// ---------- 阿里云：账户可用余额 QueryAccountBalance（BSS OpenAPI 2017-12-14） ----------
async function aliyunQuota(config: ChannelConfig, signal?: AbortSignal): Promise<QuotaReading> {
  const { accessKeyId, accessKeySecret } = config;
  if (!accessKeyId || !accessKeySecret) throw new Error("阿里云配置不完整 / incomplete config");
  const res = await aliyunRpcRequest(
    "business.aliyuncs.com",
    "2017-12-14",
    "QueryAccountBalance",
    { accessKeyId, accessKeySecret },
    {},
    signal,
  );
  const data = (await res.json().catch(() => null)) as {
    Success?: boolean;
    Code?: string;
    Message?: string;
    Data?: { AvailableAmount?: string; AvailableCashAmount?: string; CreditAmount?: string; Currency?: string };
  } | null;
  if (!data) throw new Error(`HTTP ${res.status}`);
  if (data.Success === false || !data.Data) throw new Error(`${data.Code ?? res.status}: ${data.Message ?? "query failed"}`);
  const d = data.Data;
  return {
    remaining: num(d.AvailableAmount),
    unit: d.Currency || "CNY",
    label: "账户可用余额（短信套餐包另计）",
    exhaustible: false, // 余额为 0 时仍可能有短信套餐包 / 信用额度，不据此跳过渠道
    money: true,
    detail: { availableAmount: d.AvailableAmount, availableCashAmount: d.AvailableCashAmount, creditAmount: d.CreditAmount, currency: d.Currency },
  };
}

// ---------- 微信公众号：模板消息接口日调用配额 openapi/quota/get ----------
async function wechatMpQuota(config: ChannelConfig, signal?: AbortSignal): Promise<QuotaReading> {
  const { appId, appSecret } = config;
  if (!appId || !appSecret) throw new Error("微信公众号配置不完整 / incomplete config");
  const token = await getAccessToken(appId, appSecret);
  if (!token) throw new Error("获取 access_token 失败");
  const res = await fetch(`https://api.weixin.qq.com/cgi-bin/openapi/quota/get?access_token=${token}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cgi_path: "/cgi-bin/message/template/send" }),
    cache: "no-store",
    signal,
  });
  const data = (await res.json().catch(() => null)) as {
    errcode?: number;
    errmsg?: string;
    quota?: { daily_limit?: number; used?: number; remain?: number };
  } | null;
  if (!data) throw new Error(`HTTP ${res.status}`);
  if (data.errcode) throw new Error(`errcode ${data.errcode}: ${data.errmsg ?? ""}`);
  const q = data.quota ?? {};
  return {
    limit: num(q.daily_limit),
    used: num(q.used),
    remaining: num(q.remain),
    unit: "次/日",
    label: "模板消息日调用额度",
    exhaustible: true,
    detail: { quota: q },
  };
}

/** 支持上游额度查询的服务商。其余（SMTP、Webhook、群机器人、Telegram、火山、Zeabur、Photon）上游未提供或未核实。 */
export const QUOTA_FETCHERS: Record<string, QuotaFetcher> = {
  TENCENT: tencentQuota,
  ALIYUN: aliyunQuota,
  WECHAT_MP: wechatMpQuota,
};

export function quotaSupported(provider: string): boolean {
  return !!QUOTA_FETCHERS[provider];
}

function envNum(name: string, def: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && process.env[name] !== undefined && process.env[name] !== "" ? v : def;
}

export const quotaConfig = {
  /** 自动同步间隔，0 关闭（默认 15 分钟） */
  get syncIntervalMs() {
    return envNum("QUOTA_SYNC_INTERVAL_MS", 15 * 60_000);
  },
  /** 「已用尽 / 已暂停」快照在多久内有效（过期后不再据此跳过渠道，等下次同步） */
  get staleMs() {
    return envNum("QUOTA_STALE_MS", 2 * 3_600_000);
  },
  get lowPercent() {
    return envNum("QUOTA_LOW_PERCENT", 10);
  },
  get lowRemaining() {
    return envNum("QUOTA_LOW_REMAINING", 100);
  },
  get lowBalance() {
    return envNum("QUOTA_LOW_BALANCE", 10);
  },
};

/** 由读数算出状态（纯函数，便于单测） */
export function quotaStatusOf(r: QuotaReading, cfg = quotaConfig): QuotaStatus {
  if (r.status) return r.status;
  if (r.remaining === null || r.remaining === undefined) return "ok";
  if (r.exhaustible && r.remaining <= 0) return "exhausted";
  if (r.money) return r.remaining < cfg.lowBalance ? "low" : "ok";
  if (r.limit && r.limit > 0) return (r.remaining / r.limit) * 100 < cfg.lowPercent ? "low" : "ok";
  return r.remaining < cfg.lowRemaining ? "low" : "ok";
}

const ALERT_STATUSES = new Set<QuotaStatus>(["low", "exhausted", "paused"]);
const BLOCKING = new Set<string>(["exhausted", "paused"]);

function scrub(msg: string): string {
  return msg.replace(/access_token=[^&\s]+/gi, "access_token=***").slice(0, 500);
}

/**
 * 同步一个渠道的上游额度快照，必要时发低额度告警。
 * 传 tenantId 时只在该租户内定位渠道（后台 / 租户 API 手动刷新用）；不传 = 后台 worker 跨租户同步。
 */
export async function syncChannelQuota(channelId: string, tenantId?: string) {
  const ch = tenantId
    ? await tenantDb(tenantId).channel.findUnique({ where: { id: channelId }, include: { group: true } })
    : // tenant: global —— 后台同步按渠道 id 定位，随后一切读写都按渠道自身的租户
      await prisma.channel.findUnique({ where: { id: channelId }, include: { group: true } });
  if (!ch) return null;
  const db = tenantDb(ch.tenantId);
  const fetcher = QUOTA_FETCHERS[ch.provider];
  const now = new Date();
  if (!fetcher) {
    return db.channelQuota.upsert({
      where: { channelId },
      create: { channelId, supported: false, status: "unsupported", fetchedAt: now },
      update: { supported: false, status: "unsupported", error: null, fetchedAt: now },
    });
  }
  const prev = await db.channelQuota.findUnique({ where: { channelId } });
  let data: {
    supported: boolean;
    status: QuotaStatus;
    limitValue: number | null;
    used: number | null;
    remaining: number | null;
    unit: string | null;
    label: string | null;
    detail: string | null;
    error: string | null;
  };
  try {
    const r = await fetcher(resolveConfig(ch.config), AbortSignal.timeout(15_000));
    data = {
      supported: true,
      status: quotaStatusOf(r),
      limitValue: r.limit ?? null,
      used: r.used ?? null,
      remaining: r.remaining ?? null,
      unit: r.unit,
      label: r.label,
      detail: r.detail ? JSON.stringify(r.detail).slice(0, 4000) : null,
      error: null,
    };
  } catch (e) {
    // 查询失败：保留上次读数，只标错误（不影响路由）
    data = {
      supported: true,
      status: "error",
      limitValue: prev?.limitValue ?? null,
      used: prev?.used ?? null,
      remaining: prev?.remaining ?? null,
      unit: prev?.unit ?? null,
      label: prev?.label ?? null,
      detail: prev?.detail ?? null,
      error: scrub(e instanceof Error ? e.message : String(e)),
    };
  }

  // 首次进入告警状态，或从「偏低」恶化为「用尽 / 暂停」时告警
  const shouldAlert =
    ALERT_STATUSES.has(data.status) &&
    (!prev?.lowNotifiedAt || (prev.status !== data.status && BLOCKING.has(data.status)));
  const recovered = data.status === "ok";
  const row = await db.channelQuota.upsert({
    where: { channelId },
    create: { channelId, ...data, fetchedAt: now, lowNotifiedAt: shouldAlert ? now : null },
    update: {
      ...data,
      fetchedAt: now,
      ...(shouldAlert ? { lowNotifiedAt: now } : recovered ? { lowNotifiedAt: null } : {}),
    },
  });
  if (shouldAlert) await emitQuotaAlert(ch, row).catch(() => {});
  return row;
}

async function emitQuotaAlert(
  ch: { id: string; tenantId: string; name: string; provider: string; group: { code: string; method: string } },
  q: { status: string; limitValue: number | null; used: number | null; remaining: number | null; unit: string | null; label: string | null; fetchedAt: Date },
) {
  console.warn(`[quota] 渠道「${ch.name}」上游额度 ${q.status}：剩余 ${q.remaining ?? "?"}${q.unit ?? ""}`);
  const url = process.env.QUOTA_ALERT_WEBHOOK_URL;
  if (!url) return;
  const payload = {
    event: "channel.quota_low",
    tenantId: ch.tenantId,
    channelId: ch.id,
    channel: ch.name,
    provider: ch.provider,
    group: ch.group.code,
    method: ch.group.method,
    status: q.status,
    limit: q.limitValue,
    used: q.used,
    remaining: q.remaining,
    unit: q.unit,
    label: q.label,
    fetchedAt: q.fetchedAt.toISOString(),
    occurredAt: new Date().toISOString(),
  };
  // 运营告警地址是实例级配置（QUOTA_ALERT_WEBHOOK_URL），记录归属到渠道所在租户
  await tenantDb(ch.tenantId).webhookDelivery.create({
    data: { url, event: "channel.quota_low", payload: JSON.stringify(payload) },
  });
  import("./queue").then((m) => m.wakeWorker()).catch(() => {});
}

/** 同步到期（快照早于同步间隔）的所有启用渠道。多副本时以库里的 fetchedAt 去重。 */
export async function syncDueQuotas(now = Date.now()): Promise<number> {
  const interval = quotaConfig.syncIntervalMs;
  if (!interval) return 0;
  const providers = Object.keys(QUOTA_FETCHERS);
  // tenant: global —— 后台跨租户找到期渠道；syncChannelQuota 按每个渠道自身租户读写
  const chans = await prisma.channel.findMany({ where: { enabled: true, provider: { in: providers } }, select: { id: true } });
  if (chans.length === 0) return 0;
  const snaps = await prisma.channelQuota.findMany({ where: { channelId: { in: chans.map((c) => c.id) } } });
  const fresh = new Map(snaps.map((s) => [s.channelId, s.fetchedAt.getTime()]));
  let n = 0;
  for (const c of chans) {
    const t = fresh.get(c.id);
    if (t !== undefined && now - t < interval) continue;
    await syncChannelQuota(c.id).catch(() => {});
    n++;
  }
  return n;
}

/** 路由用：哪些渠道因上游「已用尽 / 已暂停」应被跳过（快照需新鲜）。返回 channelId → 原因 */
export async function blockedByQuota(channelIds: string[], now = Date.now()): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (channelIds.length === 0) return out;
  // tenant: global —— 只按调用方给的渠道 id（已在本租户分组内查出）查快照
  const rows = await prisma.channelQuota.findMany({
    where: { channelId: { in: channelIds }, status: { in: [...BLOCKING] } },
  });
  for (const r of rows) {
    if (now - r.fetchedAt.getTime() > quotaConfig.staleMs) continue;
    const what = r.status === "paused" ? "上游已暂停发送" : "上游额度已用尽";
    out.set(r.channelId, `${what}（${r.label ?? "额度"}剩余 ${r.remaining ?? 0}${r.unit ?? ""}，同步于 ${r.fetchedAt.toISOString()}），已跳过`);
  }
  return out;
}

/** 对外输出的快照视图 */
export function quotaView(q: Awaited<ReturnType<typeof prisma.channelQuota.findUnique>>, provider: string) {
  if (!q) {
    return { supported: quotaSupported(provider), status: quotaSupported(provider) ? "unknown" : "unsupported" };
  }
  return {
    supported: q.supported,
    status: q.status,
    label: q.label,
    limit: q.limitValue,
    used: q.used,
    remaining: q.remaining,
    unit: q.unit,
    error: q.error,
    fetchedAt: q.fetchedAt.toISOString(),
  };
}
