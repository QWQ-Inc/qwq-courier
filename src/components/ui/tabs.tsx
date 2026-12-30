import Link from "next/link";
import type { LucideIcon } from "lucide-react";
import { segTrack, segItemBase, segItemOn, segItemOff } from "./seg-styles";

// 页面级分区标签（StackEnigma 消息分发顶部那条铺满的分段栏）。
// 不带 "use client"：服务端页面可以用 href 项（?tab=）直接渲染；
// 客户端组件传 onChange 即可。

export type TabItem = {
  key: string;
  label: React.ReactNode;
  icon?: LucideIcon;
  /** 给了 href 就渲染成链接（服务端页面用 ?tab= 切换） */
  href?: string;
  count?: number;
};

/** 页面级分区标签：铺满整行，每项等宽 */
export function Tabs({
  items,
  active,
  onChange,
  className = "mb-5",
}: {
  items: TabItem[];
  active: string;
  onChange?: (key: string) => void;
  className?: string;
}) {
  return (
    <div role="tablist" className={`flex ${segTrack} min-h-10 ${className}`}>
      {items.map((it) => {
        const on = it.key === active;
        const Icon = it.icon;
        const cls = `${segItemBase} flex-1 text-sm ${on ? segItemOn : segItemOff}`;
        const inner = (
          <>
            {Icon && <Icon className="h-4 w-4" />}
            {it.label}
            {it.count !== undefined && (
              <span className="rounded bg-slate-100 px-1.5 text-[11px] leading-[18px] text-slate-500">
                {it.count}
              </span>
            )}
          </>
        );
        return it.href ? (
          <Link key={it.key} href={it.href} role="tab" aria-selected={on} className={cls} scroll={false}>
            {inner}
          </Link>
        ) : (
          <button
            key={it.key}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => onChange?.(it.key)}
            className={cls}
          >
            {inner}
          </button>
        );
      })}
    </div>
  );
}
