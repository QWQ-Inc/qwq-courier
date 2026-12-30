import { withTenant, readJson, ok, fail, keyView, updateKey, deleteKey } from "@/lib/tenancy/admin";

// 单把租户密钥：GET / PATCH（name/enabled/scopes/allowedIps/rateLimitPerMin/allowIam）/ DELETE（吊销）
type Ctx = { params: Promise<{ id: string; keyId: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const { id, keyId } = await params;
  return withTenant(req, id, async ({ db }) => {
    const k = await db.apiKey.findFirst({ where: { id: keyId } });
    if (!k) return fail(404, "密钥不存在 / key not found");
    return ok({ key: keyView(k) });
  });
}

export async function PATCH(req: Request, { params }: Ctx) {
  const { id, keyId } = await params;
  return withTenant(req, id, async (ctx) => {
    const b = await readJson(req);
    if (!b) return fail(400, "请求体不是合法 JSON / invalid JSON body");
    return updateKey(ctx, keyId, b);
  });
}

export async function DELETE(req: Request, { params }: Ctx) {
  const { id, keyId } = await params;
  return withTenant(req, id, async (ctx) => deleteKey(ctx, keyId));
}
