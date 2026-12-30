import { withTenant, usageSummary } from "@/lib/tenancy/admin";

// 租户用量汇总（计费）：GET ?from=&to=&source=  默认本月(UTC)至今，最长 93 天
type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  return withTenant(req, id, async (ctx) => usageSummary(ctx, new URL(req.url)));
}
