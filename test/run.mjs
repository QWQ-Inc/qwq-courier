// 测试入口：node test/run.mjs
// 不引入额外测试框架：用 node:test + jiti（已在依赖树中）直接加载 TS 源码，
// 别名 @/ → src/，"server-only" → 空模块；每次运行使用全新的临时 SQLite 库。
import { createJiti } from "jiti";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const tmp = mkdtempSync(path.join(os.tmpdir(), "qwq-courier-test-"));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || `file:${path.join(tmp, "test.db")}`;
process.env.AUTH_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.TEST_TMP_DIR = tmp;
process.env.TEST_ROOT = root;

// 建表（与生产 `prisma db push` 同一路径）
execFileSync(path.join(root, "node_modules/.bin/prisma"), ["db", "push"], {
  cwd: root,
  env: process.env,
  stdio: "ignore",
});

const jiti = createJiti(import.meta.url, {
  alias: {
    "@": path.join(root, "src"),
    "server-only": path.join(here, "server-only-stub.cjs"),
  },
});

const only = process.argv[2];
for (const f of readdirSync(here).filter((f) => f.endsWith(".test.ts")).sort()) {
  if (only && !f.includes(only)) continue;
  await jiti.import(path.join(here, f));
}
