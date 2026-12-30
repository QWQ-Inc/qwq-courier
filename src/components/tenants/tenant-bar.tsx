import { Building2, ArrowRightLeft } from "lucide-react";
import { switchTenantAction } from "@/lib/actions/tenants";
import { PickIcon } from "@/components/ui/pick-card";
import { Badge } from "@/components/ui/badge";
import { selectCls } from "@/components/ui/field";
import { btnCls } from "@/components/ui/button";

// 顶部租户条（服务端组件，磨砂长条）：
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
  const active = tenants.find((t) => t.id === activeTenantId);
  return (
    <div className="mb-5 flex flex-wrap items-center gap-3 glass rounded-xl px-4 py-2.5">
      <PickIcon size="sm">
        <Building2 className="h-4 w-4 text-indigo-600" />
      </PickIcon>
      <div className="flex min-w-0 flex-col">
        <span className="text-[11px] font-medium tracking-wide text-slate-400 uppercase">{labels.current}</span>
        <span className="flex items-center gap-1.5 truncate text-[13px] font-semibold text-slate-900">
          {activeTenantName}
          {active && active.status !== "ACTIVE" && <Badge tone="warn">{labels.suspended}</Badge>}
        </span>
      </div>
      {instanceAdmin && (
        <form action={switchTenantAction} className="ml-auto flex items-center gap-2">
          <select name="tenantId" defaultValue={activeTenantId} className={`${selectCls} w-56`} aria-label={labels.current}>
            {tenants.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
                {t.status !== "ACTIVE" ? ` (${labels.suspended})` : ""}
              </option>
            ))}
          </select>
          <button type="submit" className={btnCls("secondary", "sm")}>
            <ArrowRightLeft className="h-3.5 w-3.5" />
            {labels.enter}
          </button>
        </form>
      )}
    </div>
  );
}
