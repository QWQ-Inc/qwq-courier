"use client";

import { useActionState, useEffect, useState } from "react";
import { FileText, AlertTriangle } from "lucide-react";
import {
  createTemplateAction,
  updateTemplateAction,
  type FormState,
} from "@/lib/actions/templates";
import { useI18n } from "../i18n-provider";
import { Modal, ModalFooter } from "../ui/modal";
import { Field, FormError, FormRow, inputCls, selectCls } from "../ui/field";
import { useFormValues } from "../ui/use-form-values";
import { btnCls } from "../ui/button";
import { METHOD_KEYS, type MethodKey } from "@/lib/constants";
import { extractTemplateVars, previewSegments } from "@/lib/template-vars";

export type GroupOpt = { id: string; name: string; method: string; code: string };
export type TemplateEdit = {
  id: string;
  code: string;
  name: string;
  method: string;
  groupId: string | null;
  subject: string | null;
  content: string;
  signName: string | null;
  providerTemplateId: string | null;
  variables: string;
};

/** 模板编辑：左边写内容，右边填示例变量、实时预览（StackEnigma 模板预览的布局） */
export function TemplateDialog({
  open,
  onClose,
  edit,
  groups,
  defaultMethod,
  allowedMethods,
}: {
  open: boolean;
  onClose: () => void;
  edit?: TemplateEdit;
  groups: GroupOpt[];
  defaultMethod: MethodKey;
  allowedMethods: string[] | null;
}) {
  const { dict } = useI18n();
  const t = dict.templates;
  const methodKeys = allowedMethods
    ? METHOD_KEYS.filter((m) => allowedMethods.includes(m))
    : METHOD_KEYS;

  const { values, setValues, bind } = useFormValues({
    code: edit?.code ?? "",
    name: edit?.name ?? "",
    method: edit?.method ?? defaultMethod,
    groupId: edit?.groupId ?? "",
    subject: edit?.subject ?? "",
    providerTemplateId: edit?.providerTemplateId ?? "",
    signName: edit?.signName ?? "",
    content: edit?.content ?? "",
  });
  // 示例变量：只用于预览，不提交
  const [sample, setSample] = useState<Record<string, string>>({});

  const [state, formAction, pending] = useActionState<FormState, FormData>(
    edit ? updateTemplateAction : createTemplateAction,
    undefined,
  );

  useEffect(() => {
    if (state?.ok) onClose();
  }, [state?.ok, onClose]);

  const groupOpts = groups.filter((g) => g.method === values.method);
  const detectedVars = extractTemplateVars(values.content);
  const isSms = values.method === "SMS";
  const isEmail = values.method === "EMAIL";
  const segments = previewSegments(values.content, sample);
  const missing = detectedVars.filter((v) => !sample[v]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={edit ? `${t.editTemplate} · ${edit.name}` : t.newTemplate}
      icon={FileText}
      size="xl"
    >
      <form action={formAction} className="space-y-4">
        {edit && <input type="hidden" name="id" value={edit.id} />}

        <FormRow cols={3}>
          <Field label={t.name}>
            <input name="name" {...bind("name")} placeholder={t.namePlaceholder} className={inputCls} />
          </Field>
          <Field label={t.code}>
            <input
              name="code"
              {...bind("code")}
              placeholder={t.codePlaceholder}
              className={`${inputCls} font-mono`}
            />
          </Field>
          <Field label={t.method}>
            <select
              name="method"
              value={values.method}
              onChange={(e) =>
                // 换分发方式时清掉不匹配的绑定分组
                setValues((v) => ({ ...v, method: e.target.value, groupId: "" }))
              }
              className={selectCls}
            >
              {methodKeys.map((m) => (
                <option key={m} value={m}>
                  {dict.methods[m]}
                </option>
              ))}
            </select>
          </Field>
        </FormRow>
        <p className="-mt-2 text-xs text-slate-400">{t.codeHelp}</p>

        <Field label={t.group}>
          <select name="groupId" {...bind("groupId")} className={selectCls}>
            <option value="">{t.groupAuto}</option>
            {groupOpts.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}（{g.code}）
              </option>
            ))}
          </select>
        </Field>

        <div className="grid gap-4 md:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          {/* 左：内容 */}
          <div className="min-w-0 space-y-4">
            {isEmail && (
              <Field label={t.subject}>
                <input name="subject" {...bind("subject")} className={inputCls} />
              </Field>
            )}
            <Field label={t.content}>
              <textarea
                name="content"
                rows={isEmail ? 7 : 9}
                {...bind("content")}
                placeholder={t.contentPlaceholder}
                className={`${inputCls} font-mono leading-5`}
              />
            </Field>
            {isSms && (
              <FormRow>
                <Field label={t.providerTemplateId} help={t.providerTemplateIdHelp}>
                  <input
                    name="providerTemplateId"
                    {...bind("providerTemplateId")}
                    className={`${inputCls} font-mono`}
                  />
                </Field>
                <Field label={t.signName} help={t.signNameHelp}>
                  <input name="signName" {...bind("signName")} className={inputCls} />
                </Field>
              </FormRow>
            )}
          </div>

          {/* 右：示例变量 + 预览 */}
          <div className="min-w-0 self-start rounded-lg border border-slate-100 bg-page p-3">
            <div className="mb-1 text-[12.5px] font-semibold text-slate-600">{t.sampleVars}</div>
            <p className="mb-2 text-[11.5px] leading-4 text-slate-400">{t.sampleVarsHint}</p>
            {detectedVars.length === 0 ? (
              <p className="text-xs text-slate-400">{t.sampleVarsNone}</p>
            ) : (
              <div className="space-y-1.5">
                {detectedVars.map((v) => (
                  <label key={v} className="grid grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] items-center gap-2">
                    <span className="truncate font-mono text-xs text-slate-600" translate="no">
                      {v}
                    </span>
                    <input
                      value={sample[v] ?? ""}
                      onChange={(e) => setSample((s) => ({ ...s, [v]: e.target.value }))}
                      className="h-[30px] w-full rounded-md border border-slate-300 bg-card px-2 text-[13px] text-slate-900 outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-300"
                    />
                  </label>
                ))}
              </div>
            )}

            <div className="mt-3 mb-1.5 text-[12.5px] font-semibold text-slate-600">
              {t.preview} · {dict.methods[values.method as MethodKey] ?? values.method}
            </div>
            <div className="min-h-16 rounded-md border border-slate-100 bg-card px-3 py-2.5 text-[13px] leading-5 break-words whitespace-pre-wrap text-slate-800">
              {isEmail && values.subject && (
                <div className="mb-1 font-semibold" title={t.previewSubjectNote}>
                  {values.subject}
                </div>
              )}
              {values.content ? (
                segments.map((s, i) =>
                  s.kind === "text" ? (
                    <span key={i}>{s.text}</span>
                  ) : s.kind === "value" ? (
                    <span key={i} className="font-medium text-slate-900">
                      {s.text}
                    </span>
                  ) : (
                    <span key={i} className="rounded bg-amber-50 px-0.5 font-mono text-[12px] text-amber-700">
                      {s.text}
                    </span>
                  ),
                )
              ) : (
                <span className="text-slate-400">{t.previewEmpty}</span>
              )}
            </div>
            {missing.length > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-1 text-xs text-amber-700">
                <AlertTriangle className="h-3.5 w-3.5" />
                {t.missingSample}
                <span className="font-mono" translate="no">
                  {missing.join(", ")}
                </span>
              </div>
            )}
          </div>
        </div>

        <FormError>{state?.error}</FormError>

        <ModalFooter>
          <button type="button" onClick={onClose} className={btnCls("secondary")}>
            {t.cancel}
          </button>
          <button type="submit" disabled={pending} className={btnCls("primary")}>
            {pending ? t.saving : edit ? t.save : t.create}
          </button>
        </ModalFooter>
      </form>
    </Modal>
  );
}
