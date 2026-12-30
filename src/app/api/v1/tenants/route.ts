import { prisma } from "@/lib/db";
import { withAdmin, readJson, ok, fail, createTenant, tenantView } from "@/lib/tenancy/admin";
import { ensureDefaultTenant } from "@/lib/tenancy/tenants";
import { monthStartUtc } from "@/lib/tenancy/shared";

// 租户管理（外部平台用，需实例级「可管理 IAM」密钥）：
//   GET  /api/v1/tenants[?externalRef=&status=&usage=1]   列出租户（usage=1 附本月已用/剩余，一次拉全部工作区）
//   POST /api/v1/tenants                          创建租户
export async function GET(req: Request) {
  return withAdmin(req, async () => {
    await ensureDefaultTenant();
    const sp = new URL(req.url).searchParams;
    const where: Record<string, unknown> = {};
    if (sp.get("externalRef")) where.externalRef = sp.get("externalRef");
    if (sp.get("status")) where.status = sp.get("status");
    // tenant: global —— 实例管理员视角列出全部租户
    const rows = await prisma.tenant.findMany({ where, orderBy: { createdAt: "asc" } });
    if (sp.get("usage") !== "1") return ok({ count: rows.length, tenants: rows.map(tenantView) });
    // tenant: global —— 显式按 tenantId 分组统计本月 API 成功发送
    const used = await prisma.callLog.groupBy({
      by: ["tenantId"],
      where: { source: "API", status: "SUCCESS", createdAt: { gte: monthStartUtc() } },
      _count: { _all: true },
    });
    const usedOf = (id: string) => used.find((u) => u.tenantId === id)?._count._all ?? 0;
    return ok({
      count: rows.length,
      tenants: rows.map((t) => {
        const u = usedOf(t.id);
        const q = t.monthlySendQuota;
        return {
          ...tenantView(t),
          usage: {
            usedThisMonth: u,
            remaining: q == null ? null : Math.max(0, q - u),
            exhausted: q != null && u >= q,
          },
        };
      }),
    });
  });
}

export async function POST(req: Request) {
  return withAdmin(req, async ({ ownerId }) => {
    const b = await readJson(req);
    if (!b) return fail(400, "请求体不是合法 JSON / invalid JSON body");
    return createTenant(ownerId, b);
  });
}
