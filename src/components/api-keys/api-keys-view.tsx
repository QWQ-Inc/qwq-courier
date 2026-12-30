"use client";

import { useActionState, useState } from "react";
import {
  Plus,
  Trash2,
  KeyRound,
  AlertTriangle,
  Eye,
  EyeOff,
  Code,
  Plug,
  BookOpen,
} from "lucide-react";
import { useI18n } from "../i18n-provider";
import { CreateKeyDialog } from "./create-key-dialog";
import {
  deleteApiKeyAction,
  setApiKeyEnabledAction,
  setDefaultRateLimitAction,
  revealApiKeyAction,
  type RevealState,
} from "@/lib/actions/api-keys";
import { type MethodKey } from "@/lib/constants";
import { Tabs } from "../ui/tabs";
import { SectionHead } from "../ui/section-head";
import { EmptyState } from "../ui/empty-state";
import { TableCard, Th, Tr, Td } from "../ui/table";
import { Switch } from "../ui/switch";
import { Badge } from "../ui/badge";
import { CodeBlock, CodeSamples, CopyButton } from "../ui/code-samples";
import { btnCls, iconBtnCls } from "../ui/button";
import { inputCls } from "../ui/field";

export type KeyDTO = {
  id: string;
  name: string;
  type: string;
  keyPrefix: string;
  scopeType: string;
  canReveal: boolean;
  scopes: string;
  allowedIps: string;
  rateLimitPerMin: number | null;
  allowIam: boolean;
  connectClient: string | null;
  enabled: boolean;
  lastUsedAt: string | null;
  createdAt: string;
};

type Tab = "keys" | "docs" | "compat";

const DOCS_URL = "https://github.com/QWQ-Inc/qwq-courier/blob/master/API.md";

/** 接入说明里的代码示例（curl / Node.js / Python）。纯函数。 */
export function sendSamples(endpoint: string) {
  const body = `{"template":"order-paid","to":"13800000000","variables":{"orderNo":"SO20260101","amount":"199.00"}}`;
  return {
    curl: `curl -X POST ${endpoint} \\
  -H "Authorization: Bearer qwq_live_xxxxxxxx" \\
  -H "Content-Type: application/json" \\
  -d '${body}'`,
    node: `const res = await fetch("${endpoint}", {
  method: "POST",
  headers: {
    Authorization: \`Bearer \${process.env.QWQ_API_KEY}\`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    template: "order-paid",
    to: "13800000000",
    variables: { orderNo: "SO20260101", amount: "199.00" },
  }),
  signal: AbortSignal.timeout(10000),
});
const data = await res.json(); // { success, channelId, method, detail }`,
    python: `import os, requests

res = requests.post(
    "${endpoint}",
    headers={"Authorization": f"Bearer {os.environ['QWQ_API_KEY']}"},
    json={
        "template": "order-paid",
        "to": "13800000000",
        "variables": {"orderNo": "SO20260101", "amount": "199.00"},
    },
    timeout=10,
)
print(res.json())  # {"success": True, "channelId": ..., "method": "SMS", ...}`,
  };
}

const RESPONSE_SAMPLE = `{
  "success": true,
  "channelId": "cmr…",
  "method": "SMS",
  "detail": "…"
}`;

