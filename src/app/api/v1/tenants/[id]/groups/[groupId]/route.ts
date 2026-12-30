import { withTenant, readJson, ok, fail, groupView, findGroup, updateGroup, deleteGroup } from "@/lib/tenancy/admin";

// 单个分组（:groupId 可为 id 或编号）：GET / PATCH / DELETE（渠道随之删除）
type Ctx = { params: Promise<{ id: string; groupId: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const { id, groupId } = await params;
  return withTenant(req, id, async ({ db }) => {
    const g = await findGroup(db, groupId);
    if (!g) return fail(404, "分组不存在 / group not found");
    return ok({ group: groupView(g) });
  });
}

export async function PATCH(req: Request, { params }: Ctx) {
  const { id, groupId } = await params;
  return withTenant(req, id, async (ctx) => {
    const g = await findGroup(ctx.db, groupId);
    if (!g) return fail(404, "分组不存在 / group not found");
    const b = await readJson(req);
    if (!b) return fail(400, "请求体不是合法 JSON / invalid JSON body");
    return updateGroup(ctx, g, b);
  });
}

export async function DELETE(req: Request, { params }: Ctx) {
  const { id, groupId } = await params;
  return withTenant(req, id, async (ctx) => {
    const g = await findGroup(ctx.db, groupId);
    if (!g) return fail(404, "分组不存在 / group not found");
    return deleteGroup(ctx, g);
  });
}
