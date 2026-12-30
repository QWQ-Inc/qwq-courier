// 开关（StackEnigma Switch）。type="submit" 时可直接放进 <form action={…}> 里切换启用状态。

export function Switch({
  checked,
  onChange,
  type = "button",
  title,
  disabled,
  size = "md",
}: {
  checked: boolean;
  onChange?: (v: boolean) => void;
  type?: "button" | "submit";
  title?: string;
  disabled?: boolean;
  size?: "sm" | "md";
}) {
  const sm = size === "sm";
  return (
    <button
      type={type}
      role="switch"
      aria-checked={checked}
      aria-label={title}
      title={title}
      disabled={disabled}
      onClick={type === "button" && onChange ? () => onChange(!checked) : undefined}
      className={`relative inline-flex shrink-0 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 disabled:opacity-50 ${
        sm ? "h-5 w-9" : "h-6 w-11"
      } ${checked ? "bg-emerald-600" : "bg-slate-400"}`}
    >
      <span
        className={`inline-block rounded-full bg-white shadow transition-transform ${
          sm ? "h-4 w-4" : "h-5 w-5"
        } ${checked ? (sm ? "translate-x-[18px]" : "translate-x-[22px]") : "translate-x-0.5"}`}
      />
    </button>
  );
}
