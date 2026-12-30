"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { useI18n } from "../i18n-provider";
import { SegmentedControl } from "./segmented";

// 代码示例（StackEnigma 接入说明）：curl / Node.js / Python 分段切换 + 等宽代码块 + 复制。

export function CopyButton({ text, className = "" }: { text: string; className?: string }) {
  const { dict } = useI18n();
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        navigator.clipboard?.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
      className={`inline-flex h-7 items-center gap-1 rounded-md bg-raised px-2 text-xs font-medium text-slate-600 shadow-raised ring-1 ring-slate-200 hover:bg-slate-50 ${className}`}
    >
      {done ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
      {done ? dict.ui.copied : dict.ui.copy}
    </button>
  );
}

export function CodeBlock({ code, className = "" }: { code: string; className?: string }) {
  return (
    <div className={`group relative ${className}`}>
      <pre
        translate="no"
        className="overflow-x-auto rounded-md border border-slate-100 bg-code p-3 pr-20 font-mono text-xs leading-[18px] whitespace-pre text-slate-800"
      >
        {code}
      </pre>
      <CopyButton text={code} className="absolute top-2 right-2" />
    </div>
  );
}

export type CodeSample = { key: string; label: string; code: string };

export function CodeSamples({ samples, ariaLabel }: { samples: CodeSample[]; ariaLabel?: string }) {
  const [lang, setLang] = useState(samples[0]?.key ?? "");
  const cur = samples.find((s) => s.key === lang) ?? samples[0];
  return (
    <div>
      <SegmentedControl
        value={lang}
        onChange={setLang}
        ariaLabel={ariaLabel}
        className="mb-2"
        options={samples.map((s) => ({ value: s.key, label: s.label }))}
      />
      {cur && <CodeBlock code={cur.code} />}
    </div>
  );
}
