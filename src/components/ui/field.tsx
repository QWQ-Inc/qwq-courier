// 表单控件（StackEnigma 设置页表单形态：标签在上、36px 输入框、说明小灰字）

export const inputCls =
  "w-full min-h-9 rounded-md border border-slate-300 bg-card px-3 py-1.5 text-sm text-slate-900 outline-none transition focus:border-indigo-500 focus:ring-1 focus:ring-indigo-300 placeholder:text-slate-400 disabled:bg-slate-50 disabled:text-slate-500";

export const selectCls = inputCls;

export function Field({
  label,
  help,
  children,
  className = "",
}: {
  label: React.ReactNode;
  help?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      <label className="mb-1.5 block text-[13px] font-medium text-slate-700">{label}</label>
      {children}
      {help && <p className="mt-1 text-xs leading-5 text-slate-400">{help}</p>}
    </div>
  );
}

/** 表单里横排两 / 三列（窄屏自动堆叠） */
export function FormRow({ cols = 2, children }: { cols?: 2 | 3; children: React.ReactNode }) {
  return (
    <div className={`grid grid-cols-1 gap-x-3 gap-y-4 ${cols === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
      {children}
    </div>
  );
}

/** 表单内的小节标题（如「配置参数」） */
export function FormSection({ title, children }: { title: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="border-t border-slate-100 pt-4">
      <div className="mb-3 text-xs font-semibold tracking-wide text-slate-400 uppercase">{title}</div>
      {children && <div className="space-y-4">{children}</div>}
    </div>
  );
}

/** 表单错误提示 */
export function FormError({ children }: { children?: React.ReactNode }) {
  if (!children) return null;
  return <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-600">{children}</p>;
}
