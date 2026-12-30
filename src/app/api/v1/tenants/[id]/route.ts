import { withTenant, readJson, ok, fail, tenantView, updateTenant, deleteTenant } from "@/lib/tenancy/admin";

// 单个租户（:id 可为租户 id，或 URL 编码后的 externalRef）：
//   GET    查看   PATCH  修改（含 status=SUSPENDED/ACTIVE 暂停/恢复）   DELETE 删除（连同全部数据）
type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  return withTenant(req, id, async ({ tenant }) => ok({ tenant: tenantView(tenant) }));
}

export async function PATCH(req: Request, { params }: Ctx) {
  const { id } = await params;
  return withTenant(req, id, async ({ tenant, ownerId }) => {
    const b = await readJson(req);
    if (!b) return fail(400, "请求体不是合法 JSON / invalid JSON body");
    return updateTenant(ownerId, tenant, b);
  });
}

export async function DELETE(req: Request, { params }: Ctx) {
  const { id } = await params;
  return withTenant(req, id, async ({ tenant, ownerId }) => deleteTenant(ownerId, tenant));
}
