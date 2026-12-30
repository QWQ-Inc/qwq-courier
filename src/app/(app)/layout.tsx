import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getI18n } from "@/lib/i18n/server";
import { Sidebar } from "@/components/sidebar";
import { TenantBar } from "@/components/tenants/tenant-bar";
import { DEFAULT_TENANT_ID } from "@/lib/tenancy/shared";

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await requireUser();
  const { dict } = await getI18n();

  // 实例管理员：列出全部租户供切换；只有一个租户（单租户部署）时不显示租户条
  // tenant: global —— 实例管理员视角
  const tenants = user.instanceAdmin
    ? await prisma.tenant.findMany({
        orderBy: { createdAt: "asc" },
        select: { id: true, name: true, status: true },
      })
    : [];
  const showBar = user.instanceAdmin ? tenants.length > 1 : user.activeTenantId !== DEFAULT_TENANT_ID;

  return (
    <div className="flex min-h-dvh flex-col md:flex-row">
      <Sidebar
        userName={user.displayName ?? user.username}
        role={user.role}
        permissions={user.permissions}
        tenantId={user.tenantId}
        limits={user.limits}
      />
      <main className="min-w-0 flex-1">
        <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
          {showBar && (
            <TenantBar
              instanceAdmin={user.instanceAdmin}
              activeTenantId={user.activeTenantId}
              activeTenantName={user.activeTenantName}
              tenants={tenants}
              labels={{
                current: dict.tenants.current,
                enter: dict.tenants.enter,
                suspended: dict.tenants.suspended,
              }}
            />
          )}
          {children}
        </div>
      </main>
    </div>
  );
}
