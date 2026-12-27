import { Download } from "lucide-react";
import { prisma } from "@/lib/db";
import { getI18n } from "@/lib/i18n/server";
import { requireFeature } from "@/lib/auth";
import { allowedMethods } from "@/lib/permissions";
import { PageHeader } from "@/components/page-header";
import { FaxConsole } from "@/components/fax/fax-console";

export default async function FaxPage() {
  const user = await requireFeature("fax");
  const { locale, dict } = await getI18n();
  const p = dict.pages.fax;
  const t = dict.fax;

  // 无 FAX 分发权限的子账号：只读（不给发送表单）
  const allowed = allowedMethods(user);
  const canSend = allowed === null || allowed.includes("FAX");

  const [groups, jobs] = await Promise.all([
    prisma.channelGroup.findMany({ where: { method: "FAX" }, orderBy: { createdAt: "asc" } }),
    prisma.faxJob.findMany({ orderBy: { createdAt: "desc" }, take: 30 }),
  ]);
  const groupOpts = groups.map((g) => ({ code: g.code, name: g.name }));

  const fmt = (d: Date) => d.toLocaleString(locale === "zh" ? "zh-CN" : "en-US");
  const statusLabel = (s: string) => (t as Record<string, string>)[`status${s}`] ?? s;

  return (
    <>
      <PageHeader title={p.title} description={p.desc} />
      <div className="space-y-6">
        {canSend && <FaxConsole groups={groupOpts} />}

        <div className="overflow-hidden rounded-xl border border-slate-200 bg-card">
          <div className="border-b border-slate-200 px-5 py-3 text-sm font-semibold text-slate-700">
            {t.recordsTitle}
          </div>
          {jobs.length === 0 ? (
            <p className="px-5 py-8 text-center text-sm text-slate-400">{t.noRecords}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-100 text-left text-xs text-slate-400">
                    <th className="px-5 py-2 font-medium">{t.colDirection}</th>
                    <th className="px-5 py-2 font-medium">{t.colStatus}</th>
                    <th className="px-5 py-2 font-medium">{t.colPeer}</th>
                    <th className="px-5 py-2 font-medium">{t.colPages}</th>
                    <th className="px-5 py-2 font-medium">{t.colTime}</th>
                    <th className="px-5 py-2 font-medium">{t.colMedia}</th>
                  </tr>
                </thead>
                <tbody>
                  {jobs.map((j) => (
                    <tr key={j.id} className="border-b border-slate-50 text-slate-600">
                      <td className="px-5 py-2">{j.direction === "INBOUND" ? t.inbound : t.outbound}</td>
                      <td className="px-5 py-2">{statusLabel(j.status)}</td>
                      <td className="px-5 py-2">
                        {j.direction === "INBOUND" ? (j.fromNumber ?? "-") : (j.toNumber ?? "-")}
                      </td>
                      <td className="px-5 py-2">{j.pages ?? "-"}</td>
                      <td className="px-5 py-2 text-xs text-slate-400">{fmt(j.createdAt)}</td>
                      <td className="px-5 py-2">
                        {j.mediaPath ? (
                          <a
                            href={`/api/v1/fax/${j.id}/media`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-indigo-600 hover:underline"
                          >
                            <Download className="h-3.5 w-3.5" />
                            {t.download}
                          </a>
                        ) : (
                          "-"
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
