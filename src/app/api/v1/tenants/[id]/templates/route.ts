import { withTenant, readJson, ok, fail, templateView, createTemplate } from "@/lib/tenancy/admin";

// 租户模板：GET[?method=] 列出 / POST 创建（编号在租户内唯一，变量自动从正文解析）
type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  return withTenant(req, id, async ({ db }) => {
    const method = new URL(req.url).searchParams.get("method");
    const rows = await db.template.findMany({
      where: method ? { method } : undefined,
      include: { group: true },
      orderBy: { createdAt: "desc" },
    });
    return ok({ count: rows.length, templates: rows.map((t) => templateView(t, t.group?.code)) });
  });
}

export async function POST(req: Request, { params }: Ctx) {
  const { id } = await params;
  return withTenant(req, id, async (ctx) => {
    const b = await readJson(req);
    if (!b) return fail(400, "请求体不是合法 JSON / invalid JSON body");
    return createTemplate(ctx, b);
  });
}
