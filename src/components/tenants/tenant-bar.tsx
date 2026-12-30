import { Building2 } from "lucide-react";
import { switchTenantAction } from "@/lib/actions/tenants";

// 顶部租户条（服务端组件）：
//  - 实例管理员：显示当前操作的租户 + 切换下拉（单租户部署时不渲染，界面与旧版一致）
//  - 租户内用户：显示所属租户名
export function TenantBar({
  instanceAdmin,
  activeTenantId,
  activeTenantName,
  tenants,
  labels,
}: {
  instanceAdmin: boolean;
  activeTenantId: string;
  activeTenantName: string;
  tenants: { id: string; name: string; status: string }[];
  labels: { current: string; enter: string; suspended: string };
}) {
  return (
    <div className="mb-5 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-card px-4 py-2.5 text-sm">
      <Building2 className="h-4 w-4 text-indigo-600" />
      <span className="text-slate-500">{labels.current}</span>
      {instanceAdmin ? (
        <form action={switchTenantAction} className="flex items-center gap-2">
          <select
            name="tenantId"
            defaultValue={activeTenantId}
            className="rounded-lg border border-slate-300 bg-card px-2.5 py-1 text-sm outline-none focus:border-indigo-500"
          >
            {tenants.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
                {t.status !== "ACTIVE" ? ` (${labels.suspended})` : ""}
              </option>
            ))}
          </select>
          <button
            type="submit"
            className="rounded-lg border border-slate-300 bg-card px-3 py-1 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            {labels.enter}
          </button>
        </form>
      ) : (
        <span className="font-medium text-slate-800">{activeTenantName}</span>
      )}
    </div>
  );
}
