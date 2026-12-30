import { withTenant, listLogs } from "@/lib/tenancy/admin";

// 租户调用日志：GET ?from=&to=&method=&status=&source=&group=&template=&apiKeyId=&limit=&cursor=
type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  return withTenant(req, id, async (ctx) => listLogs(ctx, new URL(req.url)));
}
