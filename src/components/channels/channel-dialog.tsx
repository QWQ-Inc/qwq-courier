"use client";

import { useActionState, useEffect, useState } from "react";
import { Search, Copy, Check, Loader2, Plus, Boxes } from "lucide-react";
import {
  createChannelAction,
  updateChannelAction,
  queryVolcTemplatesAction,
  importVolcTemplatesAction,
  type FormState,
  type VolcTemplateQuery,
} from "@/lib/actions/channels";
import { useI18n } from "../i18n-provider";
import { Modal, ModalFooter } from "../ui/modal";
import { Field, FormError, FormRow, FormSection, inputCls } from "../ui/field";
import { useFormValues } from "../ui/use-form-values";
import { Picker, PickedSummary } from "../ui/pick-card";
import { btnCls } from "../ui/button";
import { ProviderMark } from "../method-mark";
import { providerPickOptions } from "./method-options";
import { PROVIDERS, PROVIDER_FIELDS, pick, type MethodKey } from "@/lib/constants";
import type { Dictionary } from "@/lib/i18n/dictionaries";

type VolcTpl = NonNullable<VolcTemplateQuery["templates"]>[number];

type ChannelEdit = {
  id: string;
  provider: string;
  name: string;
  weight: number;
  rateLimitPerMin: number | null;
  priority?: number;
  receiptPath?: string;
  config: string;
};

