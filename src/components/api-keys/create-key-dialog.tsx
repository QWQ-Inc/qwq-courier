"use client";

import { useActionState, useEffect, useState } from "react";
import { createApiKeyAction, type KeyFormState } from "@/lib/actions/api-keys";
import { useI18n } from "../i18n-provider";
import { KeyRound } from "lucide-react";
import { Modal, ModalFooter } from "../ui/modal";
import { Field, FormError, inputCls } from "../ui/field";
import { SegmentedControl } from "../ui/segmented";
import { btnCls } from "../ui/button";
import { useFormValues } from "../ui/use-form-values";
import { METHOD_KEYS, type MethodKey } from "@/lib/constants";

export function CreateKeyDialog({
  open,
  onClose,
  onCreated,
  defaultRateLimit,
  canManageIam,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (key: string) => void;
  defaultRateLimit: number;
  canManageIam?: boolean;
}) {
  const { dict } = useI18n();
  const t = dict.apiKeys;
  const [type, setType] = useState<"TEST" | "PRODUCTION">("TEST");
  const [scopeType, setScopeType] = useState<"FULL" | "SCOPED">("FULL");
  const [scopes, setScopes] = useState<MethodKey[]>([]);
  const { bind } = useFormValues({ name: "", allowedIps: "", rateLimitPerMin: "" });

  const [state, action, pending] = useActionState<KeyFormState, FormData>(
    createApiKeyAction,
    undefined,
  );

  useEffect(() => {
    if (state?.ok && state.plainKey) {
      onCreated(state.plainKey);
      onClose();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.ok, state?.plainKey]);

  function toggleScope(m: MethodKey) {
    setScopes((prev) => (prev.includes(m) ? prev.filter((x) => x !== m) : [...prev, m]));
  }

  return (
    <Modal open={open} onClose={onClose} title={t.createKey} icon={KeyRound}>
      <form action={action} className="space-y-4">
        <Field label={t.keyName}>
          <input name="name" {...bind("name")} placeholder={t.keyNamePlaceholder} className={inputCls} />
        </Field>

        <Field label={t.type}>
          <SegmentedControl
            value={type}
            onChange={setType}
            ariaLabel={t.type}
            options={[
              { value: "TEST", label: dict.keyTypes.TEST },
              { value: "PRODUCTION", label: dict.keyTypes.PRODUCTION },
            ]}
          />
          <input type="hidden" name="type" value={type} />
        </Field>

        <Field label={t.scopeTypeLabel}>
          <SegmentedControl
            value={scopeType}
            onChange={setScopeType}
            ariaLabel={t.scopeTypeLabel}
            options={[
              { value: "FULL", label: t.scopeFull },
              { value: "SCOPED", label: t.scopeScoped },
            ]}
          />
          <input type="hidden" name="scopeType" value={scopeType} />
        </Field>

        {scopeType === "SCOPED" && (
          <div className="grid grid-cols-2 gap-2 rounded-lg border border-slate-100 bg-page p-3 sm:grid-cols-3">
            {METHOD_KEYS.map((m) => (
              <label key={m} className="flex items-center gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  name="scopes"
                  value={m}
                  checked={scopes.includes(m)}
                  onChange={() => toggleScope(m)}
                  className="h-4 w-4 rounded border-slate-300"
                />
                {dict.methods[m]}
              </label>
            ))}
          </div>
        )}

        {type === "PRODUCTION" && (
          <Field label={t.allowedIps} help={t.allowedIpsHint}>
            <textarea name="allowedIps" rows={2} {...bind("allowedIps")} placeholder="1.2.3.4" className={inputCls} />
          </Field>
        )}

        {type === "TEST" && (
          <Field label={t.rateLimit} help={t.rateLimitHint}>
            <input
              name="rateLimitPerMin"
              type="number"
              min={1}
              {...bind("rateLimitPerMin")}
              placeholder={String(defaultRateLimit)}
              className={inputCls}
            />
          </Field>
        )}

        {canManageIam && (
          <label className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
            <input type="checkbox" name="allowIam" className="mt-0.5 h-4 w-4 rounded border-amber-300" />
            <span>
              <span className="font-medium">{t.allowIam}</span>
              <span className="mt-0.5 block text-xs text-amber-600">{t.allowIamHint}</span>
            </span>
          </label>
        )}

        <FormError>{state?.error}</FormError>

        <ModalFooter>
          <button type="button" onClick={onClose} className={btnCls("secondary")}>
            {t.cancel}
          </button>
          <button type="submit" disabled={pending} className={btnCls("primary")}>
            {pending ? t.creating : t.create}
          </button>
        </ModalFooter>
      </form>
    </Modal>
  );
}
