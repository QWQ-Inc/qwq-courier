import { withTenant, readJson, ok, fail, keyView, createKey } from "@/lib/tenancy/admin";

// 租户 API 密钥：GET 列出（不含明文）/ POST 签发（明文只在响应里出现一次）
type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  return withTenant(req, id, async ({ db }) => {
    const rows = await db.apiKey.findMany({ orderBy: { createdAt: "desc" } });
    return ok({ count: rows.length, keys: rows.map(keyView) });
  });
}

export async function POST(req: Request, { params }: Ctx) {
  const { id } = await params;
  return withTenant(req, id, async (ctx) => {
    const b = await readJson(req);
    if (!b) return fail(400, "请求体不是合法 JSON / invalid JSON body");
    return createKey(ctx, b);
  });
}
