import { Download, ScrollText, History, Activity } from "lucide-react";
import { prisma } from "@/lib/db";
import { getI18n } from "@/lib/i18n/server";
import { requireFeature } from "@/lib/auth";
import { actionLabel } from "@/lib/audit-label";
import { PageHeader } from "@/components/page-header";
import { Tabs } from "@/components/ui/tabs";
import { SectionHead } from "@/components/ui/section-head";
import { EmptyState } from "@/components/ui/empty-state";
import { TableCard, Th, Tr, Td } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { btnCls } from "@/components/ui/button";
import { selectCls } from "@/components/ui/field";
import { MethodMark } from "@/components/method-mark";
import type { MethodKey } from "@/lib/constants";

export default async function LogsPage({
  searchParams,
}: {
  searchParams: Promise<{ group?: string; tab?: string }>;
}) {
  await requireFeature("logs");
  const { locale, dict } = await getI18n();
  const p = dict.pages.logs;
  const d = dict.dashboard;
  const t = dict.logs;

  const sp = await searchParams;
  const group = sp.group?.trim() || "";
  const tab = sp.tab === "ops" ? "ops" : "calls";

  const [calls, ops, groups] = await Promise.all([
    prisma.callLog.findMany({
      where: group ? { groupCode: group } : undefined,
      orderBy: { createdAt: "desc" },
      take: 30,
      include: { channel: true },
    }),
    prisma.auditLog.findMany({ orderBy: { createdAt: "desc" }, take: 30 }),
    prisma.channelGroup.findMany({ orderBy: { createdAt: "asc" } }),
  ]);

  const fmt = (dt: Date) => dt.toLocaleString(locale === "zh" ? "zh-CN" : "en-US");
  const callsExportHref = `/api/export/logs?type=calls${group ? `&group=${encodeURIComponent(group)}` : ""}`;
  const groupQs = group ? `&group=${encodeURIComponent(group)}` : "";

  return (
    <>
      <PageHeader title={p.title} description={p.desc} />

      <Tabs
        active={tab}
        items={[
          { key: "calls", label: t.callsTitle, icon: Activity, href: `/logs?tab=calls${groupQs}` },
          { key: "ops", label: t.opsTitle, icon: History, href: `/logs?tab=ops${groupQs}` },
        ]}
      />

      {tab === "calls" ? (
        <>
          <SectionHead title={t.callsTitle} hint={group ? `${t.colGroup}: ${group}` : undefined}>
            {/* 分组筛选 */}
            <form method="get" action="/logs" className="flex items-center gap-2">
              <input type="hidden" name="tab" value="calls" />
              <select name="group" defaultValue={group} aria-label={t.filterGroup} className={`${selectCls} w-56`}>
                <option value="">{t.allGroups}</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.code}>
                    {dict.methods[g.method as MethodKey] ?? g.method} › {g.name}（{g.code}）
                  </option>
                ))}
              </select>
              <button type="submit" className={btnCls("secondary")}>
                {t.filter}
              </button>
            </form>
            <a href={callsExportHref} className={btnCls("secondary")}>
              <Download className="h-4 w-4" />
              {t.exportExcel}
            </a>
          </SectionHead>

          {calls.length === 0 ? (
            <EmptyState icon={ScrollText} title={t.noCallsTitle} description={t.noCallsDesc} />
          ) : (
            <TableCard>
              <thead>
                <tr>
                  <Th>{d.colTime}</Th>
                  <Th>{d.colMethod}</Th>
                  <Th>{t.colGroup}</Th>
                  <Th>{t.colChannel}</Th>
                  <Th>{d.colStatus}</Th>
                  <Th align="right">{t.colLatencyShort}</Th>
                  <Th>{t.colSource}</Th>
                </tr>
              </thead>
              <tbody>
                {calls.map((r) => (
                  <Tr key={r.id}>
                    <Td className="text-[13px] whitespace-nowrap text-slate-500">{fmt(r.createdAt)}</Td>
                    <Td className="whitespace-nowrap">
                      <span className="inline-flex items-center gap-1.5 text-[13px] text-slate-700">
                        <MethodMark method={r.method} size={14} />
                        {dict.methods[r.method as MethodKey] ?? r.method}
                      </span>
                    </Td>
                    <Td className="whitespace-nowrap">
                      <span className="text-[13px] text-slate-700" translate="no">
                        {r.groupCode ?? "—"}
                      </span>
                      {r.templateCode && (
                        <div className="font-mono text-xs text-slate-400" translate="no">
                          {r.templateCode}
                        </div>
                      )}
                    </Td>
                    <Td className="text-[13px] text-slate-600">
                      {r.channel?.name ?? "—"}
                      {r.status !== "SUCCESS" && r.errorMsg && (
                        <div className="line-clamp-2 max-w-80 text-xs break-all text-slate-400">{r.errorMsg}</div>
                      )}
                    </Td>
                    <Td>
                      {r.status === "SUCCESS" ? (
                        <Badge tone="ok">{d.success}</Badge>
                      ) : r.status === "RATE_LIMITED" ? (
                        <Badge tone="warn">{t.rateLimited}</Badge>
                      ) : (
                        <Badge tone="danger">{d.failed}</Badge>
                      )}
                    </Td>
                    <Td align="right" className="text-[13px] whitespace-nowrap text-slate-500">
                      {r.latencyMs != null ? `${r.latencyMs} ms` : "—"}
                    </Td>
                    <Td className="text-[13px] whitespace-nowrap text-slate-500">
                      {r.source === "TEST" ? t.srcTest : t.srcApi}
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </TableCard>
          )}
        </>
      ) : (
        <>
          <SectionHead title={t.opsTitle}>
            <a href="/api/export/logs?type=ops" className={btnCls("secondary")}>
              <Download className="h-4 w-4" />
              {t.exportExcel}
            </a>
          </SectionHead>
          {ops.length === 0 ? (
            <EmptyState icon={History} title={t.noOpsTitle} description={t.noOpsDesc} />
          ) : (
            <TableCard>
              <thead>
                <tr>
                  <Th>{d.colTime}</Th>
                  <Th>{t.colUser}</Th>
                  <Th>{t.colAction}</Th>
                  <Th>{t.colTarget}</Th>
                </tr>
              </thead>
              <tbody>
                {ops.map((o) => (
                  <Tr key={o.id}>
                    <Td className="text-[13px] whitespace-nowrap text-slate-500">{fmt(o.createdAt)}</Td>
                    <Td className="text-[13px] whitespace-nowrap text-slate-700">{o.userName ?? "—"}</Td>
                    <Td className="text-[13px] text-slate-700">{actionLabel(dict, locale, o.action)}</Td>
                    <Td className="text-[13px] text-slate-500">{o.target ?? "—"}</Td>
                  </Tr>
                ))}
              </tbody>
            </TableCard>
          )}
        </>
      )}
    </>
  );
}
