"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  LayoutDashboard,
  Boxes,
  FileText,
  FlaskConical,
  KeyRound,
  Settings,
  SlidersHorizontal,
  LogOut,
  Send,
  ScrollText,
  Printer,
  Phone,
  Building2,
  Menu,
  X,
  type LucideIcon,
} from "lucide-react";
import { logoutAction } from "@/lib/actions/auth";
import { useI18n } from "./i18n-provider";
import { LocaleSwitcher } from "./locale-switcher";
import { ThemeToggle } from "./theme-toggle";
import type { Dictionary } from "@/lib/i18n/dictionaries";
import type { RoleKey } from "@/lib/constants";
import { canAccessFeature } from "@/lib/permissions";
import type { TenantLimits } from "@/lib/tenancy/shared";

type NavKey = keyof Dictionary["nav"];

const NAV: {
  titleKey: NavKey;
  items: { href: string; key: NavKey; icon: LucideIcon }[];
}[] = [
  { titleKey: "overview", items: [{ href: "/", key: "home", icon: LayoutDashboard }] },
  {
    titleKey: "config",
    items: [
      { href: "/channels", key: "channels", icon: Boxes },
      { href: "/templates", key: "templates", icon: FileText },
      { href: "/fax", key: "fax", icon: Printer },
      { href: "/voice", key: "voice", icon: Phone },
    ],
  },
  {
    titleKey: "usage",
    items: [
      { href: "/test", key: "test", icon: FlaskConical },
      { href: "/api-keys", key: "apiKeys", icon: KeyRound },
      { href: "/logs", key: "logs", icon: ScrollText },
    ],
  },
  {
    titleKey: "account",
    items: [
      { href: "/system", key: "system", icon: SlidersHorizontal },
      { href: "/tenants", key: "tenants", icon: Building2 },
      { href: "/settings", key: "settings", icon: Settings },
    ],
  },
];

export function Sidebar({
  userName,
  role,
  permissions,
  tenantId,
  limits,
}: {
  userName: string;
  role: string;
  permissions: string;
  /** 用户所属租户与当前租户限制（多租户；缺省视为默认租户、不限） */
  tenantId?: string;
  limits?: TenantLimits;
}) {
  const { dict } = useI18n();
  const nav = dict.nav;
  const pathname = usePathname();
  const isActive = (href: string) =>
    href === "/" ? pathname === "/" : pathname.startsWith(href);
  // 窄屏：侧栏收起成顶部条 + 抽屉
  const [open, setOpen] = useState(false);

  return (
    <>
    {/* 窄屏顶部条 */}
    <div className="glass sticky top-0 z-30 flex h-14 flex-none items-center gap-2 px-3 md:hidden">
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={dict.ui.menu}
        className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100"
      >
        <Menu className="h-5 w-5" />
      </button>
      <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-on-primary">
        <Send className="h-4 w-4" />
      </div>
      <div className="text-sm font-bold text-slate-900">{nav.brandTitle}</div>
    </div>
    {open && <div className="fixed inset-0 z-40 bg-[var(--overlay)] md:hidden" onClick={() => setOpen(false)} aria-hidden />}
    <aside
      className={`${
        open ? "fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw]" : "hidden"
      } h-dvh shrink-0 flex-col glass md:sticky md:top-0 md:z-10 md:flex md:w-60`}
    >
      {/* 品牌 */}
      <div className="flex items-center gap-2.5 px-5 py-5">
        <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-600 text-on-primary">
          <Send className="h-5 w-5" />
        </div>
        <div className="leading-tight">
          <div className="text-sm font-bold text-slate-900">{nav.brandTitle}</div>
          <div className="text-[11px] text-slate-400">{nav.brandSub}</div>
        </div>
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label={dict.ui.closeMenu}
          className="ml-auto flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 md:hidden"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* 导航 */}
      <nav className="flex-1 space-y-6 overflow-y-auto px-3 py-2">
        {NAV.map((g) => {
          const items = g.items.filter((item) =>
            canAccessFeature({ role, permissions, tenantId, limits }, item.key),
          );
          if (items.length === 0) return null;
          return (
          <div key={g.titleKey}>
            <div className="px-3 pb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
              {nav[g.titleKey]}
            </div>
            <div className="space-y-0.5">
              {items.map((item) => {
                const active = isActive(item.href);
                const Icon = item.icon;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={() => setOpen(false)}
                    className={`flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition ${
                      active
                        ? "bg-indigo-50 text-indigo-700"
                        : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                    }`}
                  >
                    <Icon className="h-[18px] w-[18px]" />
                    {nav[item.key]}
                  </Link>
                );
              })}
            </div>
          </div>
          );
        })}
      </nav>

      {/* 语言切换 + 用户 + 退出 */}
      <div className="flex-none border-t border-slate-200 p-3">
        <div className="mb-2 flex items-center justify-end gap-2 px-2">
          <ThemeToggle />
          <LocaleSwitcher />
        </div>
        <div className="flex items-center gap-3 rounded-lg px-2 py-2">
          <div className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-200 text-sm font-semibold text-slate-600">
            {userName.slice(0, 1).toUpperCase()}
          </div>
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate text-sm font-medium text-slate-800">{userName}</div>
            <div className="text-[11px] text-slate-400">
              {dict.roles[role as RoleKey] ?? role}
            </div>
          </div>
          <form action={logoutAction}>
            <button
              type="submit"
              title={nav.logout}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-red-500"
            >
              <LogOut className="h-[18px] w-[18px]" />
            </button>
          </form>
        </div>
      </div>
    </aside>
    </>
  );
}
