import { withTenant, rotateKey } from "@/lib/tenancy/admin";

// 轮换密钥：旧明文立即失效，新明文只在响应里出现一次（id/权限/来源保持不变）
type Ctx = { params: Promise<{ id: string; keyId: string }> };

export async function POST(req: Request, { params }: Ctx) {
  const { id, keyId } = await params;
  return withTenant(req, id, async (ctx) => rotateKey(ctx, keyId));
}
