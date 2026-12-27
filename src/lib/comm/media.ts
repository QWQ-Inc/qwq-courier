import "server-only";
import { mkdir, writeFile, readFile } from "fs/promises";
import { randomBytes } from "crypto";
import path from "path";

// 传真/通话媒体落盘：大二进制 + 敏感 PII，不入 SQLite。默认放数据卷下的 comm-media/。
// 生产部署应把 COMM_MEDIA_DIR 指向持久卷（与数据库同卷或对象存储挂载点）。
const MEDIA_DIR = process.env.COMM_MEDIA_DIR || path.join(process.cwd(), "data", "comm-media");

function extFor(contentType?: string): string {
  const c = (contentType || "").toLowerCase();
  if (c.includes("pdf")) return "pdf";
  if (c.includes("tiff")) return "tiff";
  if (c.includes("png")) return "png";
  if (c.includes("jpeg") || c.includes("jpg")) return "jpg";
  if (c.includes("text")) return "txt";
  return "bin";
}

/** 落盘媒体，返回相对 MEDIA_DIR 的文件名（存进 FaxJob.mediaPath）。 */
export async function saveMedia(
  bytes: Uint8Array,
  contentType?: string,
): Promise<{ relPath: string; contentType: string }> {
  await mkdir(MEDIA_DIR, { recursive: true });
  const name = `${Date.now().toString(36)}_${randomBytes(8).toString("hex")}.${extFor(contentType)}`;
  await writeFile(path.join(MEDIA_DIR, name), Buffer.from(bytes));
  return { relPath: name, contentType: contentType || "application/octet-stream" };
}

/** 读取媒体，带路径穿越防护：relPath 只允许指向 MEDIA_DIR 内的文件。 */
export async function readMedia(relPath: string): Promise<Buffer | null> {
  if (!relPath) return null;
  const base = path.resolve(MEDIA_DIR);
  const abs = path.resolve(base, relPath);
  if (abs !== base && !abs.startsWith(base + path.sep)) return null; // 越界，拒绝
  try {
    return await readFile(abs);
  } catch {
    return null;
  }
}
