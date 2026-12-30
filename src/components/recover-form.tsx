"use client";

import { useActionState } from "react";
import { LifeBuoy } from "lucide-react";
import { recoverWithCodeAction, type ActionState } from "@/lib/actions/auth";
import { useI18n } from "./i18n-provider";
import { useFormValues } from "./ui/use-form-values";

const inputCls =
  "w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 placeholder:text-slate-400";

export function RecoverForm() {
  const { dict } = useI18n();
  const t = dict.auth;
  const { bind } = useFormValues({ account: "", code: "", password: "" });
  const [state, action, pending] = useActionState<ActionState, FormData>(
    recoverWithCodeAction,
    undefined,
  );

  return (
    <div className="space-y-5">
      <form action={action} className="space-y-4">
        <div>
          <label className="mb-1.5 block text-sm font-medium text-slate-700">{t.account}</label>
          <input
            name="account"
            autoComplete="username"
            {...bind("account")}
            placeholder={t.accountPlaceholder}
            className={inputCls}
          />
        </div>
        <div>
          <label className="mb-1.5 block text-sm font-medium text-slate-700">{t.recoverCode}</label>
          <input
            name="code"
            {...bind("code")}
            placeholder={t.recoverCodePlaceholder}
            autoComplete="off"
            className={`${inputCls} font-mono tracking-wide`}
          />
        </div>
        <div>
          <label className="mb-1.5 block text-sm font-medium text-slate-700">{t.newPassword}</label>
          <input
            name="password"
            type="password"
            autoComplete="new-password"
            {...bind("password")}
            placeholder={t.passwordMinPlaceholder}
            className={inputCls}
          />
        </div>

        {state?.error && (
          <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{state.error}</p>
        )}

        <button
          type="submit"
          disabled={pending}
          className="flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-on-primary shadow-sm transition hover:bg-indigo-700 disabled:opacity-60"
        >
          <LifeBuoy className="h-4 w-4" />
          {pending ? t.recovering : t.recoverBtn}
        </button>
      </form>

      <a href="/login" className="block text-center text-sm text-slate-500 transition hover:text-slate-700">
        {t.backToLogin}
      </a>
    </div>
  );
}
