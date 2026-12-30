"use client";

import { Phone, Info } from "lucide-react";
import { useI18n } from "../i18n-provider";
import { Field, inputCls, selectCls } from "../ui/field";

// B1 占位：拨号盘 UI + 「软电话 B2 上线」提示。
// B2 将接 JsSIP：fetch('/api/voice/grant') 取 iceServers/SIP 凭证 → JsSIP.UA over WSS → 真正拨打/接听。
export function VoicePhone({ groups }: { groups: { code: string; name: string }[] }) {
  const { dict } = useI18n();
  const t = dict.voice;

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="space-y-4 rounded-xl border border-slate-200 bg-card p-5">
        <div className="text-sm font-semibold text-slate-700">{t.phoneTitle}</div>
        <Field label={dict.fax.group}>
          <select className={selectCls} disabled defaultValue={groups[0]?.code ?? ""}>
            {groups.length === 0 ? (
              <option value="">—</option>
            ) : (
              groups.map((g) => (
                <option key={g.code} value={g.code}>
                  {g.name}（{g.code}）
                </option>
              ))
            )}
          </select>
        </Field>
        <Field label={t.callee}>
          <input className={inputCls} placeholder={t.calleePlaceholder} disabled />
        </Field>
        <button
          type="button"
          disabled
          className="flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-on-primary opacity-50"
        >
          <Phone className="h-4 w-4" />
          {t.call}
        </button>
      </div>

      <div className="flex h-full items-start gap-3 rounded-xl border border-dashed border-slate-300 bg-card p-5 text-sm text-slate-500">
        <Info className="mt-0.5 h-5 w-5 shrink-0 text-indigo-400" />
        <p>{t.phoneSoon}</p>
      </div>
    </div>
  );
}
