"use client";

import { useActionState } from "react";
import { createTenantAction, type TenantFormState } from "@/lib/actions/tenants";

export function CreateTenantForm({
  labels,
}: {
  labels: { title: string; name: string; externalRef: string; create: string };
}) {
  const [state, action, pending] = useActionState<TenantFormState, FormData>(createTenantAction, undefined);
  const input =
    "w-full rounded-lg border border-slate-300 bg-card px-3 py-1.5 text-sm outline-none focus:border-indigo-500";
  return (
    <form action={action} className="rounded-xl border border-slate-200 bg-card p-5">
      <h2 className="mb-3 text-sm font-semibold text-slate-900">{labels.title}</h2>
      <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <label className="text-xs text-slate-500">
          {labels.name}
          <input name="name" required maxLength={120} className={`mt-1 ${input}`} />
        </label>
        <label className="text-xs text-slate-500">
          {labels.externalRef}
          <input name="externalRef" maxLength={200} className={`mt-1 ${input}`} />
        </label>
        <button
          type="submit"
          disabled={pending}
          className="rounded-lg bg-indigo-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
        >
          {labels.create}
        </button>
      </div>
      {state?.error && <p className="mt-2 text-sm text-red-600">{state.error}</p>}
    </form>
  );
}
