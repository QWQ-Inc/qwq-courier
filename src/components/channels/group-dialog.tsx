"use client";

import { useActionState, useEffect, useState } from "react";
import { Layers } from "lucide-react";
import { createGroupAction, updateGroupAction, type FormState } from "@/lib/actions/channels";
import { useI18n } from "../i18n-provider";
import { Modal, ModalFooter } from "../ui/modal";
import { Field, FormError, FormRow, inputCls } from "../ui/field";
import { useFormValues } from "../ui/use-form-values";
import { Picker, PickedSummary } from "../ui/pick-card";
import { SegmentedControl } from "../ui/segmented";
import { btnCls } from "../ui/button";
import { MethodMark } from "../method-mark";
import { methodPickOptions } from "./method-options";
import { METHOD_KEYS, STRATEGY_KEYS, type MethodKey, type StrategyKey } from "@/lib/constants";

type GroupEdit = {
  id: string;
  method: string;
  name: string;
  code: string;
  strategy: string;
};

/**
 * 新建 / 编辑分组。新建是两步：① 长条卡片选分发方式 ② 填名称、编号与策略；
 * 编辑时分发方式不可改，直接进表单。
 */
export function GroupDialog({
  open,
  onClose,
  edit,
  defaultMethod,
  presetMethod,
  allowedMethods,
}: {
  open: boolean;
  onClose: () => void;
  edit?: GroupEdit;
  defaultMethod: MethodKey;
  /** 当前筛选的方式：第一步里预先高亮 */
  presetMethod?: MethodKey;
  allowedMethods: string[] | null;
}) {
  const { dict } = useI18n();
  const c = dict.channels;
  const methodKeys = allowedMethods
    ? METHOD_KEYS.filter((m) => allowedMethods.includes(m))
    : METHOD_KEYS;
  const canPick = !edit && methodKeys.length > 1;
  const [step, setStep] = useState<"pick" | "form">(canPick ? "pick" : "form");

  const { values, setValues, bind } = useFormValues({
    method: edit?.method ?? presetMethod ?? defaultMethod,
    name: edit?.name ?? "",
    code: edit?.code ?? "",
    strategy: edit?.strategy ?? "ROUND_ROBIN",
  });

  const [state, formAction, pending] = useActionState<FormState, FormData>(
    edit ? updateGroupAction : createGroupAction,
    undefined,
  );

  useEffect(() => {
    if (state?.ok) onClose();
  }, [state?.ok, onClose]);

  const method = values.method as MethodKey;
  const strategy = values.strategy as StrategyKey;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={edit ? `${c.editGroup} · ${edit.name}` : c.newGroup}
      icon={Layers}
      size={step === "pick" ? "pick" : "md"}
      onBack={step === "form" && canPick ? () => setStep("pick") : undefined}
    >
      {step === "pick" ? (
        <>
          <Picker
            title={c.pickMethod}
            searchPlaceholder={c.searchMethod}
            options={methodPickOptions(methodKeys, dict)}
            value={presetMethod}
            onPick={(m) => {
              setValues((v) => ({ ...v, method: m }));
              setStep("form");
            }}
          />
          <ModalFooter>
            <button type="button" onClick={onClose} className={btnCls("secondary")}>
              {c.cancel}
            </button>
          </ModalFooter>
        </>
      ) : (
        <form action={formAction} className="space-y-4">
          {edit && <input type="hidden" name="id" value={edit.id} />}
          <input type="hidden" name="method" value={method} />
          <input type="hidden" name="strategy" value={strategy} />

          <PickedSummary
            icon={<MethodMark method={method} size={20} />}
            name={dict.methods[method] ?? method}
            desc={dict.methodDesc[method]}
            onChange={canPick ? () => setStep("pick") : undefined}
          />

          <FormRow>
            <Field label={c.groupName}>
              <input
                name="name"
                {...bind("name")}
                placeholder={c.groupNamePlaceholder}
                className={inputCls}
                autoFocus={!edit}
              />
            </Field>
            <Field label={c.groupCode}>
              <input
                name="code"
                {...bind("code")}
                placeholder={c.groupCodePlaceholder}
                className={`${inputCls} font-mono`}
              />
            </Field>
          </FormRow>
          <p className="-mt-2 text-xs text-slate-400">{c.groupCodeHelp}</p>

          <Field label={c.strategy} help={dict.strategyDesc[strategy]}>
            <SegmentedControl
              value={strategy}
              onChange={(s) => setValues((v) => ({ ...v, strategy: s }))}
              ariaLabel={c.strategy}
              options={STRATEGY_KEYS.map((s) => ({ value: s, label: dict.strategies[s] }))}
            />
          </Field>

          <FormError>{state?.error}</FormError>

          <ModalFooter>
            <button type="button" onClick={onClose} className={btnCls("secondary")}>
              {c.cancel}
            </button>
            <button type="submit" disabled={pending} className={btnCls("primary")}>
              {pending ? c.saving : edit ? c.save : c.create}
            </button>
          </ModalFooter>
        </form>
      )}
    </Modal>
  );
}
