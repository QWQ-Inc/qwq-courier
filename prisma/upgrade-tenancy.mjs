// 多租户升级预处理（在 `prisma db push` 之前运行，幂等）。
//
// 背景：v1 起分组/模板编号从「全局唯一」改为「租户内唯一」(@@unique([tenantId, code]))。
// 在已有数据的 PostgreSQL 上，`prisma db push` 会把「新增唯一约束」当作潜在数据丢失而拒绝执行
// （要求 --accept-data-loss），导致启动时建表失败。这里先用等价 SQL 把这一步做掉：
//   加 tenantId 列（默认 'default'，旧数据全部归入默认租户）→ 换唯一索引。
// 做完后 db push 只剩非破坏性变更，可正常执行。SQLite 上 db push 本身即可完成，无需处理。
//
// 分发可靠性的新表（Message / MessageAttempt / IdempotencyKey / DispatchCounter / WebhookDelivery / ChannelQuota）
// 与 Channel.priority 对全新或旧库都是「新增」，db push 直接建出（tenantId 默认 'default'）。
// 唯一的例外：跑过早期「分发可靠性」预览分支的库里，这些表的 tenantId 还是可空列、可能有 NULL；
// 这里先按关联关系回填（Message/幂等键/回调 → 所属密钥的租户，额度快照/计数器 → 渠道的租户，其余 → default），
// 再设默认值 + NOT NULL，db push 就不会因「可空改必填」而失败。SQLite 同样处理（直接 UPDATE 回填）。
//
// 用法：node prisma/upgrade-tenancy.mjs   （package.json 的 start 脚本已自动调用）
import "dotenv/config";

const url = process.env.DATABASE_URL ?? "file:./dev.db";

const TABLES = ["ChannelGroup", "Template"];

// 分发可靠性表 → 回填 tenantId 的 SQL（按关联关系找租户，找不到就归默认租户）。
// 若关联表本身还没有 tenantId 列（= 尚未升级多租户的库，全部数据都属于默认租户），直接回填 'default'。
const RELIABILITY_REF = {
  Message: "ApiKey",
  MessageAttempt: "Message",
  IdempotencyKey: "ApiKey",
  WebhookDelivery: "Message",
  ChannelQuota: "Channel",
  DispatchCounter: "Channel",
};
const plainBackfill = (table) => `UPDATE "${table}" SET "tenantId" = 'default' WHERE "tenantId" IS NULL`;
const RELIABILITY_BACKFILL = {
  Message: `UPDATE "Message" SET "tenantId" = COALESCE((SELECT k."tenantId" FROM "ApiKey" k WHERE k."id" = "Message"."apiKeyId"), 'default') WHERE "tenantId" IS NULL`,
  MessageAttempt: `UPDATE "MessageAttempt" SET "tenantId" = COALESCE((SELECT m."tenantId" FROM "Message" m WHERE m."id" = "MessageAttempt"."messageId"), 'default') WHERE "tenantId" IS NULL`,
  IdempotencyKey: `UPDATE "IdempotencyKey" SET "tenantId" = COALESCE((SELECT k."tenantId" FROM "ApiKey" k WHERE k."id" = "IdempotencyKey"."apiKeyId"), 'default') WHERE "tenantId" IS NULL`,
  WebhookDelivery: `UPDATE "WebhookDelivery" SET "tenantId" = COALESCE((SELECT m."tenantId" FROM "Message" m WHERE m."id" = "WebhookDelivery"."messageId"), 'default') WHERE "tenantId" IS NULL`,
  ChannelQuota: `UPDATE "ChannelQuota" SET "tenantId" = COALESCE((SELECT c."tenantId" FROM "Channel" c WHERE c."id" = "ChannelQuota"."channelId"), 'default') WHERE "tenantId" IS NULL`,
  DispatchCounter: `UPDATE "DispatchCounter" SET "tenantId" = COALESCE((SELECT c."tenantId" FROM "Channel" c WHERE c."id" = "DispatchCounter"."subject"), 'default') WHERE "tenantId" IS NULL`,
};

async function upgradePostgres() {
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    for (const table of TABLES) {
      const exists = await client.query(
        `SELECT 1 FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = $1`,
        [table],
      );
      if (exists.rowCount === 0) continue; // 全新库：交给 db push 建表
      const col = await client.query(
        `SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = 'tenantId'`,
        [table],
      );
      if (col.rowCount > 0) continue; // 已升级
      console.log(`[upgrade-tenancy] ${table}: 添加 tenantId 并改为租户内唯一编号`);
      await client.query("BEGIN");
      await client.query(`ALTER TABLE "${table}" ADD COLUMN "tenantId" TEXT NOT NULL DEFAULT 'default'`);
      await client.query(`DROP INDEX IF EXISTS "${table}_code_key"`);
      await client.query(`CREATE UNIQUE INDEX "${table}_tenantId_code_key" ON "${table}"("tenantId", "code")`);
      await client.query("COMMIT");
    }
    // 分发可靠性表：可空 tenantId → 回填后改为 NOT NULL DEFAULT 'default'
    for (const [table, sql] of Object.entries(RELIABILITY_BACKFILL)) {
      const col = await client.query(
        `SELECT is_nullable FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = 'tenantId'`,
        [table],
      );
      if (col.rowCount === 0 || col.rows[0].is_nullable !== "YES") continue; // 表不存在（交给 db push）或已升级
      console.log(`[upgrade-tenancy] ${table}: 回填 tenantId 并设为必填`);
      const ref = await client.query(
        `SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = 'tenantId'`,
        [RELIABILITY_REF[table]],
      );
      await client.query("BEGIN");
      await client.query(ref.rowCount > 0 ? sql : plainBackfill(table));
      await client.query(`ALTER TABLE "${table}" ALTER COLUMN "tenantId" SET DEFAULT 'default'`);
      await client.query(`ALTER TABLE "${table}" ALTER COLUMN "tenantId" SET NOT NULL`);
      await client.query("COMMIT");
    }
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    await client.end();
  }
}

/** SQLite：只需回填 NULL（db push 会重建表把列改成必填，有 NULL 时会失败） */
async function upgradeSqlite() {
  const file = url.replace(/^file:/, "");
  const fs = await import("node:fs");
  if (!fs.existsSync(file)) return;
  const { default: Database } = await import("better-sqlite3");
  const db = new Database(file);
  try {
    for (const [table, sql] of Object.entries(RELIABILITY_BACKFILL)) {
      const cols = db.prepare(`PRAGMA table_info("${table}")`).all();
      const c = cols.find((x) => x.name === "tenantId");
      if (!c || c.notnull) continue;
      const refHas = db.prepare(`PRAGMA table_info("${RELIABILITY_REF[table]}")`).all().some((x) => x.name === "tenantId");
      const r = db.prepare(refHas ? sql : plainBackfill(table)).run();
      if (r.changes) console.log(`[upgrade-tenancy] ${table}: 回填 ${r.changes} 行 tenantId`);
    }
  } finally {
    db.close();
  }
}

if (/^postgres(ql)?:\/\//i.test(url)) {
  upgradePostgres().catch((e) => {
    console.error("[upgrade-tenancy] 失败 / failed:", e.message);
    process.exit(1);
  });
} else if (/^file:/i.test(url)) {
  upgradeSqlite().catch((e) => {
    console.error("[upgrade-tenancy] 失败 / failed:", e.message);
    process.exit(1);
  });
}
