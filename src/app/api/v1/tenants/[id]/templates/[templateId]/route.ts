import { withTenant, readJson, ok, fail, templateView, findTemplate, updateTemplate, deleteTemplate } from "@/lib/tenancy/admin";

// 单个模板（:templateId 可为 id 或编号）：GET / PATCH / DELETE
type Ctx = { params: Promise<{ id: string; templateId: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const { id, templateId } = await params;
  return withTenant(req, id, async ({ db }) => {
    const t = await findTemplate(db, templateId);
    if (!t) return fail(404, "模板不存在 / template not found");
    return ok({ template: templateView(t) });
  });
}

export async function PATCH(req: Request, { params }: Ctx) {
  const { id, templateId } = await params;
  return withTenant(req, id, async (ctx) => {
    const t = await findTemplate(ctx.db, templateId);
    if (!t) return fail(404, "模板不存在 / template not found");
    const b = await readJson(req);
    if (!b) return fail(400, "请求体不是合法 JSON / invalid JSON body");
    return updateTemplate(ctx, t, b);
  });
}

export async function DELETE(req: Request, { params }: Ctx) {
  const { id, templateId } = await params;
  return withTenant(req, id, async (ctx) => {
    const t = await findTemplate(ctx.db, templateId);
    if (!t) return fail(404, "模板不存在 / template not found");
    return deleteTemplate(ctx, t);
  });
}
