import "server-only";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { authenticateTenantAdminKey } from "@/lib/api-auth";
import { generateApiKey, encryptSecret } from "@/lib/hash";
import { logOperation } from "@/lib/audit";
import {
  METHOD_KEYS,
  PROVIDER_FIELDS,
  STRATEGY_KEYS,
  methodOfProvider,
  type MethodKey,
} from "@/lib/constants";
import { IAM_FEATURES } from "@/lib/permissions";
import { serializeConfig, resolveConfig } from "@/lib/comm/credentials";
import { secretKeysOf, getDriver } from "@/lib/comm/registry";
import { extractTemplateVars } from "@/lib/template-vars";
import { tenantDb, type TenantDb } from "./db";
import { DEFAULT_TENANT_ID, tenantLimitsOf, monthStartUtc } from "./shared";
import { findTenantByIdOrRef, deleteTenantCascade, monthlySendsUsed, type TenantRow } from "./tenants";
import { quotaSupported, quotaView, syncChannelQuota } from "@/lib/dispatch/quota";

// 租户管理 API（外部平台把本实例当「源站」为多个工作区开通/管理用）的公共逻辑。
// 鉴权：authenticateTenantAdminKey —— 默认租户里实例管理员签发、开启 allowIam 的高权限密钥。
// 一切租户数据访问都经 tenantDb(tenant.id)，不会越出目标租户。

// ---------- 通用 HTTP 小工具 ----------

export type Json = Record<string, unknown>;

export function ok(body: Json, status = 200) {
  return NextResponse.json({ success: true, ...body }, { status });
}
export function fail(status: number, error: string, extra: Json = {}) {
  return NextResponse.json({ success: false, error, ...extra }, { status });
}

export async function readJson(req: Request): Promise<Json | null> {
  try {
    const v = (await req.json()) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null;
  } catch {
    return null;
  }
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : undefined);
const has = (b: Json, k: string) => Object.prototype.hasOwnProperty.call(b, k);

