// 表格（StackEnigma .table）：卡片里的表，表头小号大写灰字、行分隔线、悬停浅底，
// 过宽时在卡片内横向滚动。服务端 / 客户端组件都能用。

export function TableCard({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={`overflow-hidden rounded-xl border border-slate-100 bg-card ${className}`}>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">{children}</table>
      </div>
    </div>
  );
}

export function Th({
  children,
  className = "",
  align = "left",
}: {
  children?: React.ReactNode;
  className?: string;
  align?: "left" | "right";
}) {
  return (
    <th
      className={`h-10 border-b border-slate-200 px-3 align-middle text-xs font-medium tracking-wide whitespace-nowrap text-slate-500 uppercase first:pl-4 last:pr-4 ${
        align === "right" ? "text-right" : "text-left"
      } ${className}`}
    >
      {children}
    </th>
  );
}

export function Tr({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <tr className={`border-b border-slate-200 transition-colors last:border-b-0 hover:bg-row-hover ${className}`}>
      {children}
    </tr>
  );
}

export function Td({
  children,
  className = "",
  align = "left",
  colSpan,
}: {
  children?: React.ReactNode;
  className?: string;
  align?: "left" | "right";
  colSpan?: number;
}) {
  return (
    <td
      colSpan={colSpan}
      className={`px-3 py-2.5 align-middle first:pl-4 last:pr-4 ${align === "right" ? "text-right" : ""} ${className}`}
    >
      {children}
    </td>
  );
}
