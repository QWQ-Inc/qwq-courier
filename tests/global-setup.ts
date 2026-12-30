import { execSync } from "node:child_process";
import fs from "node:fs";

// 每次测试运行前重建临时 SQLite 库
export default function setup() {
  const url = process.env.DATABASE_URL ?? "";
  const file = url.replace(/^file:/, "");
  if (file) fs.rmSync(file, { force: true });
  execSync("npx prisma db push", { stdio: "ignore", env: { ...process.env } });
  return () => {
    if (file) fs.rmSync(file, { force: true });
  };
}
