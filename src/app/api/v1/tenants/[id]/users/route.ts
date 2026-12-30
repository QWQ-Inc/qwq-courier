import { withTenant, readJson, ok, fail } from "@/lib/tenancy/admin";
import { createIamUser, listIamUsers } from "@/lib/iam-core";
import { tenantUserScope } from "@/lib/tenancy/users";

// 租户后台账号：GET 列出 / POST 创建（role=ADMIN 租户管理员 或 IAM 子账号；可预绑 qwq-sso）
type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  return withTenant(req, id, async ({ tenant, ownerId }) => {
    const list = await listIamUsers(tenantUserScope(tenant.id, ownerId));
    return ok({ count: list.length, users: list });
  });
}

export async function POST(req: Request, { params }: Ctx) {
  const { id } = await params;
  return withTenant(req, id, async ({ tenant, ownerId }) => {
    const b = await readJson(req);
    if (!b) return fail(400, "请求体不是合法 JSON / invalid JSON body");
    const r = await createIamUser(tenantUserScope(tenant.id, ownerId), {
      username: typeof b.username === "string" ? b.username : "",
      password: typeof b.password === "string" ? b.password : undefined,
      email: typeof b.email === "string" ? b.email : undefined,
      displayName: typeof b.displayName === "string" ? b.displayName : undefined,
      features: b.features,
      methods: b.methods,
      ssoSubject: typeof b.ssoSubject === "string" ? b.ssoSubject : undefined,
      role: typeof b.role === "string" ? b.role : "IAM",
    });
    if (!r.ok) return fail(r.status, r.error);
    return ok({ user: r.user, ...(r.generatedPassword ? { password: r.generatedPassword } : {}) }, 201);
  });
}
