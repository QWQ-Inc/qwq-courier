import { withTenant, readJson, ok, fail, channelView, findChannel, updateChannel, deleteChannel } from "@/lib/tenancy/admin";

// 单个渠道：GET / PATCH（config 合并更新：传了的键覆盖、空串/null 清除、没传的保留）/ DELETE
type Ctx = { params: Promise<{ id: string; channelId: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const { id, channelId } = await params;
  return withTenant(req, id, async ({ db }) => {
    const c = await findChannel(db, channelId);
    if (!c) return fail(404, "渠道不存在 / channel not found");
    return ok({ channel: channelView(c) });
  });
}

export async function PATCH(req: Request, { params }: Ctx) {
  const { id, channelId } = await params;
  return withTenant(req, id, async (ctx) => {
    const c = await findChannel(ctx.db, channelId);
    if (!c) return fail(404, "渠道不存在 / channel not found");
    const b = await readJson(req);
    if (!b) return fail(400, "请求体不是合法 JSON / invalid JSON body");
    return updateChannel(ctx, c, b);
  });
}

export async function DELETE(req: Request, { params }: Ctx) {
  const { id, channelId } = await params;
  return withTenant(req, id, async (ctx) => {
    const c = await findChannel(ctx.db, channelId);
    if (!c) return fail(404, "渠道不存在 / channel not found");
    return deleteChannel(ctx, c);
  });
}
