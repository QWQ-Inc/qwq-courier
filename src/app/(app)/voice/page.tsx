import { Download } from "lucide-react";
import { prisma } from "@/lib/db";
import { getI18n } from "@/lib/i18n/server";
import { requireFeature } from "@/lib/auth";
import { allowedMethods } from "@/lib/permissions";
import { PageHeader } from "@/components/page-header";
import { VoicePhone } from "@/components/voice/voice-phone";

export default async function VoicePage() {
  const user = await requireFeature("voice");
  const { locale, dict } = await getI18n();
  const p = dict.pages.voice;
  const t = dict.voice;

  // 无 VOICE 权限的子账号：只读（不给软电话）
  const allowed = allowedMethods(user);
  const canCall = allowed === null || allowed.includes("VOICE");

  const [groups, calls] = await Promise.all([
    prisma.channelGroup.findMany({ where: { method: "VOICE" }, orderBy: { createdAt: "asc" } }),
    prisma.voiceCall.findMany({ orderBy: { createdAt: "desc" }, take: 30 }),
  ]);
  const groupOpts = groups.map((g) => ({ code: g.code, name: g.name }));

  const fmt = (d: Date) => d.toLocaleString(locale === "zh" ? "zh-CN" : "en-US");
  const statusLabel = (s: string) => (t as Record<string, string>)[`status${s}`] ?? s;
  const dur = (s: number | null) => {
    if (s == null) return "-";
    const m = Math.floor(s / 60);
    const ss = String(s % 60).padStart(2, "0");
    return `${m}:${ss}`;
  };

  return (
    <>
      <PageHeader title={p.title} description={p.desc} />
      <div className="space-y-6">
        {canCall && <VoicePhone groups={groupOpts} />}

        <div className="overflow-hidden rounded-xl border border-slate-200 bg-card">
          <div className="border-b border-slate-200 px-5 py-3 text-sm font-semibold text-slate-700">
            {t.recordsTitle}
          </div>
          {calls.length === 0 ? (
            <p className="px-5 py-8 text-center text-sm text-slate-400">{t.noRecords}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-100 text-left text-xs text-slate-400">
                    <th className="px-5 py-2 font-medium">{t.colDirection}</th>
                    <th className="px-5 py-2 font-medium">{t.colStatus}</th>
                    <th className="px-5 py-2 font-medium">{t.colPeer}</th>
                    <th className="px-5 py-2 font-medium">{t.colDuration}</th>
                    <th className="px-5 py-2 font-medium">{t.colTime}</th>
                    <th className="px-5 py-2 font-medium">{t.colRecording}</th>
                  </tr>
                </thead>
                <tbody>
                  {calls.map((c) => (
                    <tr key={c.id} className="border-b border-slate-50 text-slate-600">
                      <td className="px-5 py-2">{c.direction === "INBOUND" ? t.inbound : t.outbound}</td>
                      <td className="px-5 py-2">{statusLabel(c.status)}</td>
                      <td className="px-5 py-2">
                        {c.direction === "INBOUND" ? (c.fromNumber ?? "-") : (c.toNumber ?? "-")}
                      </td>
                      <td className="px-5 py-2">{dur(c.durationSec)}</td>
                      <td className="px-5 py-2 text-xs text-slate-400">{fmt(c.createdAt)}</td>
                      <td className="px-5 py-2">
                        {c.recordingPath ? (
                          <a
                            href={`/api/v1/voice/${c.id}/recording`}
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