function parseJsonList(raw: string | null | undefined): string[] {
  try {
    const v = JSON.parse(raw || "[]");
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

function intOrNull(v: unknown, min: number): number | null | "bad" {
  if (v === null) return null;
  if (typeof v !== "number" || !Number.isFinite(v) || !Number.isInteger(v) || v < min) return "bad";
  return v;
}

/** 统一入口：鉴权 + 定位租户。handler 拿到 { tenant, db, ownerId } */
export async function withTenant(
  req: Request,
  idOrRef: string,
  handler: (ctx: { tenant: TenantRow; db: TenantDb; ownerId: string }) => Promise<Response>,
): Promise<Response> {
  const auth = await authenticateTenantAdminKey(req);
  if (!auth.ok) return fail(auth.status, auth.error);
  const tenant = await findTenantByIdOrRef(idOrRef);
  if (!tenant) return fail(404, "租户不存在 / tenant not found");
  return handler({ tenant, db: tenantDb(tenant.id), ownerId: auth.ownerId });
}

export async function withAdmin(
  req: Request,
  handler: (ctx: { ownerId: string }) => Promise<Response>,
): Promise<Response> {
  const auth = await authenticateTenantAdminKey(req);
  if (!auth.ok) return fail(auth.status, auth.error);
  return handler({ ownerId: auth.ownerId });
}

async function audit(ownerId: string, action: string, target: string, tenantId: string) {
  const owner = await prisma.user.findUnique({ where: { id: ownerId } });
  await logOperation(owner, action, `[API] ${target}`, tenantId);
}

// ---------- 租户 ----------

export function tenantView(t: TenantRow) {
  return {
    id: t.id,
    name: t.name,
    externalRef: t.externalRef ?? null,
    status: t.status,
    isDefault: t.id === DEFAULT_TENANT_ID,
    methods: parseJsonList(t.methods),
    features: parseJsonList(t.features),
    monthlySendQuota: t.monthlySendQuota,
    rateLimitPerMin: t.rateLimitPerMin,
    note: t.note ?? null,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
  };
}

/** 解析租户可写字段；返回 data 或错误 */
export function parseTenantInput(
  b: Json,
  creating: boolean,
): { data: Record<string, unknown> } | { error: string } {
  const data: Record<string, unknown> = {};
  if (creating || has(b, "name")) {
    const name = str(b.name);
    if (!name || name.length > 120) return { error: "name 必填且不超过 120 字 / name required (≤120)" };
    data.name = name;
  }
  if (has(b, "externalRef")) {
    if (b.externalRef === null || b.externalRef === "") data.externalRef = null;
    else {
      const ref = str(b.externalRef);
      if (!ref || ref.length > 200) return { error: "externalRef 不超过 200 字 / externalRef too long" };
      data.externalRef = ref;
    }
  }
  if (has(b, "methods")) {
    if (!Array.isArray(b.methods)) return { error: "methods 须为数组 / methods must be an array" };
    const bad = b.methods.map(String).filter((m) => !METHOD_KEYS.includes(m as MethodKey));
    if (bad.length) return { error: `未知分发方式 / unknown methods: ${bad.join(",")}` };
    data.methods = JSON.stringify([...new Set(b.methods.map(String))]);
  }
  if (has(b, "features")) {
    if (!Array.isArray(b.features)) return { error: "features 须为数组 / features must be an array" };
    const list = IAM_FEATURES as readonly string[];
    const bad = b.features.map(String).filter((f) => !list.includes(f));
    if (bad.length) return { error: `未知功能 / unknown features: ${bad.join(",")}` };
    data.features = JSON.stringify([...new Set(b.features.map(String))]);
  }
  if (has(b, "monthlySendQuota")) {
    const v = intOrNull(b.monthlySendQuota, 0);
    if (v === "bad") return { error: "monthlySendQuota 须为 ≥0 的整数或 null" };
    data.monthlySendQuota = v;
  }
  if (has(b, "rateLimitPerMin")) {
    const v = intOrNull(b.rateLimitPerMin, 1);
    if (v === "bad") return { error: "rateLimitPerMin 须为 ≥1 的整数或 null" };
    data.rateLimitPerMin = v;
  }
  if (has(b, "status")) {
    if (b.status !== "ACTIVE" && b.status !== "SUSPENDED") return { error: "status 只能是 ACTIVE / SUSPENDED" };
    data.status = b.status;
  }
  if (has(b, "note")) data.note = b.note === null ? null : String(b.note).slice(0, 500);
  return { data };
}

export async function createTenant(ownerId: string, b: Json): Promise<Response> {
  const parsed = parseTenantInput(b, true);
  if ("error" in parsed) return fail(400, parsed.error);
  const ref = parsed.data.externalRef as string | null | undefined;
  if (ref) {
    const existing = await prisma.tenant.findUnique({ where: { externalRef: ref } });
    if (existing) {
      return fail(409, "externalRef 已存在 / externalRef already exists", { tenant: tenantView(existing) });
    }
  }
  const t = await prisma.tenant.create({ data: parsed.data as { name: string } });
  await audit(ownerId, "tenant.create", `${t.name} (${t.externalRef ?? t.id})`, DEFAULT_TENANT_ID);
  return ok({ tenant: tenantView(t) }, 201);
}

export async function updateTenant(ownerId: string, tenant: TenantRow, b: Json): Promise<Response> {
  const parsed = parseTenantInput(b, false);
  if ("error" in parsed) return fail(400, parsed.error);
  if (tenant.id === DEFAULT_TENANT_ID && parsed.data.status === "SUSPENDED") {
    return fail(400, "默认租户不可暂停 / default tenant cannot be suspended");
  }
  const ref = parsed.data.externalRef as string | null | undefined;
  if (ref) {
    const other = await prisma.tenant.findUnique({ where: { externalRef: ref } });
    if (other && other.id !== tenant.id) return fail(409, "externalRef 已存在 / externalRef already exists");
  }
  const t = await prisma.tenant.update({ where: { id: tenant.id }, data: parsed.data });
  await audit(ownerId, "tenant.update", `${t.name} ${JSON.stringify(Object.keys(parsed.data))}`, DEFAULT_TENANT_ID);
  return ok({ tenant: tenantView(t) });
}

export async function deleteTenant(ownerId: string, tenant: TenantRow): Promise<Response> {
  if (tenant.id === DEFAULT_TENANT_ID) return fail(400, "默认租户不可删除 / default tenant cannot be deleted");
  const removed = await deleteTenantCascade(tenant.id);
  await audit(ownerId, "tenant.delete", `${tenant.name} (${tenant.externalRef ?? tenant.id})`, DEFAULT_TENANT_ID);
  return ok({ deleted: tenant.id, removed });
}

// ---------- 密钥 ----------

type KeyRow = NonNullable<Awaited<ReturnType<typeof prisma.apiKey.findUnique>>>;

export function keyView(k: KeyRow) {
  return {
    id: k.id,
    name: k.name,
    type: k.type,
    prefix: k.keyPrefix,
    scopeType: k.scopeType,
    scopes: parseJsonList(k.scopes),
    allowedIps: parseJsonList(k.allowedIps),
    rateLimitPerMin: k.rateLimitPerMin,
    allowIam: k.allowIam,
    enabled: k.enabled,
    source: k.connectClient ?? null,
    lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
    createdAt: k.createdAt.toISOString(),
  };
}

/** 方式范围：显式 scopes → SCOPED；未给且租户限了方式 → SCOPED=租户方式；否则 FULL */
function resolveKeyScopes(
  tenant: TenantRow,
  scopesIn: unknown,
): { scopeType: string; scopes: string[] } | { error: string } {
  const tm = tenantLimitsOf(tenant).methods;
  if (scopesIn === undefined || scopesIn === null) {
    return tm ? { scopeType: "SCOPED", scopes: tm } : { scopeType: "FULL", scopes: [] };
  }
  if (!Array.isArray(scopesIn)) return { error: "scopes 须为分发方式数组 / scopes must be an array of methods" };
  const list = [...new Set(scopesIn.map(String))];
  const bad = list.filter((m) => !METHOD_KEYS.includes(m as MethodKey));
  if (bad.length) return { error: `未知分发方式 / unknown methods: ${bad.join(",")}` };
  const scopes = tm ? list.filter((m) => tm.includes(m)) : list;
  if (scopes.length === 0) return { error: "scopes 为空或不在租户允许范围 / no allowed methods" };
  return { scopeType: "SCOPED", scopes };
}

function parseIps(v: unknown): string[] | null {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) return null;
  return v.map((s) => String(s).trim()).filter(Boolean);
}

export async function createKey(ctx: { tenant: TenantRow; db: TenantDb; ownerId: string }, b: Json) {
  const name = str(b.name);
  if (!name) return fail(400, "name 必填 / name required");
  const type = b.type === "TEST" ? "TEST" : "PRODUCTION";
  const sc = resolveKeyScopes(ctx.tenant, b.scopes);
  if ("error" in sc) return fail(400, sc.error);
  const ips = parseIps(b.allowedIps);
  if (ips === null) return fail(400, "allowedIps 须为数组 / allowedIps must be an array");
  const rl = has(b, "rateLimitPerMin") ? intOrNull(b.rateLimitPerMin, 1) : null;
  if (rl === "bad") return fail(400, "rateLimitPerMin 须为 ≥1 的整数或 null");

  const gen = generateApiKey(type);
  const k = await ctx.db.apiKey.create({
    data: {
      userId: ctx.ownerId,
      name: name.slice(0, 120),
      type,
      keyPrefix: gen.prefix,
      keyHash: gen.hash,
      keyEnc: sc.scopeType === "SCOPED" ? encryptSecret(gen.raw) : null,
      scopeType: sc.scopeType,
      scopes: JSON.stringify(sc.scopes),
      allowedIps: JSON.stringify(ips),
      rateLimitPerMin: type === "TEST" ? rl : null,
      allowIam: b.allowIam === true,
      connectClient: str(b.source) || null,
    },
  });
  await audit(ctx.ownerId, "apikey.create", `${name} [${type}]`, ctx.tenant.id);
  return ok({ key: keyView(k), apiKey: gen.raw }, 201);
}

export async function updateKey(ctx: { tenant: TenantRow; db: TenantDb; ownerId: string }, keyId: string, b: Json) {
  const k = await ctx.db.apiKey.findFirst({ where: { id: keyId } });
  if (!k) return fail(404, "密钥不存在 / key not found");
  const data: Record<string, unknown> = {};
  if (has(b, "name")) {
    const n = str(b.name);
    if (!n) return fail(400, "name 不能为空");
    data.name = n.slice(0, 120);
  }
  if (has(b, "enabled")) {
    if (typeof b.enabled !== "boolean") return fail(400, "enabled 须为布尔");
    data.enabled = b.enabled;
  }
  if (has(b, "scopes")) {
    const sc = resolveKeyScopes(ctx.tenant, b.scopes);
    if ("error" in sc) return fail(400, sc.error);
    data.scopeType = sc.scopeType;
    data.scopes = JSON.stringify(sc.scopes);
    if (sc.scopeType === "FULL") data.keyEnc = null; // 全权限密钥不留存明文
  }
  if (has(b, "allowedIps")) {
    const ips = parseIps(b.allowedIps);
    if (ips === null) return fail(400, "allowedIps 须为数组");
    data.allowedIps = JSON.stringify(ips);
  }
  if (has(b, "rateLimitPerMin")) {
    const rl = intOrNull(b.rateLimitPerMin, 1);
    if (rl === "bad") return fail(400, "rateLimitPerMin 须为 ≥1 的整数或 null");
    data.rateLimitPerMin = rl;
  }
  if (has(b, "priority")) {
    const pr = intOrNull(b.priority, 0);
    if (pr === "bad" || pr === null) return fail(400, "priority 须为 ≥0 的整数");
    data.priority = pr;
  }
  if (has(b, "allowIam")) data.allowIam = b.allowIam === true;
  const updated = await ctx.db.apiKey.update({ where: { id: k.id }, data });
  await audit(ctx.ownerId, "apikey.update", updated.name, ctx.tenant.id);
  return ok({ key: keyView(updated) });
}

export async function rotateKey(ctx: { tenant: TenantRow; db: TenantDb; ownerId: string }, keyId: string) {
  const k = await ctx.db.apiKey.findFirst({ where: { id: keyId } });
  if (!k) return fail(404, "密钥不存在 / key not found");
  const gen = generateApiKey(k.type === "TEST" ? "TEST" : "PRODUCTION");
  const updated = await ctx.db.apiKey.update({
    where: { id: k.id },
    data: {
      keyHash: gen.hash,
      keyPrefix: gen.prefix,
      keyEnc: k.scopeType === "SCOPED" ? encryptSecret(gen.raw) : null,
    },
  });
  await audit(ctx.ownerId, "apikey.rotate", updated.name, ctx.tenant.id);
  return ok({ key: keyView(updated), apiKey: gen.raw });
}

export async function deleteKey(ctx: { tenant: TenantRow; db: TenantDb; ownerId: string }, keyId: string) {
  const k = await ctx.db.apiKey.findFirst({ where: { id: keyId } });
  if (!k) return fail(404, "密钥不存在 / key not found");
  await ctx.db.apiKey.delete({ where: { id: k.id } });
  await audit(ctx.ownerId, "apikey.delete", k.name, ctx.tenant.id);
  return ok({ deleted: k.id });
}

// ---------- 分组 ----------

type GroupRow = NonNullable<Awaited<ReturnType<typeof prisma.channelGroup.findUnique>>>;

export function groupView(g: GroupRow & { _count?: { channels: number } }) {
  return {
    id: g.id,
    code: g.code,
    name: g.name,
    method: g.method,
    strategy: g.strategy,
    enabled: g.enabled,
    channelCount: g._count?.channels,
    createdAt: g.createdAt.toISOString(),
    updatedAt: g.updatedAt.toISOString(),
  };
}

/** 按 id 或编号定位本租户分组 */
export async function findGroup(db: TenantDb, idOrCode: string) {
  const key = decodeURIComponent(idOrCode || "");
  return (
    (await db.channelGroup.findFirst({ where: { id: key } })) ??
    (await db.channelGroup.findFirst({ where: { code: key } }))
  );
}

function methodAllowed(tenant: TenantRow, method: string) {
  const tm = tenantLimitsOf(tenant).methods;
  return !tm || tm.includes(method);
}

export async function createGroup(ctx: { tenant: TenantRow; db: TenantDb; ownerId: string }, b: Json) {
  const method = str(b.method) ?? "";
  const code = str(b.code);
  const name = str(b.name);
  const strategy = str(b.strategy) || "ROUND_ROBIN";
  if (!METHOD_KEYS.includes(method as MethodKey)) return fail(400, "method 无效 / invalid method");
  if (!methodAllowed(ctx.tenant, method)) return fail(403, `租户未开通 ${method} / method not allowed for tenant`);
  if (!code || !/^[\w.\-:]{1,64}$/.test(code)) return fail(400, "code 必填，仅字母数字 _ - . :，≤64 / invalid code");
  if (!name) return fail(400, "name 必填 / name required");
  if (!STRATEGY_KEYS.includes(strategy as (typeof STRATEGY_KEYS)[number])) return fail(400, "strategy 无效");
  if (await ctx.db.channelGroup.findFirst({ where: { code } })) return fail(409, "分组编号已存在 / group code exists");
  const g = await ctx.db.channelGroup.create({
    data: { method, code, name, strategy, enabled: b.enabled === false ? false : true },
  });
  await audit(ctx.ownerId, "group.create", `${name} (${code})`, ctx.tenant.id);
  return ok({ group: groupView(g) }, 201);
}

export async function updateGroup(ctx: { tenant: TenantRow; db: TenantDb; ownerId: string }, g: GroupRow, b: Json) {
  const data: Record<string, unknown> = {};
  if (has(b, "name")) {
    const n = str(b.name);
    if (!n) return fail(400, "name 不能为空");
    data.name = n;
  }
  if (has(b, "code")) {
    const c = str(b.code);
    if (!c || !/^[\w.\-:]{1,64}$/.test(c)) return fail(400, "code 无效 / invalid code");
    const other = await ctx.db.channelGroup.findFirst({ where: { code: c } });
    if (other && other.id !== g.id) return fail(409, "分组编号已存在 / group code exists");
    data.code = c;
  }
  if (has(b, "strategy")) {
    const s = str(b.strategy) ?? "";
    if (!STRATEGY_KEYS.includes(s as (typeof STRATEGY_KEYS)[number])) return fail(400, "strategy 无效");
    data.strategy = s;
  }
  if (has(b, "enabled")) {
    if (typeof b.enabled !== "boolean") return fail(400, "enabled 须为布尔");
    data.enabled = b.enabled;
  }
  const u = await ctx.db.channelGroup.update({ where: { id: g.id }, data });
  await audit(ctx.ownerId, "group.update", `${u.name} (${u.code})`, ctx.tenant.id);
  return ok({ group: groupView(u) });
}

export async function deleteGroup(ctx: { tenant: TenantRow; db: TenantDb; ownerId: string }, g: GroupRow) {
  // 渠道随分组级联删除（FK onDelete: Cascade）；绑定该分组的模板 groupId 置空
  await ctx.db.channelGroup.delete({ where: { id: g.id } });
  await audit(ctx.ownerId, "group.delete", `${g.name} (${g.code})`, ctx.tenant.id);
  return ok({ deleted: g.id });
}

// ---------- 渠道 ----------

type ChannelRow = NonNullable<Awaited<ReturnType<typeof prisma.channel.findUnique>>>;

function fieldKeysOf(provider: string): { keys: string[]; required: string[] } {
  const d = getDriver(provider);
  if (d && d.credentialSpec.length) {
    return {
      keys: d.credentialSpec.map((f) => f.key),
      required: d.credentialSpec.filter((f) => f.required).map((f) => f.key),
    };
  }
  const fields = PROVIDER_FIELDS[provider] ?? [];
  return { keys: fields.map((f) => f.key), required: fields.filter((f) => f.required).map((f) => f.key) };
}

/** 渠道视图：非机密字段原样返回；机密字段绝不返回明文，只给 secrets.{key}=是否已配置 */
export function channelView(c: ChannelRow & { group?: { code: string } | null }) {
  const secretKeys = new Set(secretKeysOf(c.provider));
  const cfg = resolveConfig(c.config);
  const config: Record<string, string> = {};
  const secrets: Record<string, boolean> = {};
  for (const k of secretKeys) secrets[k] = false;
  for (const [k, v] of Object.entries(cfg)) {
    if (secretKeys.has(k)) secrets[k] = !!v;
    else config[k] = v;
  }
  return {
    id: c.id,
    groupId: c.groupId,
    groupCode: c.group?.code,
    provider: c.provider,
    name: c.name,
    enabled: c.enabled,
    weight: c.weight,
    priority: c.priority,
    rateLimitPerMin: c.rateLimitPerMin,
    usageCount: c.usageCount,
    lastUsedAt: c.lastUsedAt?.toISOString() ?? null,
    config,
    secrets,
    createdAt: c.createdAt.toISOString(),
  };
}

/** 合并配置：传了的键覆盖（空串=清除），没传的保留原值（含机密字段） */
function mergeConfig(
  provider: string,
  prev: Record<string, string>,
  input: unknown,
  creating: boolean,
): { obj: Record<string, string> } | { error: string } {
  if (input !== undefined && (typeof input !== "object" || input === null || Array.isArray(input))) {
    return { error: "config 须为对象 / config must be an object" };
  }
  const { keys, required } = fieldKeysOf(provider);
  const obj: Record<string, string> = { ...prev };
  for (const [k, v] of Object.entries((input ?? {}) as Record<string, unknown>)) {
    if (!keys.includes(k)) return { error: `未知配置字段 / unknown config field: ${k}` };
    if (v === null || v === "") delete obj[k];
    else obj[k] = String(v);
  }
  if (creating || input !== undefined) {
    const missing = required.filter((k) => !obj[k]);
    if (missing.length) return { error: `缺少必填配置 / missing config: ${missing.join(",")}` };
  }
  return { obj };
}

export async function findChannel(db: TenantDb, id: string) {
  return db.channel.findFirst({ where: { id }, include: { group: true } });
}

export async function createChannel(ctx: { tenant: TenantRow; db: TenantDb; ownerId: string }, b: Json) {
  const groupRef = str(b.group) ?? str(b.groupId) ?? "";
  const g = groupRef ? await findGroup(ctx.db, groupRef) : null;
  if (!g) return fail(404, "分组不存在 / group not found");
  const provider = str(b.provider) ?? "";
  if (methodOfProvider(provider) !== g.method) {
    return fail(400, `provider 与分组方式 ${g.method} 不匹配 / provider does not match group method`);
  }
  const name = str(b.name);
  if (!name) return fail(400, "name 必填 / name required");
  const merged = mergeConfig(provider, {}, b.config ?? {}, true);
  if ("error" in merged) return fail(400, merged.error);
  const weight = typeof b.weight === "number" && b.weight >= 1 ? Math.floor(b.weight) : 1;
  const rl = has(b, "rateLimitPerMin") ? intOrNull(b.rateLimitPerMin, 1) : null;
  if (rl === "bad") return fail(400, "rateLimitPerMin 须为 ≥1 的整数或 null");
  const priority = has(b, "priority") ? intOrNull(b.priority, 0) : 0;
  if (priority === "bad" || priority === null) return fail(400, "priority 须为 ≥0 的整数");
  const c = await ctx.db.channel.create({
    data: {
      groupId: g.id,
      provider,
      name,
      weight,
      priority,
      rateLimitPerMin: rl,
      enabled: b.enabled === false ? false : true,
      config: serializeConfig(provider, merged.obj),
    },
  });
  await audit(ctx.ownerId, "channel.create", `${name} → ${g.code}`, ctx.tenant.id);
  return ok({ channel: channelView({ ...c, group: g }) }, 201);
}

export async function updateChannel(
  ctx: { tenant: TenantRow; db: TenantDb; ownerId: string },
  c: ChannelRow & { group: GroupRow },
  b: Json,
) {
  const data: Record<string, unknown> = {};
  if (has(b, "name")) {
    const n = str(b.name);
    if (!n) return fail(400, "name 不能为空");
    data.name = n;
  }
  if (has(b, "enabled")) {
    if (typeof b.enabled !== "boolean") return fail(400, "enabled 须为布尔");
    data.enabled = b.enabled;
  }
  if (has(b, "weight")) {
    if (typeof b.weight !== "number" || b.weight < 1) return fail(400, "weight 须为 ≥1 的数字");
    data.weight = Math.floor(b.weight);
  }
  if (has(b, "rateLimitPerMin")) {
    const rl = intOrNull(b.rateLimitPerMin, 1);
    if (rl === "bad") return fail(400, "rateLimitPerMin 须为 ≥1 的整数或 null");
    data.rateLimitPerMin = rl;
  }
  if (has(b, "config")) {
    const merged = mergeConfig(c.provider, resolveConfig(c.config), b.config, false);
    if ("error" in merged) return fail(400, merged.error);
    data.config = serializeConfig(c.provider, merged.obj);
  }
  const u = await ctx.db.channel.update({ where: { id: c.id }, data });
  await audit(ctx.ownerId, "channel.update", u.name, ctx.tenant.id);
  return ok({ channel: channelView({ ...u, group: c.group }) });
}

export async function deleteChannel(ctx: { tenant: TenantRow; db: TenantDb; ownerId: string }, c: ChannelRow) {
  await ctx.db.channel.delete({ where: { id: c.id } });
  await audit(ctx.ownerId, "channel.delete", c.name, ctx.tenant.id);
  return ok({ deleted: c.id });
}

// ---------- 模板 ----------

type TemplateRow = NonNullable<Awaited<ReturnType<typeof prisma.template.findUnique>>>;

export function templateView(t: TemplateRow, groupCode?: string | null) {
  return {
    id: t.id,
    code: t.code,
    name: t.name,
    method: t.method,
    groupId: t.groupId,
    groupCode: groupCode ?? undefined,
    subject: t.subject,
    content: t.content,
    signName: t.signName,
    providerTemplateId: t.providerTemplateId,
    variables: parseJsonList(t.variables),
    enabled: t.enabled,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
  };
}

export async function findTemplate(db: TenantDb, idOrCode: string) {
  const key = decodeURIComponent(idOrCode || "");
  return (
    (await db.template.findFirst({ where: { id: key } })) ??
    (await db.template.findFirst({ where: { code: key } }))
  );
}

async function templateData(
  ctx: { tenant: TenantRow; db: TenantDb },
  b: Json,
  prev: TemplateRow | null,
): Promise<{ data: Record<string, unknown> } | { error: string; status?: number }> {
  const data: Record<string, unknown> = {};
  const creating = !prev;
  if (creating || has(b, "code")) {
    const code = str(b.code);
    if (!code || !/^[\w.\-:]{1,64}$/.test(code)) return { error: "code 必填，仅字母数字 _ - . :，≤64 / invalid code" };
    const other = await ctx.db.template.findFirst({ where: { code } });
    if (other && other.id !== prev?.id) return { error: "模板编号已存在 / template code exists", status: 409 };
    data.code = code;
  }
  if (creating || has(b, "name")) {
    const n = str(b.name);
    if (!n) return { error: "name 必填 / name required" };
    data.name = n;
  }
  const method = creating || has(b, "method") ? (str(b.method) ?? "") : prev!.method;
  if (creating || has(b, "method")) {
    if (!METHOD_KEYS.includes(method as MethodKey)) return { error: "method 无效 / invalid method" };
    if (!methodAllowed(ctx.tenant, method)) return { error: `租户未开通 ${method}`, status: 403 };
    data.method = method;
  }
  if (has(b, "group") || has(b, "groupId")) {
    const ref = str(b.group) ?? str(b.groupId) ?? "";
    if (!ref) data.groupId = null;
    else {
      const g = await findGroup(ctx.db, ref);
      if (!g) return { error: "分组不存在 / group not found", status: 404 };
      if (g.method !== method) return { error: "分组方式与模板方式不一致 / group method mismatch" };
      data.groupId = g.id;
    }
  }
  for (const k of ["subject", "signName", "providerTemplateId"] as const) {
    if (has(b, k)) data[k] = b[k] === null ? null : String(b[k]);
  }
  if (creating || has(b, "content")) {
    const content = typeof b.content === "string" ? b.content : "";
    data.content = content;
    data.variables = JSON.stringify(extractTemplateVars(content));
  }
  if (has(b, "enabled")) {
    if (typeof b.enabled !== "boolean") return { error: "enabled 须为布尔" };
    data.enabled = b.enabled;
  }
  return { data };
}

export async function createTemplate(ctx: { tenant: TenantRow; db: TenantDb; ownerId: string }, b: Json) {
  const r = await templateData(ctx, b, null);
  if ("error" in r) return fail(r.status ?? 400, r.error);
  const t = await ctx.db.template.create({ data: r.data as never });
  await audit(ctx.ownerId, "template.create", `${t.name} (${t.code})`, ctx.tenant.id);
  return ok({ template: templateView(t) }, 201);
}

export async function updateTemplate(ctx: { tenant: TenantRow; db: TenantDb; ownerId: string }, t: TemplateRow, b: Json) {
  const r = await templateData(ctx, b, t);
  if ("error" in r) return fail(r.status ?? 400, r.error);
  const u = await ctx.db.template.update({ where: { id: t.id }, data: r.data });
  await audit(ctx.ownerId, "template.update", `${u.name} (${u.code})`, ctx.tenant.id);
  return ok({ template: templateView(u) });
}

export async function deleteTemplate(ctx: { tenant: TenantRow; db: TenantDb; ownerId: string }, t: TemplateRow) {
  await ctx.db.template.delete({ where: { id: t.id } });
  await audit(ctx.ownerId, "template.delete", `${t.name} (${t.code})`, ctx.tenant.id);
  return ok({ deleted: t.id });
}

// ---------- 日志 & 用量 ----------

function parseDate(v: string | null): Date | null | "bad" {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "bad" : d;
}

export async function listLogs(ctx: { db: TenantDb }, url: URL) {
  const sp = url.searchParams;
  const from = parseDate(sp.get("from"));
  const to = parseDate(sp.get("to"));
  if (from === "bad" || to === "bad") return fail(400, "from/to 须为 ISO 时间 / invalid date");
  const limit = Math.min(500, Math.max(1, Number(sp.get("limit") || "100") || 100));
  const cursor = sp.get("cursor") || undefined;
  const where: Record<string, unknown> = {};
  if (from || to) where.createdAt = { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) };
  for (const [param, field] of [
    ["method", "method"],
    ["status", "status"],
    ["source", "source"],
    ["group", "groupCode"],
    ["template", "templateCode"],
    ["apiKeyId", "apiKeyId"],
  ] as const) {
    const v = sp.get(param);
    if (v) where[field] = v;
  }
  const rows = await ctx.db.callLog.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });
  const page = rows.slice(0, limit);
  return ok({
    count: page.length,
    nextCursor: rows.length > limit ? page[page.length - 1]?.id : null,
    logs: page.map((l) => ({
      id: l.id,
      createdAt: l.createdAt.toISOString(),
      method: l.method,
      status: l.status,
      source: l.source,
      groupCode: l.groupCode,
      templateCode: l.templateCode,
      channelId: l.channelId,
      apiKeyId: l.apiKeyId,
      latencyMs: l.latencyMs,
      errorMsg: l.errorMsg,
      requestIp: l.requestIp,
    })),
  });
}

