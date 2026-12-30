"use client";

import { ShieldCheck, Copy } from "lucide-react";
import { dismissRecoveryAction } from "@/lib/actions/auth";
import { useI18n } from "./i18n-provider";

export function RecoveryCodes({ codes }: { codes: string[] }) {
  const { dict } = useI18n();
  const t = dict.auth;

  const copyAll = () => {
    navigator.clipboard?.writeText(codes.join("\n")).catch(() => {});
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-emerald-600">
        <ShieldCheck className="h-5 w-5" />
        <span className="text-sm font-semibold">{t.recoveryReady}</span>
      </div>
      <p className="text-sm leading-relaxed text-slate-600">{t.recoveryHint}</p>
      <div className="grid grid-cols-2 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-sm text-slate-800">
        {codes.map((c) => (
          <div key={c} className="select-all rounded bg-white px-2 py-1 text-center tracking-wide shadow-sm">
            {c}
          </div>
        ))}
      </div>
      <button
        type="button"
        onClick={copyAll}
        className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
      >
        <Copy className="h-4 w-4" />
        {t.recoveryCopy}
      </button>
      <form action={dismissRecoveryAction}>
        <button
          type="submit"
          className="flex w-full items-center justify-center rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-on-primary shadow-sm transition hover:bg-indigo-700"
        >
          {t.recoveryEnter}
        </button>
      </form>
    </div>
  );
}
