import { defineConfig } from "vitest/config";
import path from "node:path";
import os from "node:os";

// 单测（npm test）：默认用临时 SQLite 库（globalSetup 里 prisma db push 建表），server-only 换成空模块。
// 设 TEST_DATABASE_URL=postgres://… 可改跑 PostgreSQL（需先把 schema.prisma 的 provider 改为 postgresql
// 并 prisma generate；globalSetup 会 db push --force-reset 清空该库，请只用专门的测试库）。
const dbUrl = process.env.TEST_DATABASE_URL || `file:${path.join(os.tmpdir(), `qwq-courier-test-${process.pid}.db`)}`;
process.env.DATABASE_URL = dbUrl; // globalSetup（建表）与测试进程共用

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
      "server-only": path.resolve(__dirname, "tests/stubs/server-only.ts"),
    },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    globalSetup: ["tests/global-setup.ts"],
    env: {
      DATABASE_URL: dbUrl,
      AUTH_SECRET: "test-secret-0123456789abcdef0123456789abcdef0123456789abcdef",
      DISPATCH_WORKER: "off",
      DEV_ALLOW_PRIVATE_WEBHOOKS: "1",
      DISPATCH_RETRY_BASE_MS: "100",
      QUOTA_SYNC_INTERVAL_MS: "0",
    },
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