const MAX_USAGE_DAYS = 93;

/** 租户的配额/限制与本期用量（拉取友好；供外部平台展示与预警）。refresh=true 时先从服务商拉一次上游额度 */
export async function quotaStatus(ctx: { tenant: TenantRow; db: TenantDb }, opts: { refresh?: boolean } = {}) {
  const now = new Date();
  const periodStart = monthStartUtc(now);
  const periodEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));

  if (opts.refresh) {
    // 现拉上游额度：只拉本租户、启用、且服务商支持额度查询的渠道（逐个，带超时）
    const supported = (await ctx.db.channel.findMany({ where: { enabled: true }, select: { id: true, provider: true } }))
      .filter((c) => quotaSupported(c.provider))
      .slice(0, 50);
    for (const c of supported) await syncChannelQuota(c.id, ctx.tenant.id).catch(() => {});
  }

  const minuteBucket = Math.floor(now.getTime() / 60_000);
  const [used, byMethodStatus, rateRow, channels, snaps] = await Promise.all([
    monthlySendsUsed(ctx.tenant.id, now),
    ctx.db.message.groupBy({
      by: ["method", "status"],
      where: { source: "API", createdAt: { gte: periodStart } },
      _count: { _all: true },
    }),
    ctx.db.dispatchCounter.findFirst({ where: { kind: "trl", subject: ctx.tenant.id, bucket: minuteBucket } }),
    ctx.db.channel.findMany({ include: { group: true }, orderBy: { createdAt: "asc" } }),
    ctx.db.channelQuota.findMany(),
  ]);
  const limits = tenantLimitsOf(ctx.tenant);
  const quota = ctx.tenant.monthlySendQuota;
  // 按方式：success = 已发出 / 已送达；failed = 最终失败 / 退信；other = 排队中 / 发送中
  const methods: Record<string, { success: number; failed: number; other: number }> = {};
  for (const r of byMethodStatus) {
    const m = (methods[r.method ?? "UNKNOWN"] ??= { success: 0, failed: 0, other: 0 });
    if (r.status === "sent" || r.status === "delivered") m.success += r._count._all;
    else if (r.status === "failed" || r.status === "bounced") m.failed += r._count._all;
    else m.other += r._count._all;
  }
  const snapOf = new Map(snaps.map((q) => [q.channelId, q]));
  const upstream = channels.map((c) => ({
    channelId: c.id,
    name: c.name,
    provider: c.provider,
    groupCode: c.group?.code,
    enabled: c.enabled,
    ...quotaView(snapOf.get(c.id) ?? null, c.provider),
  }));
  const alerting = upstream.filter((u) => u.status === "low" || u.status === "exhausted" || u.status === "paused");
  return {
    tenantId: ctx.tenant.id,
    status: ctx.tenant.status,
    suspended: ctx.tenant.status !== "ACTIVE",
    period: { start: periodStart.toISOString(), end: periodEnd.toISOString() },
    limits: {
      monthlySendQuota: quota,
      rateLimitPerMin: ctx.tenant.rateLimitPerMin,
      methods: limits.methods, // null = 不限
      features: limits.features, // null = 不限
    },
    sends: {
      // 计数口径：本月 API 来源、已受理且未最终失败的消息（受理即计数、最终失败退还；见 API.md 17.6）
      used,
      remaining: quota == null ? null : Math.max(0, quota - used),
      exhausted: quota != null && used >= quota,
      usedPct: quota ? Math.min(100, Math.round((used / quota) * 1000) / 10) : null,
      byMethod: methods,
    },
    rate: { lastMinute: rateRow?.count ?? 0, limit: ctx.tenant.rateLimitPerMin },
    channels: {
      total: channels.length,
      enabled: channels.filter((c) => c.enabled).length,
      // 上游服务商额度快照（来自定时同步 / ?refresh=1 现拉；不含任何凭证）
      upstreamQuota: upstream,
      upstreamAlerts: alerting.length,
    },
  };
}