function parseConfig(raw?: string): Record<string, string> {
  try {
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function ChannelDialog({
  open,
  onClose,
  groupId,
  method,
  edit,
}: {
  open: boolean;
  onClose: () => void;
  groupId: string;
  method: MethodKey;
  edit?: ChannelEdit;
}) {
  const { dict, locale } = useI18n();
  const c = dict.channels;
  const providers = PROVIDERS[method] ?? [];
  const [provider, setProvider] = useState(edit?.provider ?? providers[0]?.key ?? "");
  // 两步：① 长条卡片选服务商（只有一个服务商或编辑时跳过）② 表单
  const canPick = !edit && providers.length > 1;
  const [step, setStep] = useState<"pick" | "form">(canPick ? "pick" : "form");
  const [picked, setPicked] = useState(false);
  const { bind } = useFormValues({
    name: edit?.name ?? "",
    weight: String(edit?.weight ?? 1),
    rateLimitPerMin: edit?.rateLimitPerMin ? String(edit.rateLimitPerMin) : "",
    priority: String(edit?.priority ?? 0),
  });
  // 各服务商的参数值（受控，报错不丢）
  const [cfg, setCfg] = useState<Record<string, string>>(() => parseConfig(edit?.config));

  // 火山「二级模板（子模板）」查询状态
  const [vtLoading, setVtLoading] = useState(false);
  const [vtErr, setVtErr] = useState("");
  const [vtList, setVtList] = useState<VolcTpl[] | null>(null);
  const [copiedId, setCopiedId] = useState("");
  // 勾选导入
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [importing, setImporting] = useState(false);
  const [importMsg, setImportMsg] = useState("");

  function toggleSel(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function toggleAll() {
    const ids = (vtList ?? []).map((t) => t.templateId).filter(Boolean);
    setSelected((prev) => (prev.size === ids.length ? new Set() : new Set(ids)));
  }
  async function importSelected() {
    if (selected.size === 0) {
      setImportMsg(c.importNone);
      return;
    }
    setImporting(true);
    setImportMsg("");
    try {
      const items = (vtList ?? [])
        .filter((t) => selected.has(t.templateId))
        .map((t) => ({
          templateId: t.templateId,
          sign: t.sign,
          content: t.content,
          variables: t.variables,
        }));
      const r = await importVolcTemplatesAction(items, groupId);
      if (!r.ok) {
        setImportMsg(r.error || c.importNone);
      } else {
        setImportMsg(
          c.importDone
            .replace("{created}", String(r.created ?? 0))
            .replace("{skipped}", String(r.skipped ?? 0)),
        );
        setSelected(new Set());
      }
    } finally {
      setImporting(false);
    }
  }

  async function loadVolcTemplates() {
    setVtLoading(true);
    setVtErr("");
    try {
      const r = await queryVolcTemplatesAction({
        channelId: edit?.id,
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
        region: cfg.region,
      });
      if (!r.ok) {
        setVtErr(r.error || c.volcQueryFailed);
        setVtList(null);
      } else {
        setVtList(r.templates ?? []);
      }
    } catch {
      setVtErr(c.volcQueryFailed);
      setVtList(null);
    } finally {
      setVtLoading(false);
    }
  }

  async function copyId(id: string) {
    try {
      await navigator.clipboard.writeText(id);
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? "" : cur)), 1500);
    } catch {
      /* 剪贴板不可用时忽略 */
    }
  }

  const [state, formAction, pending] = useActionState<FormState, FormData>(
    edit ? updateChannelAction : createChannelAction,
    undefined,
  );

  useEffect(() => {
    if (state?.ok) onClose();
  }, [state?.ok, onClose]);

  const fields = PROVIDER_FIELDS[provider] ?? [];

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={edit ? `${c.editChannel} · ${edit.name}` : `${c.addChannel} · ${dict.methods[method] ?? method}`}
      icon={Boxes}
      size={step === "pick" ? "pick" : "lg"}
      onBack={step === "form" && canPick ? () => setStep("pick") : undefined}
    >
      {step === "pick" ? (
        <>
          <Picker
            title={c.pickProvider}
            options={providerPickOptions(method, dict, locale)}
            value={picked ? provider : undefined}
            onPick={(k) => {
              setProvider(k);
              setPicked(true);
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
          <input type="hidden" name="groupId" value={groupId} />
          <input type="hidden" name="provider" value={provider} />

          <PickedSummary
            icon={<ProviderMark provider={provider} method={method} size={20} />}
            name={pick(providers.find((p) => p.key === provider)?.label ?? { zh: provider, en: provider }, locale)}
            desc={dict.providerDesc[provider as keyof Dictionary["providerDesc"]]}
            onChange={canPick ? () => setStep("pick") : undefined}
          />

          <Field label={c.channelName}>
            <input name="name" {...bind("name")} placeholder={c.channelNamePlaceholder} className={inputCls} />
          </Field>

          <FormRow cols={3}>
            <Field label={c.weight} help={c.weightHelp}>
              <input name="weight" type="number" min={1} {...bind("weight")} className={inputCls} />
            </Field>

            <Field label={c.rateLimit} help={c.rateLimitHint}>
              <input
                name="rateLimitPerMin"
                type="number"
                min={1}
                {...bind("rateLimitPerMin")}
                className={inputCls}
              />
            </Field>

            <Field label={c.priority} help={c.priorityHelp}>
              <input name="priority" type="number" min={0} {...bind("priority")} className={inputCls} />
            </Field>
          </FormRow>

          {edit?.receiptPath && <ReceiptUrlField path={edit.receiptPath} label={c.receiptUrl} help={c.receiptUrlHelp} />}

          <FormSection title={c.credentials} />

          {fields.map((f) => {
            const label = pick(f.label, locale) + (f.required ? "" : ` (${c.optional})`);
            const name = `cfg_${f.key}`;
            const value = cfg[f.key] ?? "";
            const onChange = (
              e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
            ) => setCfg((prev) => ({ ...prev, [f.key]: e.target.value }));
            return (
              <Field key={f.key} label={label} help={f.help ? pick(f.help, locale) : undefined}>
                {f.type === "textarea" ? (
                  <textarea
                    name={name}
                    value={value}
                    onChange={onChange}
                    placeholder={f.placeholder}
                    rows={3}
                    className={inputCls}
                  />
                ) : (
                  <input
                    name={name}
                    type={f.type === "password" ? "password" : f.type === "number" ? "number" : "text"}
                    value={value}
                    onChange={onChange}
                    placeholder={f.placeholder}
                    className={inputCls}
                  />
                )}
              </Field>
            );
          })}

          {provider === "VOLC" && (
            <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs text-slate-500">{c.volcQueryHint}</div>
                <button
                  type="button"
                  onClick={loadVolcTemplates}
                  disabled={vtLoading || !cfg.accessKeyId}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-indigo-300 bg-card px-3 py-1.5 text-xs font-semibold text-indigo-600 hover:bg-indigo-50 disabled:opacity-50"
                >
                  {vtLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                  {vtLoading ? c.volcQuerying : c.volcQueryBtn}
                </button>
              </div>

              {vtErr && <p className="mt-2 text-xs text-red-600">{vtErr}</p>}

              {vtList && vtList.length === 0 && !vtErr && (
                <p className="mt-2 text-xs text-slate-400">{c.volcNoTemplates}</p>
              )}

              {vtList && vtList.length > 0 && (
                <div className="mt-2 max-h-64 space-y-2 overflow-y-auto">
                  {vtList.map((tpl) => (
                    <div key={tpl.secondTemplateId || tpl.templateId} className="rounded-lg border border-slate-200 bg-card p-2.5">
                      <div className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={selected.has(tpl.templateId)}
                          onChange={() => toggleSel(tpl.templateId)}
                          disabled={!tpl.templateId}
                          className="h-3.5 w-3.5 shrink-0 accent-indigo-600"
                        />
                        <span className="text-[11px] font-medium text-slate-500">{c.volcIdLabel}</span>
                        <button
                          type="button"
                          onClick={() => copyId(tpl.templateId)}
                          title={c.volcCopyId}
                          className="inline-flex items-center gap-1 rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100"
                        >
                          <code>{tpl.templateId}</code>
                          {copiedId === tpl.templateId ? (
                            <Check className="h-3 w-3 text-emerald-600" />
                          ) : (
                            <Copy className="h-3 w-3 text-indigo-400" />
                          )}
                        </button>
                        <span
                          className={`ml-auto rounded px-1.5 py-0.5 text-[11px] ${
                            tpl.approved ? "bg-emerald-50 text-emerald-600" : "bg-amber-50 text-amber-600"
                          }`}
                        >
                          {tpl.approved ? c.volcApproved : `${c.volcNotApproved}(${tpl.reviewStatus})`}
                        </span>
                      </div>
                      <p className="mt-1.5 line-clamp-2 text-xs text-slate-600">{tpl.content}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-400">
                        {tpl.sign && (
                          <span className="font-medium text-slate-500">
                            {c.volcSignLabel}
                            <code className="text-indigo-600">{tpl.sign}</code>
                          </span>
                        )}
                        {tpl.channelType && <span>{tpl.channelType}</span>}
                        {tpl.variables.length > 0 && <span>变量: {tpl.variables.join(", ")}</span>}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {vtList && vtList.length > 0 && (
                <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-2">
                  <button
                    type="button"
                    onClick={toggleAll}
                    className="rounded border border-slate-300 px-2 py-1 text-[11px] text-slate-600 hover:bg-card"
                  >
                    {c.importSelectAll}
                  </button>
                  <button
                    type="button"
                    onClick={importSelected}
                    disabled={importing || selected.size === 0}
                    className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-[11px] font-semibold text-on-primary hover:bg-indigo-700 disabled:opacity-50"
                  >
                    {importing ? <Loader2 className="h-3 w-3 animate-spin" /> : <Plus className="h-3 w-3" />}
                    {importing ? c.importing : `${c.importSelected}${selected.size ? ` (${selected.size})` : ""}`}
                  </button>
                  {importMsg && <span className="text-[11px] text-emerald-600">{importMsg}</span>}
                </div>
              )}
            </div>
          )}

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

/** 送达回执地址（只读 + 一键复制）：管理员复制到服务商控制台的「状态报告 / 回执推送」 */
function ReceiptUrlField({ path, label, help }: { path: string; label: string; help: string }) {
  const [copied, setCopied] = useState(false);
  const url = (typeof window !== "undefined" ? window.location.origin : "") + path;
  return (
    <Field label={label} help={help}>
      <div className="flex gap-2">
        <input readOnly value={url} onFocus={(e) => e.currentTarget.select()} className={`${inputCls} font-mono text-xs`} />
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard?.writeText(url).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
          className={btnCls("secondary")}
          aria-label={label}
        >
          {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
        </button>
      </div>
    </Field>
  );
}
