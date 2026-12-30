import "server-only";
import { prisma } from "@/lib/db";
import { DEFAULT_TENANT_ID } from "@/lib/tenancy/shared";
import { ensureDefaultTenant } from "@/lib/tenancy/tenants";

// tenant: global —— 数据迁移是实例级操作（仅实例管理员），按设计跨全部租户导出/导入；
// 每行自带 tenantId，导入后仍归属原租户。

// 全站数据导入导出（迁移/备份）。
// ⚠️ 导出内容含渠道凭证、API 密钥哈希、用户密码哈希等敏感数据，务必安全保管。

export const EXPORT_VERSION = 1;

// 实例本地安全材料：绝不随导出外带，也绝不被数据导入删除/覆盖（与 DB 同生共死）。
//  - auth.secret：会话签名 + 受限密钥 AES 加密的根密钥；外带=可伪造会话/解密，被删=重启后重新生成致旧密文全不可解。
//  - auth.recovery：恢复码（只存哈希，绑 userId）；外带会把 OWNER 接管能力复制进每份备份。
//  - setup.code：首次设置安装码（仅建管理员前有意义）。
export const PROTECTED_SETTING_KEYS = ["auth.secret", "auth.recovery", "setup.code"];

export type ExportBundle = {
  app: "qwq-courier";
  version: number;
  exportedAt: string;
  includeLogs: boolean;
  data: Record<string, unknown[]>;
};

const DATE_FIELDS = ["createdAt", "updatedAt", "lastUsedAt"];

function reviveDates<T extends Record<string, unknown>>(row: T): T {
  const out: Record<string, unknown> = { ...row };
  for (const f of DATE_FIELDS) {
    if (typeof out[f] === "string") out[f] = new Date(out[f] as string);
  }
  return out as T;
}

/** 导出全站数据。includeLogs=false 时不含调用/操作日志（量大） */
export async function exportAllData(includeLogs: boolean): Promise<ExportBundle> {
  const [tenants, users, folders, groups, channels, templates, apiKeys, faxJobs, settings] = await Promise.all([
    prisma.tenant.findMany(),
    prisma.user.findMany(),
    prisma.folder.findMany(),
    prisma.channelGroup.findMany(),
    prisma.channel.findMany(),
    prisma.template.findMany(),
    prisma.apiKey.findMany(),
    prisma.faxJob.findMany(),
    prisma.setting.findMany(),
  ]);

  // 实例本地安全材料绝不外带（见 PROTECTED_SETTING_KEYS）：主密钥泄露即可伪造会话/解出受限密钥明文；
  // 恢复码外带会把 OWNER 接管能力复制进每份备份（恢复码仅 128 位熵、哈希不可爆破，但不应随备份流转）。
  const excluded = new Set(PROTECTED_SETTING_KEYS);
  const safeSettings = settings.filter((s) => !excluded.has(s.key));

  const data: Record<string, unknown[]> = {
    tenants,
    users,
    folders,
    channelGroups: groups,
    channels,
    templates,
    apiKeys,
    faxJobs,
    settings: safeSettings,
  };

  if (includeLogs) {
    const [callLogs, auditLogs] = await Promise.all([
      prisma.callLog.findMany(),
      prisma.auditLog.findMany(),
    ]);
    data.callLogs = callLogs;
    data.auditLogs = auditLogs;
  }

  return {
    app: "qwq-courier",
    version: EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    includeLogs,
    data,
  };
}

export type ImportResult = {
  ok: boolean;
  error?: string;
  imported?: Record<string, number>;
  skipped?: Record<string, number>;
};

function rows(bundle: ExportBundle, key: string): Record<string, unknown>[] {
  const v = bundle.data?.[key];
  return Array.isArray(v) ? (v as Record<string, unknown>[]) : [];
}

/** 逐条 upsert，返回成功与跳过计数 */
async function upsertRows(
  key: string,
  list: Record<string, unknown>[],
  idField: string,
  doUpsert: (row: Record<string, unknown>) => Promise<void>,
  imported: Record<string, number>,
  skipped: Record<string, number>,
) {
  imported[key] = 0;
  skipped[key] = 0;
  for (const raw of list) {
    if (!raw || raw[idField] == null) {
      skipped[key]++;
      continue;
    }
    try {
      await doUpsert(reviveDates(raw));
    } catch {
      skipped[key]++;
    }
  }
}

