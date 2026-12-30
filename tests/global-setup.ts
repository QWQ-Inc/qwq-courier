import { execSync } from "node:child_process";
import fs from "node:fs";

// 每次测试运行前建表：SQLite 删掉临时库文件后 db push；PostgreSQL 只做 db push（不清库）——
// 请给 TEST_DATABASE_URL 一个新建的空库（测试数据都带随机编号，重复运行一般也不冲突）。
export default function setup() {
  const url = process.env.DATABASE_URL ?? "";
  const file = /^file:/i.test(url) ? url.replace(/^file:/, "") : "";
  if (file) fs.rmSync(file, { force: true });
  execSync("npx prisma db push", { stdio: "ignore", env: { ...process.env } });
  return () => {
    if (file) fs.rmSync(file, { force: true });
  };
}
