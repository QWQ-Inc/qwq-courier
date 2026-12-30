"use client";

import { ChevronLeft, X, type LucideIcon } from "lucide-react";
import { useEffect } from "react";
import { useI18n } from "../i18n-provider";

// 弹窗（StackEnigma Modal）：标题行可带图标与「‹ 返回」（两步弹窗回到选择步骤），
// 底部用 <ModalFooter> 放按钮（灰底页脚、右对齐）。

const SIZES = {
  md: "max-w-lg",
  lg: "max-w-2xl",
  xl: "max-w-[860px]",
  /** 长条卡片选择步骤：三个一行 */
  pick: "max-w-[880px]",
} as const;

export type ModalSize = keyof typeof SIZES;

export function Modal({
  open,
  onClose,
  title,
  icon: Icon,
  size = "md",
  onBack,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  icon?: LucideIcon;
  size?: ModalSize;
  /** 两步弹窗的第二步：标题左边显示「‹ 返回」，Esc 也先回到上一步 */
  onBack?: () => void;
  children: React.ReactNode;
}) {
  const { dict } = useI18n();
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") (onBack ?? onClose)();
    }
    if (open) {
      document.addEventListener("keydown", onKey);
      document.body.style.overflow = "hidden";
    }
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [open, onClose, onBack]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto p-4 sm:items-center">
      <div className="fixed inset-0 bg-[var(--overlay)]" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`relative z-10 my-8 w-full ${SIZES[size]} rounded-xl border border-slate-100 bg-card shadow-modal`}
      >
        <div className="flex items-center justify-between gap-3 px-6 pt-5 pb-3">
          <div className="flex min-w-0 items-center gap-3">
            {onBack && (
              <button
                type="button"
                onClick={onBack}
                className="inline-flex shrink-0 items-center gap-0.5 rounded-md py-1 pr-2 pl-1 text-xs font-medium text-slate-500 hover:bg-slate-50 hover:text-slate-800"
              >
                <ChevronLeft className="h-4 w-4" />
                {dict.ui.back}
              </button>
            )}
            <h3 className="flex min-w-0 items-center gap-2 text-base font-semibold text-slate-900">
              {Icon && <Icon className="h-[18px] w-[18px] shrink-0 text-slate-600" />}
              <span className="truncate">{title}</span>
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={dict.common.cancel}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-50 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="px-6 pt-2 pb-6">{children}</div>
      </div>
    </div>
  );
}

/** 弹窗页脚：放在弹窗内容（通常是 form）的最后，铺满宽度、灰底、按钮右对齐 */
export function ModalFooter({ children }: { children: React.ReactNode }) {
  return (
    <div className="-mx-6 mt-6 -mb-6 flex items-center justify-end gap-2 rounded-b-xl border-t border-slate-100 bg-page px-6 py-3">
      {children}
    </div>
  );
}
