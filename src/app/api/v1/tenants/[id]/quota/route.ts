import { withTenant, quotaResponse } from "@/lib/tenancy/admin";

// 租户配额与当期用量（轻量、适合外部平台定时拉取）：
//   限制（月配额/限速/允许方式）+ 本月已用/剩余/是否用尽 + 按方式拆分 + 暂停状态 + 渠道上游额度快照
//   ?refresh=1：先从服务商官方接口现拉一次本租户渠道的上游额度（较慢）
type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  return withTenant(req, id, async (ctx) => quotaResponse(ctx, new URL(req.url)));
}
