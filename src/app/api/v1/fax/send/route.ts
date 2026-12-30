import { NextResponse } from "next/server";
import { authenticateApiKey, keyAllowsMethod, getClientIp, keyDb } from "@/lib/api-auth";
import { sendFax } from "@/lib/comm/fax";
import type { FaxDocument } from "@/lib/comm/types";

// 发传真：外部系统带 API 密钥调用。
//  - JSON：{ group|channel, to, from?, documentUrl? | documentBase64?, filename?, contentType? }
//  - multipart/form-data：file(文档) + group|channel + to + from?
export async function POST(req: Request) {
  const auth = await authenticateApiKey(req);
  if (!auth.ok) return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  const key = auth.key;
  if (!keyAllowsMethod(key, "FAX")) {
    return NextResponse.json({ success: false, error: "密钥无 FAX 权限 / key not allowed for FAX" }, { status: 403 });
  }
  const ip = getClientIp(req) ?? undefined;

  let group: string | undefined;
  let channelId: string | undefined;
  let to = "";
  let from: string | undefined;
  let document: FaxDocument | null = null;

  const ctype = (req.headers.get("content-type") || "").toLowerCase();
  try {
    if (ctype.includes("multipart/form-data")) {
      const form = await req.formData();
      group = (form.get("group") as string) || undefined;
      channelId = (form.get("channel") as string) || undefined;
      to = String(form.get("to") ?? "").trim();
      from = (form.get("from") as string) || undefined;
      const file = form.get("file");
      if (file && typeof file !== "string") {
        const bytes = new Uint8Array(await file.arrayBuffer());
        document = { bytes, filename: file.name, contentType: file.type || "application/octet-stream" };
      }
    } else {
      const body = (await req.json()) as Record<string, unknown>;
      group = typeof body.group === "string" ? body.group : undefined;
      channelId = typeof body.channel === "string" ? body.channel : undefined;
      to = typeof body.to === "string" ? body.to.trim() : "";
      from = typeof body.from === "string" ? body.from : undefined;
      if (typeof body.documentUrl === "string" && body.documentUrl) {
        document = { url: body.documentUrl };
      } else if (typeof body.documentBase64 === "string" && body.documentBase64) {
        document = {
          bytes: new Uint8Array(Buffer.from(body.documentBase64, "base64")),
          filename: typeof body.filename === "string" ? body.filename : undefined,
          contentType: typeof body.contentType === "string" ? body.contentType : "application/pdf",
        };
      }
    }
  } catch {
    return NextResponse.json({ success: false, error: "请求体解析失败 / invalid request body" }, { status: 400 });
  }

  if (!to) return NextResponse.json({ success: false, error: "缺少接收号码 to / missing recipient" }, { status: 400 });
  if (!document) return NextResponse.json({ success: false, error: "缺少传真文档 / missing document" }, { status: 400 });

  await keyDb(key).apiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } }).catch(() => {});

  const r = await sendFax({ tenantId: key.tenantId, group, channelId, to, from, document, apiKeyId: key.id, requestIp: ip });
  if (!r.ok) {
    return NextResponse.json({ success: false, error: r.error, detail: r.info }, { status: r.httpStatus ?? 502 });
  }
  return NextResponse.json({ success: true, jobId: r.jobId, providerJobId: r.providerJobId, status: r.status, detail: r.info });
}
