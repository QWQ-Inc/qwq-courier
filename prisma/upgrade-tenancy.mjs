// 多租户升级预处理（在 `prisma db push` 之前运行，幂等）。
//
// 背景：v1 起分组/模板编号从「全局唯一」改为「租户内唯一」(@@unique([tenantId, code]))。
// 在已有数据的 PostgreSQL 上，`prisma db push` 会把「新增唯一约束」当作潜在数据丢失而拒绝执行
// （要求 --accept-data-loss），导致启动时建表失败。这里先用等价 SQL 把这一步做掉：
//   加 tenantId 列（默认 'default'，旧数据全部归入默认租户）→ 换唯一索引。
// 做完后 db push 只剩非破坏性变更，可正常执行。SQLite 上 db push 本身即可完成，无需处理。
//
// 用法：node prisma/upgrade-tenancy.mjs   （package.json 的 start 脚本已自动调用）
import "dotenv/config";

const url = process.env.DATABASE_URL ?? "file:./dev.db";

const TABLES = ["ChannelGroup", "Template"];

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
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    await client.end();
  }
}

if (/^postgres(ql)?:\/\//i.test(url)) {
  upgradePostgres().catch((e) => {
    console.error("[upgrade-tenancy] 失败 / failed:", e.message);
    process.exit(1);
  });
}
