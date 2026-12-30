// 按钮样式（StackEnigma 控件形态：36px / 32px 高、6px 圆角、细外描边）。
// 用法：<button className={btnCls("primary", "sm")}>…</button>；<Link> 同样适用。

export type BtnVariant = "primary" | "secondary" | "ghost" | "danger";
export type BtnSize = "sm" | "md";

const base =
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium transition " +
  "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-indigo-500 " +
  "disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50";

const variants: Record<BtnVariant, string> = {
  primary: "bg-[linear-gradient(180deg,var(--primary-from),var(--primary-to))] text-on-primary shadow-[inset_0_1px_0_0_rgb(255_255_255/0.2),0_6px_16px_-6px_var(--primary-ring)] hover:brightness-110",
  secondary: "bg-soft-btn text-slate-800 shadow-soft backdrop-blur-md hover:bg-soft-btn-hover",
  ghost: "text-slate-500 hover:bg-slate-50 hover:text-slate-800",
  danger: "text-slate-500 hover:bg-red-50 hover:text-red-600",
};

const sizes: Record<BtnSize, string> = {
  sm: "h-8 px-3 text-xs",
  md: "h-9 px-4 text-sm",
};

export function btnCls(variant: BtnVariant = "secondary", size: BtnSize = "md", extra = ""): string {
  return `${base} ${variants[variant]} ${sizes[size]}${extra ? ` ${extra}` : ""}`;
}

/** 只放图标的小按钮（编辑 / 删除 / 上下移） */
export function iconBtnCls(tone: "neutral" | "danger" = "neutral"): string {
  return `inline-flex h-8 w-8 items-center justify-center rounded-md transition disabled:cursor-not-allowed disabled:opacity-40 ${
    tone === "danger"
      ? "text-slate-400 hover:bg-red-50 hover:text-red-600"
      : "text-slate-400 hover:bg-slate-50 hover:text-slate-700"
  }`;
}