export async function quotaResponse(ctx: { tenant: TenantRow; db: TenantDb }, url?: URL) {
  const refresh = url?.searchParams.get("refresh") === "1";
  return ok({ quota: await quotaStatus(ctx, { refresh }) });
}

/**
 * 用量汇总（供计费）：区间默认本月（UTC）至今，最长 93 天。
 *  - messages：按方式 × 状态计数（每条 CallLog = 一次渠道尝试；SUCCESS 即一条成功投递）
 *  - daily：按 UTC 日期 × 方式 × 状态
 *  - fax/voice：传真任务、通话（含总时长）
 *  - quota：月配额与本月已用（仅 API 来源成功条数）
 */
export async function usageSummary(ctx: { tenant: TenantRow; db: TenantDb }, url: URL) {
  const sp = url.searchParams;
  const fromQ = parseDate(sp.get("from"));
  const toQ = parseDate(sp.get("to"));
  if (fromQ === "bad" || toQ === "bad") return fail(400, "from/to 须为 ISO 时间 / invalid date");
  const to = toQ ?? new Date();
  const from = fromQ ?? monthStartUtc(to);
  if (to.getTime() - from.getTime() > MAX_USAGE_DAYS * 86_400_000) {
    return fail(400, `区间最长 ${MAX_USAGE_DAYS} 天 / range too long`);
  }
  const range = { gte: from, lt: to };
  const sourceFilter = sp.get("source") ? { source: sp.get("source")! } : {};

  const [byMethodStatus, rows, fax, voice, voiceDur, current] = await Promise.all([
    ctx.db.callLog.groupBy({
      by: ["method", "status"],
      where: { createdAt: range, ...sourceFilter },
      _count: { _all: true },
    }),
    ctx.db.callLog.findMany({
      where: { createdAt: range, ...sourceFilter },
      select: { createdAt: true, method: true, status: true },
    }),
    ctx.db.faxJob.groupBy({ by: ["direction", "status"], where: { createdAt: range }, _count: { _all: true } }),
    ctx.db.voiceCall.groupBy({ by: ["direction", "status"], where: { createdAt: range }, _count: { _all: true } }),
    ctx.db.voiceCall.aggregate({ where: { createdAt: range }, _sum: { durationSec: true } }),
    quotaStatus(ctx),
  ]);

  const daily = new Map<string, number>();
  for (const r of rows) {
    const k = `${r.createdAt.toISOString().slice(0, 10)}|${r.method}|${r.status}`;
    daily.set(k, (daily.get(k) ?? 0) + 1);
  }
  const total = byMethodStatus.reduce((a, r) => a + r._count._all, 0);
  const success = byMethodStatus.filter((r) => r.status === "SUCCESS").reduce((a, r) => a + r._count._all, 0);

  return ok({
    tenantId: ctx.tenant.id,
    from: from.toISOString(),
    to: to.toISOString(),
    messages: {
      total,
      success,
      byMethodStatus: byMethodStatus.map((r) => ({ method: r.method, status: r.status, count: r._count._all })),
      daily: [...daily.entries()]
        .map(([k, count]) => {
          const [date, method, status] = k.split("|");
          return { date, method, status, count };
        })
        .sort((a, b) => a.date.localeCompare(b.date) || a.method.localeCompare(b.method)),
    },
    fax: fax.map((r) => ({ direction: r.direction, status: r.status, count: r._count._all })),
    voice: {
      calls: voice.map((r) => ({ direction: r.direction, status: r.status, count: r._count._all })),
      totalDurationSec: voiceDur._sum.durationSec ?? 0,
    },
    // 兼容字段：本月配额概况
    quota: {
      monthlySendQuota: ctx.tenant.monthlySendQuota,
      usedThisMonth: current.sends.used,
      remaining: current.sends.remaining,
    },
    // 完整的当期配额/限制/上游配额状态（同 GET /tenants/:id/quota）
    current,
  });
}