export function ApiKeysView({
  baseUrl,
  keys,
  defaultRateLimit,
  canManageIam,
}: {
  baseUrl: string;
  keys: KeyDTO[];
  defaultRateLimit: number;
  canManageIam: boolean;
}) {
  const { dict } = useI18n();
  const t = dict.apiKeys;
  const [tab, setTab] = useState<Tab>("keys");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [createdKey, setCreatedKey] = useState<string | null>(null);

  const endpoint = `${baseUrl}/api/v1/send`;
  const samples = sendSamples(endpoint);

  return (
    <div>
      <Tabs
        active={tab}
        onChange={(k) => setTab(k as Tab)}
        items={[
          { key: "keys", label: t.tabKeys, icon: KeyRound, count: keys.length },
          { key: "docs", label: t.tabDocs, icon: Code },
          { key: "compat", label: t.tabCompat, icon: Plug },
        ]}
      />

      {tab === "keys" && (
        <div className="space-y-6">
          {/* 新密钥横幅（只显示一次） */}
          {createdKey && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-4">
              <div className="flex items-center gap-2 text-amber-700">
                <AlertTriangle className="h-5 w-5" />
                <span className="font-semibold">{t.newKeyTitle}</span>
              </div>
              <p className="mt-1 text-sm text-amber-700">{t.newKeyWarn}</p>
              <div className="mt-3 flex items-center gap-2">
                <code className="flex-1 overflow-x-auto rounded-md bg-card px-3 py-2 font-mono text-sm text-slate-800">
                  {createdKey}
                </code>
                <CopyButton text={createdKey} />
              </div>
              <button
                type="button"
                onClick={() => setCreatedKey(null)}
                className="mt-2 text-xs text-amber-600 underline"
              >
                {dict.common.cancel}
              </button>
            </div>
          )}

          <div>
            <SectionHead title={t.keysTitle} hint={t.permsLocked}>
              <button onClick={() => setDialogOpen(true)} className={btnCls("primary")}>
                <Plus className="h-4 w-4" />
                {t.createKey}
              </button>
            </SectionHead>

            {keys.length === 0 ? (
              <EmptyState icon={KeyRound} title={t.noKeysTitle} description={t.noKeys}>
                <button onClick={() => setDialogOpen(true)} className={btnCls("primary", "sm")}>
                  <Plus className="h-3.5 w-3.5" />
                  {t.createKey}
                </button>
              </EmptyState>
            ) : (
              <TableCard>
                <thead>
                  <tr>
                    <Th>{t.colKey}</Th>
                    <Th>{t.colType}</Th>
                    <Th>{t.colScope}</Th>
                    <Th>{t.colLimit}</Th>
                    <Th>{t.colLastUsed}</Th>
                    <Th />
                  </tr>
                </thead>
                <tbody>
                  {keys.map((k) => (
                    <KeyRow key={k.id} k={k} defaultRateLimit={defaultRateLimit} />
                  ))}
                </tbody>
              </TableCard>
            )}
          </div>

          {/* 默认限速设置（设置页表单形态） */}
          <div className="rounded-xl border border-slate-100 bg-card p-5">
            <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">{t.defaultRateLimit}</h3>
                <p className="mt-0.5 text-[13px] text-slate-500">{t.defaultRateLimitHint}</p>
              </div>
              <form action={setDefaultRateLimitAction} className="flex items-center gap-2">
                <input
                  name="value"
                  type="number"
                  min={0}
                  defaultValue={defaultRateLimit}
                  className={`${inputCls} w-28`}
                />
                <span className="text-sm whitespace-nowrap text-slate-500">{t.perMin}</span>
                <button type="submit" className={btnCls("secondary")}>
                  {t.save}
                </button>
              </form>
            </div>
          </div>
        </div>
      )}

      {tab === "docs" && (
        <div>
          <SectionHead title={t.docsTitle}>
            <button type="button" onClick={() => setTab("keys")} className={btnCls("secondary", "sm")}>
              <KeyRound className="h-3.5 w-3.5" />
              {t.keysTitle}
            </button>
            <a href={DOCS_URL} target="_blank" rel="noreferrer" className={btnCls("secondary", "sm")}>
              <BookOpen className="h-3.5 w-3.5" />
              {t.fullDocs}
            </a>
          </SectionHead>
          <div className="rounded-xl border border-slate-100 bg-card p-4 sm:p-5">
            <p className="mb-4 text-[13px] leading-6 text-slate-600">{t.docsIntro}</p>

            <div className="mb-1.5 text-[12.5px] font-semibold text-slate-600">{t.baseUrlTitle}</div>
            <div className="mb-4 flex items-center gap-2">
              <code className="flex-1 overflow-x-auto rounded-md border border-slate-100 bg-code px-3 py-2 font-mono text-[13px] whitespace-nowrap text-slate-800">
                POST {endpoint}
              </code>
              <CopyButton text={endpoint} />
            </div>

            <div className="mb-1.5 text-[12.5px] font-semibold text-slate-600">{t.example}</div>
            <CodeSamples
              ariaLabel={t.example}
              samples={[
                { key: "curl", label: dict.ui.langCurl, code: samples.curl },
                { key: "node", label: dict.ui.langNode, code: samples.node },
                { key: "python", label: dict.ui.langPython, code: samples.python },
              ]}
            />

            <div className="mt-5 mb-1.5 text-[12.5px] font-semibold text-slate-600">{t.paramsTitle}</div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr>
                    <Th>{t.colParam}</Th>
                    <Th>{t.colDesc}</Th>
                  </tr>
                </thead>
                <tbody>
                  {(
                    [
                      ["group", t.pGroup],
                      ["template", t.pTemplate],
                      ["to", t.pTo],
                      ["content", t.pContent],
                      ["subject", t.pSubject],
                      ["templateCode", t.pTemplateCode],
                      ["variables", t.pVariables],
                    ] as const
                  ).map(([k, desc]) => (
                    <Tr key={k}>
                      <Td className="font-mono text-[13px] whitespace-nowrap text-slate-800">
                        <span translate="no">{k}</span>
                      </Td>
                      <Td className="text-[13px] text-slate-600">{desc}</Td>
                    </Tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="mt-5 mb-1.5 text-[12.5px] font-semibold text-slate-600">{t.responseTitle}</div>
            <CodeBlock code={RESPONSE_SAMPLE} />
            <p className="mt-3 text-xs leading-5 text-slate-400">{t.responseNote}</p>
          </div>
        </div>
      )}

      {tab === "compat" && (
        <div>
          <SectionHead title={t.compatTitle} />
          <div className="rounded-xl border border-slate-100 bg-card p-4 sm:p-5">
            <p className="mb-4 text-[13px] leading-6 text-slate-600">{t.compatHint}</p>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-sm">
                <tbody>
                  {[
                    { name: "Server酱", url: `${baseUrl}/api/compat/serverchan/<密钥>~<分组编号>.send` },
                    { name: "PushPlus", url: `${baseUrl}/api/compat/pushplus/send`, note: t.compatPushplusNote },
                    { name: "Bark", url: `${baseUrl}/api/compat/bark/<密钥>~<分组编号>` },
                    { name: "通用 / Generic", url: `${baseUrl}/api/compat/generic/<密钥>~<分组编号>` },
                  ].map((row) => (
                    <Tr key={row.name}>
                      <Td className="w-32 text-[13px] font-medium whitespace-nowrap text-slate-700">
                        {row.name}
                        {row.note && <div className="text-[11px] font-normal text-slate-400">{row.note}</div>}
                      </Td>
                      <Td>
                        <code className="block overflow-x-auto rounded-md border border-slate-100 bg-code px-3 py-1.5 font-mono text-xs whitespace-nowrap text-slate-700">
                          {row.url}
                        </code>
                      </Td>
                      <Td align="right" className="w-20">
                        <CopyButton text={row.url} />
                      </Td>
                    </Tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-700">{t.compatNote}</p>
          </div>
        </div>
      )}

      {dialogOpen && (
        <CreateKeyDialog
          open
          onClose={() => setDialogOpen(false)}
          onCreated={(key) => {
            setCreatedKey(key);
            setTab("keys");
          }}
          defaultRateLimit={defaultRateLimit}
          canManageIam={canManageIam}
        />
      )}
    </div>
  );
}

function KeyRow({ k, defaultRateLimit }: { k: KeyDTO; defaultRateLimit: number }) {
  const { dict, locale } = useI18n();
  const t = dict.apiKeys;
  const [revealState, revealAction, revealing] = useActionState<RevealState, FormData>(
    revealApiKeyAction,
    undefined,
  );
  const [hidden, setHidden] = useState(false);

  let scopes: string[] = [];
  let ips: string[] = [];
  try {
    scopes = JSON.parse(k.scopes || "[]");
  } catch {}
  try {
    ips = JSON.parse(k.allowedIps || "[]");
  } catch {}

  const scopeText =
    k.scopeType === "FULL"
      ? t.scopeAll
      : scopes.map((s) => dict.methods[s as MethodKey] ?? s).join("、");
  const isTest = k.type === "TEST";
  const limit = isTest
    ? `${k.rateLimitPerMin ?? defaultRateLimit} ${t.perMin}`
    : ips.length
      ? `IP: ${ips.join(", ")}`
      : t.noIpLimit;
  const lastUsed = k.lastUsedAt
    ? new Date(k.lastUsedAt).toLocaleString(locale === "zh" ? "zh-CN" : "en-US")
    : t.never;
  const shown = revealState?.key && !hidden;

  return (
    <>
      <Tr className={k.enabled ? "" : "opacity-70"}>
        <Td>
          <div className="flex flex-wrap items-center gap-1.5">
            <strong className="max-w-56 truncate font-semibold text-slate-900">{k.name}</strong>
            {k.allowIam && <Badge tone="warn">{t.allowIamBadge}</Badge>}
            {k.connectClient && (
              <Badge tone="info">
                {t.connectBadge}：{k.connectClient}
              </Badge>
            )}
          </div>
          <code className="mt-0.5 block font-mono text-xs text-slate-400">{k.keyPrefix}</code>
        </Td>
        <Td className="whitespace-nowrap">
          <Badge tone={isTest ? "neutral" : "primary"}>{isTest ? dict.keyTypes.TEST : dict.keyTypes.PRODUCTION}</Badge>
        </Td>
        <Td className="text-[13px] text-slate-600">{scopeText}</Td>
        <Td className="max-w-48 truncate text-[13px] text-slate-600">{limit}</Td>
        <Td className="text-[13px] whitespace-nowrap text-slate-500">{lastUsed}</Td>
        <Td align="right">
          <div className="flex items-center justify-end gap-1">
            {k.canReveal ? (
              shown ? (
                <button type="button" onClick={() => setHidden(true)} className={btnCls("ghost", "sm")}>
                  <EyeOff className="h-3.5 w-3.5" />
                  {t.hideKey}
                </button>
              ) : (
                <form action={revealAction} onSubmit={() => setHidden(false)}>
                  <input type="hidden" name="id" value={k.id} />
                  <button
                    type="submit"
                    disabled={revealing}
                    title={t.scopedViewHint}
                    className={btnCls("ghost", "sm")}
                  >
                    <Eye className="h-3.5 w-3.5" />
                    {t.viewKey}
                  </button>
                </form>
              )
            ) : (
              <span className="px-2 text-[11px] text-slate-400" title={t.onceOnlyHint}>
                <EyeOff className="inline h-3.5 w-3.5" />
              </span>
            )}
            <form action={setApiKeyEnabledAction} className="mx-1 flex">
              <input type="hidden" name="id" value={k.id} />
              <input type="hidden" name="enabled" value={(!k.enabled).toString()} />
              <Switch type="submit" size="sm" checked={k.enabled} title={k.enabled ? t.disable : t.enable} />
            </form>
            <form
              action={deleteApiKeyAction}
              onSubmit={(e) => {
                if (!confirm(t.confirmDelete)) e.preventDefault();
              }}
            >
              <input type="hidden" name="id" value={k.id} />
              <button type="submit" title={t.delete} className={iconBtnCls("danger")}>
                <Trash2 className="h-4 w-4" />
              </button>
            </form>
          </div>
        </Td>
      </Tr>
      {(shown || revealState?.error) && (
        <Tr className="bg-page hover:bg-page">
          <Td colSpan={6}>
            {shown && revealState?.key && (
              <div className="flex items-center gap-2">
                <code className="flex-1 overflow-x-auto rounded-md border border-slate-100 bg-card px-3 py-1.5 font-mono text-[13px] text-slate-800">
                  {revealState.key}
                </code>
                <CopyButton text={revealState.key} />
              </div>
            )}
            {revealState?.error && <p className="text-xs text-red-600">{revealState.error}</p>}
          </Td>
        </Tr>
      )}
    </>
  );
}
