import { NextResponse } from "next/server";
import { tenantDb } from "@/lib/tenancy/db";
import { getCurrentUser } from "@/lib/auth";
import { canUseMethod } from "@/lib/permissions";
import { authenticateApiKey, extractBearer, keyAllowsMethod } from "@/lib/api-auth";
import { readMedia } from "@/lib/comm/media";

// 下载某条传真的媒体文件。鉴权：后台会话用户（有 FAX 权限）或带 FAX 权限的 API 密钥。
type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;

  // 鉴权：优先 Bearer 密钥；否则后台会话
  let tenantId: string;
  if (extractBearer(req)) {
    const auth = await authenticateApiKey(req);
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    if (!keyAllowsMethod(auth.key, "FAX")) {
      return NextResponse.json({ error: "密钥无 FAX 权限" }, { status: 403 });
    }
    tenantId = auth.key.tenantId;
  } else {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "未登录 / unauthorized" }, { status: 401 });
    if (!canUseMethod(user, "FAX")) return NextResponse.json({ error: "无 FAX 权限" }, { status: 403 });
    tenantId = user.activeTenantId;
  }

  const job = await tenantDb(tenantId).faxJob.findFirst({ where: { id } });
  if (!job || !job.mediaPath) return NextResponse.json({ error: "no media" }, { status: 404 });

  const buf = await readMedia(job.mediaPath);
  if (!buf) return NextResponse.json({ error: "media missing" }, { status: 404 });

  return new NextResponse(new Uint8Array(buf), {
    status: 200,
    headers: {
      "Content-Type": job.mediaType || "application/octet-stream",
      "Content-Disposition": `inline; filename="fax-${job.id}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
