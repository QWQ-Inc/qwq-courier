import { Building2, ArrowRightLeft, Pause, Play } from "lucide-react";
import { prisma } from "@/lib/db";
import { getI18n } from "@/lib/i18n/server";
import { interpolate } from "@/lib/i18n/dictionaries";
import { requireFeature } from "@/lib/auth";
import { PageHeader } from "@/components/page-header";
import { DEFAULT_TENANT_ID } from "@/lib/tenancy/shared";
import { monthlySendsUsedByTenant } from "@/lib/tenancy/tenants";
import { switchTenantAction, setTenantStatusAction } from "@/lib/actions/tenants";
import { CreateTenantForm } from "@/components/tenants/create-tenant-form";
import { SectionHead } from "@/components/ui/section-head";
import { TableCard, Th, Tr, Td } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { PickIcon } from "@/components/ui/pick-card";
import { btnCls } from "@/components/ui/button";

// 全部租户总览（仅实例管理员）：跨租户统计是本页的本意，这里有意使用全局查询。
export default async function TenantsPage() {
  const user = await requireFeature("tenants");
  const { dict } = await getI18n();
  const t = dict.tenants;

  // tenant: global —— 实例管理员总览，按 tenantId 分组统计
  const [tenants, groups, keys, users, used, upstream] = await Promise.all([
    prisma.tenant.findMany({ orderBy: { createdAt: "asc" } }),
    prisma.channelGroup.groupBy({ by: ["tenantId"], _count: { _all: true } }),
    prisma.apiKey.groupBy({ by: ["tenantId"], _count: { _all: true } }),
    prisma.user.groupBy({ by: ["tenantId"], _count: { _all: true } }),
    monthlySendsUsedByTenant(),
    prisma.channelQuota.groupBy({
      by: ["tenantId"],
      where: { status: { in: ["low", "exhausted", "paused"] } },
      _count: { _all: true },
    }),
  ]);
  const count = (rows: { tenantId: string; _count: { _all: number } }[], id: string) =>
    rows.find((r) => r.tenantId === id)?._count._all ?? 0;

  return (
    <>
      <PageHeader title={t.title} description={t.desc} />
      <div className="space-y-6">
        <div>
          <SectionHead title={t.title} hint={t.colMonthHint} />
          <TableCard>
            <thead>
              <tr>
                <Th>{t.colName}</Th>
                <Th>{t.colRef}</Th>
                <Th>{t.colStatus}</Th>
                <Th align="right">{t.colGroups}</Th>
                <Th align="right">{t.colKeys}</Th>
                <Th align="right">{t.colUsers}</Th>
                <Th>{t.colMonth}</Th>
                <Th>{t.colUpstream}</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {tenants.map((x) => {
                const isDefault = x.id === DEFAULT_TENANT_ID;
                const isCurrent = x.id === user.activeTenantId;
                const u = used.get(x.id) ?? 0;
                const q = x.monthlySendQuota;
                const pct = q ? Math.min(100, Math.round((u / q) * 100)) : null;
                const alerts = count(upstream, x.id);
                return (
                  <Tr key={x.id}>
                    <Td>
                      <div className="flex min-w-0 items-center gap-2.5">
                        <PickIcon size="sm" on={isCurrent}>
                          <Building2 className="h-4 w-4 text-indigo-600" />
                        </PickIcon>
                        <span className="truncate font-semibold text-slate-900">{x.name}</span>
                        {isDefault && <Badge>{t.defaultTag}</Badge>}
                        {isCurrent && <Badge tone="primary">{t.current}</Badge>}
                      </div>
                    </Td>
                    <Td className="font-mono text-xs text-slate-500">{x.externalRef ?? "—"}</Td>
                    <Td>
                      <Badge tone={x.status === "ACTIVE" ? "ok" : "warn"}>
                        {x.status === "ACTIVE" ? t.active : t.suspended}
                      </Badge>
                    </Td>
                    <Td align="right" className="text-slate-600 tabular-nums">{count(groups, x.id)}</Td>
                    <Td align="right" className="text-slate-600 tabular-nums">{count(keys, x.id)}</Td>
                    <Td align="right" className="text-slate-600 tabular-nums">{count(users, x.id)}</Td>
                    <Td>
                      <div className="min-w-32">
                        <div className="text-[13px] text-slate-700 tabular-nums">
                          {u}
                          <span className="text-slate-400"> / {q ?? t.unlimited}</span>
                        </div>
                        {pct !== null && (
                          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100">
                            <div
                              className={`h-full rounded-full ${pct >= 100 ? "bg-red-500" : pct >= 80 ? "bg-amber-500" : "bg-indigo-500"}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        )}
                      </div>
                    </Td>
                    <Td>
                      {alerts > 0 ? (
                        <Badge tone="warn">{interpolate(t.upstreamAlerts, { n: String(alerts) })}</Badge>
                      ) : (
                        <Badge tone="ok">{t.upstreamOk}</Badge>
                      )}
                    </Td>
                    <Td align="right">
                      <div className="flex justify-end gap-2">
                        {!isCurrent && (
                          <form action={switchTenantAction}>
                            <input type="hidden" name="tenantId" value={x.id} />
                            <button type="submit" className={btnCls("secondary", "sm")}>
                              <ArrowRightLeft className="h-3.5 w-3.5" />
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
                            <button type="submit" className={btnCls(x.status === "ACTIVE" ? "danger" : "secondary", "sm")}>
                              {x.status === "ACTIVE" ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                              {x.status === "ACTIVE" ? t.suspend : t.resume}
                            </button>
                          </form>
                        )}
                      </div>
                    </Td>
                  </Tr>
                );
              })}
            </tbody>
          </TableCard>
        </div>
        <CreateTenantForm
          labels={{ title: t.createTitle, name: t.name, externalRef: t.externalRef, create: t.create }}
        />
      </div>
    </>
  );
}
