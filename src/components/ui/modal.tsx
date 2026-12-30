"use client";

import { ChevronLeft, X, type LucideIcon } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n-provider";
import { btnCls } from "./button";

// 弹窗（StackEnigma Modal）：标题行可带图标与「‹ 返回」（两步弹窗回到选择步骤），
// 底部用 <ModalFooter> 放按钮。
//
// 高度：面板最高 100dvh - 2rem，标题行固定、内容区单独滚动、页脚吸底，按钮始终看得见。
// 防丢数据：面板里有过输入 / 改动（或调用方传 dirty）后，点遮罩、按 Esc、点 ×、点「取消」
// 都不会直接关，而是先在弹窗里问「放弃未保存的修改？」；保存成功由调用方直接关闭，不再询问。
// 点遮罩只在按下和松开都落在遮罩上时才算（从输入框里拖选到外面松手不会关）。

const SIZES = {
  md: "max-w-lg",
  lg: "max-w-2xl",
  xl: "max-w-[860px]",
  /** 长条卡片选择步骤：三个一行 */
  pick: "max-w-[880px]",
} as const;

export type ModalSize = keyof typeof SIZES;

type ModalCtx = {
  /** 标记有未保存的修改（自定义控件改动时调用；原生输入框会自动标记） */
  markDirty: () => void;
  /** 走「有修改先确认」的关闭（取消按钮用） */
  requestClose: () => void;
};
const Ctx = createContext<ModalCtx | null>(null);

/** 在弹窗内部取得 markDirty / requestClose；不在弹窗里时返回 null */
export function useModal(): ModalCtx | null {
  return useContext(Ctx);
}

/** 不算「改动」的按键（导航、关闭） */
const NAV_KEYS = new Set(["Tab", "Escape", "Shift", "Control", "Alt", "Meta", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter", "PageUp", "PageDown", "Home", "End"]);

export function Modal({
  open,
  onClose,
  title,
  icon: Icon,
  size = "md",
  onBack,
  dirty: dirtyProp,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  icon?: LucideIcon;
  size?: ModalSize;
  /** 两步弹窗的第二步：标题左边显示「‹ 返回」，Esc 也先回到上一步 */
  onBack?: () => void;
  /** 由表单显式告知是否有未保存的修改（与自动检测取「或」） */
  dirty?: boolean;
  children: React.ReactNode;
}) {
  const { dict } = useI18n();
  const [autoDirty, setAutoDirty] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const dirty = !!dirtyProp || autoDirty;
  const panelRef = useRef<HTMLDivElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const downOnBackdrop = useRef(false);

  const markDirty = useCallback(() => setAutoDirty(true), []);
  const requestClose = useCallback(() => {
    if (dirty) setConfirming(true);
    else onClose();
  }, [dirty, onClose]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      e.preventDefault();
      if (confirming) setConfirming(false);
      else if (onBack) onBack();
      else requestClose();
    }
    if (open) {
      document.addEventListener("keydown", onKey);
      document.body.style.overflow = "hidden";
    }
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [open, onBack, confirming, requestClose]);

  // 有未保存修改时，关标签页 / 刷新先提示
  useEffect(() => {
    if (!open || !dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [open, dirty]);

  useEffect(() => {
    if (confirming) keepRef.current?.focus();
  }, [confirming]);

  if (!open) return null;

  const outsidePanel = (t: EventTarget | null) => !(t instanceof Node && panelRef.current?.contains(t));

  return (
    <Ctx.Provider value={{ markDirty, requestClose }}>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center p-4"
        onPointerDown={(e) => {
          downOnBackdrop.current = outsidePanel(e.target);
        }}
        onClick={(e) => {
          if (downOnBackdrop.current && outsidePanel(e.target)) requestClose();
          downOnBackdrop.current = false;
        }}
      >
        <div className="fixed inset-0 bg-[var(--overlay)] backdrop-blur-[3px]" aria-hidden />
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-label={title}
          onInputCapture={markDirty}
          onChangeCapture={markDirty}
          onKeyDownCapture={(e) => {
            const t = e.target as HTMLElement;
            if (!NAV_KEYS.has(e.key) && t.matches("input, textarea, select, [contenteditable]")) markDirty();
          }}
          className={`glass-strong relative z-10 flex max-h-[calc(100dvh-2rem)] w-full ${SIZES[size]} flex-col overflow-hidden rounded-2xl`}
        >
          <div className="flex flex-none items-center justify-between gap-3 px-6 pt-5 pb-3">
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
              onClick={requestClose}
              aria-label={dict.ui.close}
              title={dict.ui.close}
              className="rounded-md p-1 text-slate-400 hover:bg-slate-50 hover:text-slate-700"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pt-2 pb-6">{children}</div>

          {confirming && (
            <div
              role="alertdialog"
              aria-label={dict.ui.discardTitle}
              className="absolute inset-0 z-20 flex items-center justify-center rounded-2xl bg-[var(--overlay)] p-6 backdrop-blur-[2px]"
            >
              <div className="glass-strong w-full max-w-sm rounded-xl p-5">
                <div className="text-[15px] font-semibold text-slate-900">{dict.ui.discardTitle}</div>
                <p className="mt-1 text-[13px] leading-5 text-slate-500">{dict.ui.discardDesc}</p>
                <div className="mt-4 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setConfirming(false);
                      onClose();
                    }}
                    className={btnCls("secondary", "md", "text-red-600 hover:text-red-700")}
                  >
                    {dict.ui.discard}
                  </button>
                  <button ref={keepRef} type="button" onClick={() => setConfirming(false)} className={btnCls("primary")}>
                    {dict.ui.keepEditing}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </Ctx.Provider>
  );
}

/** 弹窗页脚：放在弹窗内容（通常是 form）的最后，吸附在滚动区底部，按钮右对齐 */
export function ModalFooter({ children }: { children: React.ReactNode }) {
  return (
    <div className="sticky bottom-0 z-10 -mx-6 mt-6 -mb-6 flex items-center justify-end gap-2 bg-[var(--glass-strong)] px-6 py-3 shadow-[0_-1px_0_0_var(--divider),0_-10px_20px_-14px_rgb(0_0_0/0.25)] backdrop-blur-md">
      {children}
    </div>
  );
}

/** 「取消」按钮：有未保存修改时先确认 */
export function ModalCancel({ children, className }: { children: React.ReactNode; className?: string }) {
  const m = useModal();
  return (
    <button type="button" onClick={() => m?.requestClose()} className={className ?? btnCls("secondary")}>
      {children}
    </button>
  );
}
