import { defineConfig } from "vitest/config";
import path from "node:path";
import os from "node:os";

// 单测：用临时 SQLite 库（globalSetup 里 prisma db push 建表），server-only 换成空模块
const dbFile = path.join(os.tmpdir(), `qwq-courier-test-${process.pid}.db`);
process.env.DATABASE_URL = `file:${dbFile}`; // globalSetup（建表）与测试进程共用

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
      DATABASE_URL: `file:${dbFile}`,
      AUTH_SECRET: "test-secret-0123456789abcdef0123456789abcdef0123456789abcdef",
      DISPATCH_WORKER: "off",
      DEV_ALLOW_PRIVATE_WEBHOOKS: "1",
      DISPATCH_RETRY_BASE_MS: "100",
      QUOTA_SYNC_INTERVAL_MS: "0",
    },
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
