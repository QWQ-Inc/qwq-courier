import Link from "next/link";
import { AlertTriangle, ChevronRight, Info } from "lucide-react";

// 页面顶部的提示条（磨砂卡片 + 彩色图标块）：如「有渠道上游额度偏低」。
// 有 href 时整条可点，右侧带箭头。

export function Notice({
  tone = "warn",
  href,
  children,
}: {
  tone?: "warn" | "info";
  href?: string;
  children: React.ReactNode;
}) {
  const Icon = tone === "warn" ? AlertTriangle : Info;
  const iconTone = tone === "warn" ? "bg-amber-50 text-amber-600" : "bg-sky-50 text-sky-600";
  const body = (
    <>
      <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${iconTone}`}>
        <Icon className="h-4 w-4" />
      </span>
      <span className="min-w-0 flex-1 text-[13px] leading-5 text-slate-700">{children}</span>
      {href && <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />}
    </>
  );
  const cls = "mb-4 flex items-center gap-3 glass rounded-xl px-4 py-3";
  return href ? (
    <Link href={href} className={`${cls} transition hover:brightness-[1.03]`}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}
