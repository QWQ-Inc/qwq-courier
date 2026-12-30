import { prisma } from "@/lib/db";
import { getI18n } from "@/lib/i18n/server";
import { requireFeature } from "@/lib/auth";
import { PageHeader } from "@/components/page-header";
import { DEFAULT_TENANT_ID, monthStartUtc } from "@/lib/tenancy/shared";
import { switchTenantAction, setTenantStatusAction } from "@/lib/actions/tenants";
import { CreateTenantForm } from "@/components/tenants/create-tenant-form";

// 全部租户总览（仅实例管理员）：跨租户统计是本页的本意，这里有意使用全局查询。
export default async function TenantsPage() {
  const user = await requireFeature("tenants");
  const { dict } = await getI18n();
  const t = dict.tenants;

  // tenant: global —— 实例管理员总览，按 tenantId 分组统计
  const [tenants, groups, keys, users, sent] = await Promise.all([
    prisma.tenant.findMany({ orderBy: { createdAt: "asc" } }),
    prisma.channelGroup.groupBy({ by: ["tenantId"], _count: { _all: true } }),
    prisma.apiKey.groupBy({ by: ["tenantId"], _count: { _all: true } }),
    prisma.user.groupBy({ by: ["tenantId"], _count: { _all: true } }),
    prisma.callLog.groupBy({
      by: ["tenantId"],
      where: { source: "API", status: "SUCCESS", createdAt: { gte: monthStartUtc() } },
      _count: { _all: true },
    }),
  ]);
  const count = (rows: { tenantId: string; _count: { _all: number } }[], id: string) =>
    rows.find((r) => r.tenantId === id)?._count._all ?? 0;

  const btn =
    "rounded-lg border border-slate-300 bg-card px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50";

  return (
    <>
      <PageHeader title={t.title} description={t.desc} />
      <div className="space-y-6">
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-slate-400">
                <th className="px-5 py-2.5 font-medium">{t.colName}</th>
                <th className="px-5 py-2.5 font-medium">{t.colRef}</th>
                <th className="px-5 py-2.5 font-medium">{t.colStatus}</th>
                <th className="px-5 py-2.5 font-medium">{t.colGroups}</th>
                <th className="px-5 py-2.5 font-medium">{t.colKeys}</th>
                <th className="px-5 py-2.5 font-medium">{t.colUsers}</th>
                <th className="px-5 py-2.5 font-medium">{t.colMonth}</th>
                <th className="px-5 py-2.5 font-medium">{t.colQuota}</th>
                <th className="px-5 py-2.5" />
              </tr>
            </thead>
            <tbody>
              {tenants.map((x) => {
                const isDefault = x.id === DEFAULT_TENANT_ID;
                const isCurrent = x.id === user.activeTenantId;
                return (
                  <tr key={x.id} className="border-t border-slate-50">
                    <td className="px-5 py-2.5 font-medium text-slate-800">
                      {x.name}
                      {isDefault && (
                        <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-500">
                          {t.defaultTag}
                        </span>
                      )}
                    </td>
                    <td className="px-5 py-2.5 font-mono text-xs text-slate-500">{x.externalRef ?? "—"}</td>
                    <td className="px-5 py-2.5">
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                          x.status === "ACTIVE" ? "bg-emerald-50 text-emerald-600" : "bg-amber-50 text-amber-700"
                        }`}
                      >
                        {x.status === "ACTIVE" ? t.active : t.suspended}
                      </span>
                    </td>
                    <td className="px-5 py-2.5 text-slate-600">{count(groups, x.id)}</td>
                    <td className="px-5 py-2.5 text-slate-600">{count(keys, x.id)}</td>
                    <td className="px-5 py-2.5 text-slate-600">{count(users, x.id)}</td>
                    <td className="px-5 py-2.5 text-slate-600">{count(sent, x.id)}</td>
                    <td className="px-5 py-2.5 text-slate-600">{x.monthlySendQuota ?? t.unlimited}</td>
                    <td className="px-5 py-2.5">
                      <div className="flex justify-end gap-2">
                        {!isCurrent && (
                          <form action={switchTenantAction}>
                            <input type="hidden" name="tenantId" value={x.id} />
                            <button type="submit" className={btn}>
                              {t.enter}
                            </button>
                          </form>
                        )}
                        {!isDefault && (
                          <form action={setTenantStatusAction}>
                            <input type="hidden" name="id" value={x.id} />
                            <input
                              type="hidden"
                              name="status"
                              value={x.status === "ACTIVE" ? "SUSPENDED" : "ACTIVE"}
                            />
                            <button type="submit" className={btn}>
                              {x.status === "ACTIVE" ? t.suspend : t.resume}
                            </button>
                          </form>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <CreateTenantForm
          labels={{ title: t.createTitle, name: t.name, externalRef: t.externalRef, create: t.create }}
        />
      </div>
    </>
  );
}