/** 导入全站数据。replace=true 时先清空现有数据（危险）。按外键依赖顺序、用户自引用分两趟。 */
export async function importAllData(
  bundle: ExportBundle,
  opts: { replace?: boolean } = {},
): Promise<ImportResult> {
  if (!bundle || bundle.app !== "qwq-courier" || !bundle.data) {
    return { ok: false, error: "文件格式不对，不是 qwq-courier 导出文件 / not a qwq-courier export" };
  }

  const imported: Record<string, number> = {};
  const skipped: Record<string, number> = {};

  if (opts.replace) {
    // 反依赖顺序清空
    await prisma.auditLog.deleteMany({});
    await prisma.callLog.deleteMany({});
    await prisma.faxJob.deleteMany({});
    await prisma.apiKey.deleteMany({});
    await prisma.template.deleteMany({});
    await prisma.channel.deleteMany({});
    await prisma.channelGroup.deleteMany({});
    await prisma.folder.deleteMany({});
    await prisma.user.deleteMany({});
    await prisma.tenant.deleteMany({ where: { id: { not: DEFAULT_TENANT_ID } } });
    // 清空设置，但保留实例本地安全材料：主密钥若被删，重启后 bootstrap 会重新生成新密钥，
    // 导致所有受限密钥密文永久不可解、会话全失效（导出里本就不含这些键，删了也无从恢复）。
    await prisma.setting.deleteMany({ where: { key: { notIn: PROTECTED_SETTING_KEYS } } });
  }

  // 1) Settings（即便旧版导出文件里混入了安全材料键，也跳过，绝不覆盖本实例的根密钥/恢复码）
  await upsertRows(
    "settings",
    rows(bundle, "settings").filter((r) => !PROTECTED_SETTING_KEYS.includes(String(r.key))),
    "key",
    (r) =>
      prisma.setting
        .upsert({ where: { key: String(r.key) }, create: r as never, update: r as never })
        .then(() => undefined),
    imported,
    skipped,
  );

  // 1.5) Tenants（旧版导出文件没有此项：数据的 tenantId 缺省即默认租户）
  await ensureDefaultTenant();
  await upsertRows(
    "tenants",
    rows(bundle, "tenants"),
    "id",
    (r) =>
      prisma.tenant
        .upsert({ where: { id: String(r.id) }, create: r as never, update: r as never })
        .then(() => undefined),
    imported,
    skipped,
  );

  // 2) Folders
  await upsertRows(
    "folders",
    rows(bundle, "folders"),
    "id",
    (r) =>
      prisma.folder
        .upsert({ where: { id: String(r.id) }, create: r as never, update: r as never })
        .then(() => undefined),
    imported,
    skipped,
  );

  // 3) Users —— 第一趟不带 parentId（自引用，防 FK）
  const userList = rows(bundle, "users");
  await upsertRows(
    "users",
    userList,
    "id",
    (r) => {
      const base = { ...r, parentId: null };
      return prisma.user
        .upsert({ where: { id: String(r.id) }, create: base as never, update: base as never })
        .then(() => undefined);
    },
    imported,
    skipped,
  );
  // 第二趟补 parentId
  for (const r of userList) {
    if (r?.id && r.parentId) {
      await prisma.user
        .update({ where: { id: String(r.id) }, data: { parentId: String(r.parentId) } })
        .catch(() => {});
    }
  }

  // 4) ChannelGroups
  await upsertRows(
    "channelGroups",
    rows(bundle, "channelGroups"),
    "id",
    (r) =>
      prisma.channelGroup
        .upsert({ where: { id: String(r.id) }, create: r as never, update: r as never })
        .then(() => undefined),
    imported,
    skipped,
  );

  // 5) Channels
  await upsertRows(
    "channels",
    rows(bundle, "channels"),
    "id",
    (r) =>
      prisma.channel
        .upsert({ where: { id: String(r.id) }, create: r as never, update: r as never })
        .then(() => undefined),
    imported,
    skipped,
  );

  // 5.5) FaxJobs（引用 channelId，须在 Channels 之后）
  await upsertRows(
    "faxJobs",
    rows(bundle, "faxJobs"),
    "id",
    (r) =>
      prisma.faxJob
        .upsert({ where: { id: String(r.id) }, create: r as never, update: r as never })
        .then(() => undefined),
    imported,
    skipped,
  );

  // 6) Templates
  await upsertRows(
    "templates",
    rows(bundle, "templates"),
    "id",
    (r) =>
      prisma.template
        .upsert({ where: { id: String(r.id) }, create: r as never, update: r as never })
        .then(() => undefined),
    imported,
    skipped,
  );

  // 7) ApiKeys
  await upsertRows(
    "apiKeys",
    rows(bundle, "apiKeys"),
    "id",
    (r) =>
      prisma.apiKey
        .upsert({ where: { id: String(r.id) }, create: r as never, update: r as never })
        .then(() => undefined),
    imported,
    skipped,
  );

  // 8) 日志（可选，存在才导）
  if (rows(bundle, "callLogs").length) {
    await upsertRows(
      "callLogs",
      rows(bundle, "callLogs"),
      "id",
      (r) =>
        prisma.callLog
          .upsert({ where: { id: String(r.id) }, create: r as never, update: r as never })
          .then(() => undefined),
      imported,
      skipped,
    );
  }
  if (rows(bundle, "auditLogs").length) {
    await upsertRows(
      "auditLogs",
      rows(bundle, "auditLogs"),
      "id",
      (r) =>
        prisma.auditLog
          .upsert({ where: { id: String(r.id) }, create: r as never, update: r as never })
          .then(() => undefined),
      imported,
      skipped,
    );
  }

  return { ok: true, imported, skipped };
}
