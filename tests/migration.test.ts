// 旧库升级：在「无租户」结构的库上执行 prisma db push，数据应原样归入默认租户
import { test } from "vitest";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
// @ts-expect-error -- better-sqlite3 未带类型声明（仅测试直接使用）
import Database from "better-sqlite3";

const LEGACY_DDL = `
CREATE TABLE "ChannelGroup" (
  "id" TEXT NOT NULL PRIMARY KEY, "method" TEXT NOT NULL, "code" TEXT NOT NULL, "name" TEXT NOT NULL,
  "strategy" TEXT NOT NULL DEFAULT 'ROUND_ROBIN', "enabled" BOOLEAN NOT NULL DEFAULT true,
  "rrCursor" INTEGER NOT NULL DEFAULT 0, "folderId" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" DATETIME NOT NULL
);
CREATE UNIQUE INDEX "ChannelGroup_code_key" ON "ChannelGroup"("code");
CREATE TABLE "Template" (
  "id" TEXT NOT NULL PRIMARY KEY, "code" TEXT NOT NULL, "name" TEXT NOT NULL, "method" TEXT NOT NULL,
  "groupId" TEXT, "subject" TEXT, "content" TEXT NOT NULL DEFAULT '', "signName" TEXT,
  "providerTemplateId" TEXT, "variables" TEXT NOT NULL DEFAULT '[]', "folderId" TEXT,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "Template_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "ChannelGroup" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "Template_code_key" ON "Template"("code");
`;

// 仅 SQLite：PostgreSQL 的升级路径由 prisma/upgrade-tenancy.mjs 负责（见 README「多租户」）
const isSqlite = !/^postgres/i.test(process.env.DATABASE_URL ?? "");

test.skipIf(!isSqlite)("旧库 db push 后：数据归入默认租户、编号改为租户内唯一", () => {
  const root = process.cwd();
  const tmp = mkdtempSync(path.join(os.tmpdir(), "qwq-courier-legacy-"));
  const file = path.join(tmp, "legacy.db");
  const db = new Database(file);
  db.exec(LEGACY_DDL);
  const now = Date.now();
  db.prepare(`INSERT INTO ChannelGroup (id,method,code,name,updatedAt) VALUES ('g1','WEBHOOK','hook-1','Hook',?)`).run(now);
  db.prepare(`INSERT INTO Template (id,code,name,method,groupId,updatedAt) VALUES ('t1','welcome','W','WEBHOOK','g1',?)`).run(now);
  db.close();

  execFileSync(path.join(root, "node_modules/.bin/prisma"), ["db", "push"], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: `file:${file}` },
    stdio: "pipe",
  });

  const after = new Database(file);
  assert.deepEqual(after.prepare(`SELECT id, tenantId, code FROM ChannelGroup`).all(), [
    { id: "g1", tenantId: "default", code: "hook-1" },
  ]);
  assert.deepEqual(after.prepare(`SELECT id, tenantId, groupId FROM Template`).all(), [
    { id: "t1", tenantId: "default", groupId: "g1" },
  ]);
  // 同编号在另一租户可插入（唯一约束已变为 tenantId+code），同租户仍冲突
  after.prepare(`INSERT INTO ChannelGroup (id,tenantId,method,code,name,updatedAt) VALUES ('g2','other','WEBHOOK','hook-1','X',?)`).run(now);
  assert.throws(() =>
    after.prepare(`INSERT INTO ChannelGroup (id,tenantId,method,code,name,updatedAt) VALUES ('g3','default','WEBHOOK','hook-1','Y',?)`).run(now),
  );
  // 分发可靠性的新表一并建出，且带 tenantId（默认 default）
  const cols = (after.prepare(`PRAGMA table_info("Message")`).all() as { name: string; dflt_value: string | null }[]);
  assert.equal(cols.find((c) => c.name === "tenantId")?.dflt_value, "'default'");
  after.close();
  rmSync(tmp, { recursive: true, force: true });
}, 60_000);
