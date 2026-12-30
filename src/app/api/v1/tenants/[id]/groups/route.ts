import { withTenant, readJson, ok, fail, groupView, createGroup } from "@/lib/tenancy/admin";

// 租户分组：GET[?method=] 列出 / POST 创建（编号在租户内唯一）
type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  return withTenant(req, id, async ({ db }) => {
    const method = new URL(req.url).searchParams.get("method");
    const rows = await db.channelGroup.findMany({
      where: method ? { method } : undefined,
      include: { _count: { select: { channels: true } } },
      orderBy: [{ method: "asc" }, { createdAt: "asc" }],
    });
    return ok({ count: rows.length, groups: rows.map(groupView) });
  });
}

export async function POST(req: Request, { params }: Ctx) {
  const { id } = await params;
  return withTenant(req, id, async (ctx) => {
    const b = await readJson(req);
    if (!b) return fail(400, "请求体不是合法 JSON / invalid JSON body");
    return createGroup(ctx, b);
  });
}
