"use client";

import { useActionState } from "react";
import { Printer, CheckCircle2, XCircle } from "lucide-react";
import { useI18n } from "../i18n-provider";
import { Field, inputCls, selectCls } from "../ui/field";
import { sendFaxAction, type FaxActionResult } from "@/lib/actions/fax";

export function FaxConsole({ groups }: { groups: { code: string; name: string }[] }) {
  const { dict } = useI18n();
  const t = dict.fax;
  const [state, action, pending] = useActionState<FaxActionResult, FormData>(sendFaxAction, undefined);

  if (groups.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-slate-300 bg-card p-8 text-center text-sm text-slate-400">
        {t.noGroups}
      </div>
    );
  }

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <form action={action} className="space-y-4 rounded-xl border border-slate-200 bg-card p-5">
        <div className="text-sm font-semibold text-slate-700">{t.sendTitle}</div>
        <Field label={t.group}>
          <select name="group" defaultValue={groups[0].code} className={selectCls}>
            {groups.map((g) => (
              <option key={g.code} value={g.code}>
                {g.name}（{g.code}）
              </option>
            ))}
          </select>
        </Field>
        <Field label={t.to}>
          <input name="to" placeholder={t.toPlaceholder} className={inputCls} />
        </Field>
        <Field label={t.file}>
          <input type="file" name="file" accept="application/pdf,image/*" className={inputCls} />
        </Field>
        <button
          type="submit"
          disabled={pending}
          className="flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-on-primary hover:bg-indigo-700 disabled:opacity-60"
        >
          <Printer className="h-4 w-4" />
          {pending ? t.sending : t.send}
        </button>
      </form>

      <div>
        {state ? (
          <div
            className={`rounded-xl border p-5 ${
              state.ok ? "border-emerald-200 bg-emerald-50" : "border-red-200 bg-red-50"
            }`}
          >
            <div className="flex items-center gap-2">
              {state.ok ? (
                <CheckCircle2 className="h-5 w-5 text-emerald-500" />
              ) : (
                <XCircle className="h-5 w-5 text-red-500" />
              )}
              <span className={`font-semibold ${state.ok ? "text-emerald-700" : "text-red-700"}`}>
                {state.ok ? `${t.sendOk}${state.jobId ?? ""}` : t.sendFail}
              </span>
            </div>
            {!state.ok && state.error && <p className="mt-1 text-sm text-red-600">{state.error}</p>}
            {state.ok && state.status && (
              <p className="mt-2 text-sm text-slate-600">
                {t.colStatus}: {state.status}
              </p>
            )}
          </div>
        ) : (
          <div className="flex h-full items-center justify-center rounded-xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-400">
            {t.sendTitle}
          </div>
        )}
      </div>
    </div>
  );
}
