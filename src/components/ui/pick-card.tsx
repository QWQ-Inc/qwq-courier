"use client";

import { useMemo, useState } from "react";
import { Check, ChevronRight, Search } from "lucide-react";
import { useI18n } from "../i18n-provider";

// 「长条卡片」选择器（StackEnigma .np-pick）：三个一行，图标 + 标题 + 一行说明，
// 悬停描边变色、右侧箭头右移；选中时描边 + 浅底 + 外圈光晕。
// 典型用法是两步弹窗的第一步：先选「类型 / 服务商」，再进表单。

export function PickIcon({
  children,
  on,
  size = "md",
}: {
  children: React.ReactNode;
  on?: boolean;
  size?: "sm" | "md";
}) {
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden text-slate-800 shadow-[inset_0_1px_0_0_var(--glass-hi),var(--sh-sm)] ${
        size === "sm" ? "h-7 w-7 rounded-md" : "h-9 w-9 rounded-lg"
      } ${on ? "bg-pick-ic-on" : "bg-raised"}`}
    >
      {children}
    </span>
  );
}

export function PickCard({
  icon,
  title,
  desc,
  badge,
  selected,
  disabled,
  tip,
  onClick,
  trailing = "chevron",
}: {
  icon?: React.ReactNode;
  title: React.ReactNode;
  desc?: React.ReactNode;
  badge?: React.ReactNode;
  selected?: boolean;
  disabled?: boolean;
  tip?: string;
  onClick?: () => void;
  trailing?: "chevron" | "radio" | "none";
}) {
  // 选中：2px 品牌色实线描边 + 浅品牌底 + 右侧对勾；悬停：描边加深 + 轻微抬起。
  // 选中时边框多 1px，内边距少 1px，保持尺寸不跳。
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={tip}
      aria-pressed={selected}
      className={`group flex min-h-[76px] w-full items-center gap-3.5 rounded-xl px-[18px] py-4 text-left backdrop-blur-md transition-[box-shadow,background-color,translate] duration-150 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-pick-ring disabled:cursor-not-allowed disabled:shadow-none motion-reduce:transition-none ${
        selected
          ? "bg-[linear-gradient(135deg,var(--pick-on-from),var(--pick-on-to))] shadow-glow"
          : "bg-raised shadow-[inset_0_1px_0_0_var(--glass-hi),var(--sh-soft)] enabled:hover:-translate-y-px enabled:hover:bg-pick-hover enabled:hover:shadow-lift motion-reduce:enabled:hover:translate-y-0"
      }`}
    >
      {icon && <PickIcon on={selected}>{icon}</PickIcon>}
      <span className={`flex min-w-0 flex-1 flex-col gap-[3px] ${disabled ? "opacity-60" : ""}`}>
        <span className="flex min-w-0 items-center gap-2">
          <strong className="min-w-0 truncate text-sm font-semibold text-slate-900">{title}</strong>
          {badge && <span className="shrink-0">{badge}</span>}
        </span>
        {desc && <span className="truncate text-[12.5px] text-slate-500">{desc}</span>}
      </span>
      {selected && trailing !== "none" ? (
        <span
          aria-hidden
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-on-primary"
        >
          <Check className="h-3.5 w-3.5" strokeWidth={3} />
        </span>
      ) : trailing === "chevron" ? (
        <ChevronRight className="h-4 w-4 shrink-0 text-slate-500 transition-[transform,color] group-enabled:group-hover:translate-x-[3px] group-enabled:group-hover:text-indigo-600 motion-reduce:transform-none" />
      ) : trailing === "radio" ? (
        <span
          aria-hidden
          className="h-5 w-5 shrink-0 rounded-full bg-field shadow-[inset_0_0_0_1.5px_var(--border-strong)] group-enabled:group-hover:shadow-[inset_0_0_0_1.5px_var(--primary)]"
        />
      ) : null}
    </button>
  );
}

/** 长条卡片网格：宽屏三个一行，窄屏两个 / 一个 */
export function PickGrid({ cols = 3, children }: { cols?: 1 | 2 | 3; children: React.ReactNode }) {
  const responsive = cols === 3 ? "sm:grid-cols-2 lg:grid-cols-3" : cols === 2 ? "sm:grid-cols-2" : "";
  return (
    <div className={`grid grid-cols-1 gap-3 ${responsive}`}>
      {children}
    </div>
  );
}

export type PickOption = {
  key: string;
  name: string;
  desc?: string;
  icon?: React.ReactNode;
  badge?: React.ReactNode;
  /** 分区名（同名的放在一起，按出现顺序） */
  section?: string;
  disabled?: boolean;
  tip?: string;
  /** 额外参与搜索的词 */
  keywords?: string;
};

/**
 * 选择步骤：标题 + （选项多时）搜索框 + 分区的长条卡片。
 * 选中即回调 onPick，由外层切到第二步表单。
 */
export function Picker({
  title,
  options,
  value,
  onPick,
  searchPlaceholder,
  searchThreshold = 7,
}: {
  title: string;
  options: PickOption[];
  value?: string;
  onPick: (key: string) => void;
  searchPlaceholder?: string;
  searchThreshold?: number;
}) {
  const { dict } = useI18n();
  const [q, setQ] = useState("");
  const showSearch = options.length >= searchThreshold;
  const sections = useMemo(() => {
    const kw = q.trim().toLowerCase();
    const hit = kw
      ? options.filter((o) =>
          `${o.name} ${o.desc ?? ""} ${o.key} ${o.keywords ?? ""}`.toLowerCase().includes(kw),
        )
      : options;
    const out: { title?: string; items: PickOption[] }[] = [];
    for (const o of hit) {
      const last = out.find((s) => s.title === o.section);
      if (last) last.items.push(o);
      else out.push({ title: o.section, items: [o] });
    }
    return out;
  }, [options, q]);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-base font-semibold text-slate-900">{title}</h3>
        {showSearch && (
          <label className="relative block w-full sm:w-64">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={searchPlaceholder ?? dict.ui.search}
              className="h-9 w-full rounded-md bg-field pr-3 pl-9 text-sm text-slate-900 outline-none placeholder:text-slate-400 focus:bg-field-focus focus:ring-2 focus:ring-indigo-300"
            />
          </label>
        )}
      </div>
      {sections.length === 0 ? (
        <p className="rounded-lg bg-inset px-4 py-8 text-center text-sm text-slate-500">
          {dict.ui.noMatch}
        </p>
      ) : (
        <div className="space-y-5">
          {sections.map((s, i) => (
            <div key={s.title ?? i}>
              {s.title && <div className="mb-2 text-[13px] font-semibold text-slate-600">{s.title}</div>}
              <PickGrid>
                {s.items.map((o) => (
                  <PickCard
                    key={o.key}
                    icon={o.icon}
                    title={o.name}
                    desc={o.desc}
                    badge={o.badge}
                    disabled={o.disabled}
                    tip={o.tip}
                    selected={value === o.key}
                    onClick={() => onPick(o.key)}
                  />
                ))}
              </PickGrid>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** 第二步表单顶部：已选的类型（图标 + 名称 + 说明），可回到第一步重选 */
export function PickedSummary({
  icon,
  name,
  desc,
  onChange,
}: {
  icon?: React.ReactNode;
  name: React.ReactNode;
  desc?: React.ReactNode;
  onChange?: () => void;
}) {
  const { dict } = useI18n();
  return (
    <div className="mb-4 flex items-center gap-3 rounded-xl bg-[linear-gradient(135deg,var(--pick-on-from),var(--pick-on-to))] px-3.5 py-3">
      {icon && <PickIcon>{icon}</PickIcon>}
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-semibold text-slate-900">{name}</div>
        {desc && <div className="truncate text-xs text-slate-500">{desc}</div>}
      </div>
      {onChange && (
        <button
          type="button"
          onClick={onChange}
          className="shrink-0 rounded-md px-2 py-1 text-xs font-medium text-indigo-600 hover:bg-indigo-50"
        >
          {dict.ui.change}
        </button>
      )}
    </div>
  );
}
