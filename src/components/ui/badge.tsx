// 小标签（StackEnigma .badge）：中性灰底；警告 / 失败才用彩色底，成功只是小圆点。

export type BadgeTone = "neutral" | "ok" | "warn" | "danger" | "info" | "primary";

const tones: Record<BadgeTone, string> = {
  neutral: "bg-slate-100 text-slate-500",
  ok: "bg-transparent text-slate-500 ring-1 ring-slate-200",
  warn: "bg-amber-50 text-amber-700",
  danger: "bg-red-50 text-red-600",
  info: "bg-transparent text-sky-600 ring-1 ring-sky-600/40",
  primary: "bg-indigo-50 text-indigo-600",
};

export function Badge({
  tone = "neutral",
  children,
  className = "",
}: {
  tone?: BadgeTone;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex min-h-5 shrink-0 items-center gap-1 rounded px-1.5 text-[11px] leading-[14px] font-medium whitespace-nowrap ${tones[tone]} ${className}`}
    >
      {tone === "ok" && <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />}
      {children}
    </span>
  );
}
