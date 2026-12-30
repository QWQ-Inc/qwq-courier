import type { LucideIcon } from "lucide-react";

// 空状态（StackEnigma StatusPage framed）：虚线框 + 圆形图标 + 标题 + 说明 + 操作。

export function EmptyState({
  icon: Icon,
  title,
  description,
  children,
  compact,
}: {
  icon: LucideIcon;
  title: React.ReactNode;
  description?: React.ReactNode;
  children?: React.ReactNode;
  compact?: boolean;
}) {
  return (
    <div
      className={`flex flex-col items-center rounded-xl border border-dashed border-slate-300 bg-card text-center ${
        compact ? "px-6 py-8" : "px-6 py-12"
      }`}
    >
      <span className="flex h-11 w-11 items-center justify-center rounded-full border border-slate-100 bg-slate-50 text-slate-500">
        <Icon className="h-5 w-5" />
      </span>
      <div className="mt-3 text-sm font-semibold text-slate-900">{title}</div>
      {description && <p className="mt-1 max-w-md text-[13px] leading-5 text-slate-500">{description}</p>}
      {children && <div className="mt-4 flex flex-wrap items-center justify-center gap-2">{children}</div>}
    </div>
  );
}
