"use client";

import type { LucideIcon } from "lucide-react";
import { segTrack, segItemBase, segItemOn, segItemOff } from "./seg-styles";
import { useModal } from "./modal";

// 分段控件（StackEnigma .tabs.seg）：凹槽轨道 + 抬起的当前项。
// Tabs 是铺满整行的页面级分区切换；SegmentedControl 是表单里的单选。

export type SegOption<T extends string> = {
  value: T;
  label: React.ReactNode;
  icon?: LucideIcon;
  title?: string;
};

export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  ariaLabel,
  size = "md",
  className = "",
}: {
  value: T;
  onChange: (v: T) => void;
  options: SegOption<T>[];
  ariaLabel?: string;
  size?: "sm" | "md";
  className?: string;
}) {
  // 在弹窗里切换视为「有未保存的修改」
  const modal = useModal();
  return (
    <div role="radiogroup" aria-label={ariaLabel} className={`inline-flex ${segTrack} ${className}`}>
      {options.map((o) => {
        const on = o.value === value;
        const Icon = o.icon;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            title={o.title}
            onClick={() => {
              if (o.value !== value) modal?.markDirty();
              onChange(o.value);
            }}
            className={`${segItemBase} ${size === "sm" ? "h-7 text-xs" : "h-8 text-[13px]"} ${on ? segItemOn : segItemOff}`}
          >
            {Icon && <Icon className="h-3.5 w-3.5" />}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

