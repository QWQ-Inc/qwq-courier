import { withTenant, readJson, ok, fail } from "@/lib/tenancy/admin";
import { getIamUser, updateIamUser, deleteIamUser } from "@/lib/iam-core";
import { tenantUserScope } from "@/lib/tenancy/users";

// 单个租户账号：GET / PATCH（displayName/password/features/methods/enabled/ssoSubject/role）/ DELETE
type Ctx = { params: Promise<{ id: string; userId: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const { id, userId } = await params;
  return withTenant(req, id, async ({ tenant, ownerId }) => {
    const r = await getIamUser(tenantUserScope(tenant.id, ownerId), userId);
    if (!r.ok) return fail(r.status, r.error);
    return ok({ user: r.user });
  });
}

export async function PATCH(req: Request, { params }: Ctx) {
  const { id, userId } = await params;
  return withTenant(req, id, async ({ tenant, ownerId }) => {
    const b = await readJson(req);
    if (!b) return fail(400, "请求体不是合法 JSON / invalid JSON body");
    const r = await updateIamUser(tenantUserScope(tenant.id, ownerId), userId, {
      displayName: typeof b.displayName === "string" ? b.displayName : undefined,
      password: typeof b.password === "string" ? b.password : undefined,
      features: b.features,
      methods: b.methods,
      enabled: typeof b.enabled === "boolean" ? b.enabled : undefined,
      ssoSubject:
        b.ssoSubject === null ? null : typeof b.ssoSubject === "string" ? b.ssoSubject : undefined,
      role: typeof b.role === "string" ? b.role : undefined,
    });
    if (!r.ok) return fail(r.status, r.error);
    return ok({ user: r.user });
  });
}

export async function DELETE(req: Request, { params }: Ctx) {
  const { id, userId } = await params;
  return withTenant(req, id, async ({ tenant, ownerId }) => {
    const r = await deleteIamUser(tenantUserScope(tenant.id, ownerId), userId);
    if (!r.ok) return fail(r.status, r.error);
    return ok({ deleted: r.user.id });
  });
}
