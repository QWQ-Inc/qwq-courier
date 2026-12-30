import { execSync } from "node:child_process";
import fs from "node:fs";

// 每次测试运行前重建测试库：SQLite 删文件后 db push；PostgreSQL 用 db push --force-reset（清空该库）
export default function setup() {
  const url = process.env.DATABASE_URL ?? "";
  const isPg = /^postgres(ql)?:\/\//i.test(url);
  const file = isPg ? "" : url.replace(/^file:/, "");
  if (file) fs.rmSync(file, { force: true });
  execSync(`npx prisma db push${isPg ? " --force-reset" : ""}`, { stdio: "ignore", env: { ...process.env } });
  return () => {
    if (file) fs.rmSync(file, { force: true });
  };
}
