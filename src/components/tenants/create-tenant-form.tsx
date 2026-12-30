"use client";

import { useActionState } from "react";
import { Plus } from "lucide-react";
import { createTenantAction, type TenantFormState } from "@/lib/actions/tenants";
import { SectionHead } from "@/components/ui/section-head";
import { Field, FormError, inputCls } from "@/components/ui/field";
import { btnCls } from "@/components/ui/button";

export function CreateTenantForm({
  labels,
}: {
  labels: { title: string; name: string; externalRef: string; create: string };
}) {
  const [state, action, pending] = useActionState<TenantFormState, FormData>(createTenantAction, undefined);
  return (
    <form action={action} className="glass rounded-xl px-5 py-4">
      <SectionHead title={labels.title} />
      <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <Field label={labels.name}>
          <input name="name" required maxLength={120} className={inputCls} />
        </Field>
        <Field label={labels.externalRef}>
          <input name="externalRef" maxLength={200} className={`${inputCls} font-mono`} />
        </Field>
        <button type="submit" disabled={pending} className={btnCls("primary")}>
          <Plus className="h-4 w-4" />
          {labels.create}
        </button>
      </div>
      {state?.error && (
        <div className="mt-3">
          <FormError>{state.error}</FormError>
        </div>
      )}
    </form>
  );
}
