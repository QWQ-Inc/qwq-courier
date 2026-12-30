import { withTenant, readJson, ok, fail, channelView, createChannel, findGroup } from "@/lib/tenancy/admin";

// 租户渠道：GET[?group=编号或id] 列出（机密字段只回 secrets.{key}=是否已配置）/ POST 创建
type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  return withTenant(req, id, async ({ db }) => {
    const groupRef = new URL(req.url).searchParams.get("group");
    let groupId: string | undefined;
    if (groupRef) {
      const g = await findGroup(db, groupRef);
      if (!g) return fail(404, "分组不存在 / group not found");
      groupId = g.id;
    }
    const rows = await db.channel.findMany({
      where: groupId ? { groupId } : undefined,
      include: { group: true },
      orderBy: { createdAt: "asc" },
    });
    return ok({ count: rows.length, channels: rows.map(channelView) });
  });
}

export async function POST(req: Request, { params }: Ctx) {
  const { id } = await params;
  return withTenant(req, id, async (ctx) => {
    const b = await readJson(req);
    if (!b) return fail(400, "请求体不是合法 JSON / invalid JSON body");
    return createChannel(ctx, b);
  });
}
