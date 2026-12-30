// 从短信/消息模板原文里提取变量名，并生成变量 JSON 骨架
// 支持三种常见占位写法：${name}（火山/阿里）、{{name}}（本系统模板）、{name}

export function extractTemplateVars(text: string): string[] {
  const names: string[] = [];
  const push = (raw: string) => {
    const v = raw.trim();
    if (v && !names.includes(v)) names.push(v);
  };

  for (const m of text.matchAll(/\$\{\s*([^}\s]+)\s*\}/g)) push(m[1]);
  for (const m of text.matchAll(/\{\{\s*([^}\s]+)\s*\}\}/g)) push(m[1]);

  // 再找单花括号 {name}，但要先去掉上面两种，避免重复/误判
  const stripped = text.replace(/\$\{[^}]*\}/g, "").replace(/\{\{[^}]*\}\}/g, "");
  for (const m of stripped.matchAll(/\{\s*([^}\s]+)\s*\}/g)) push(m[1]);

  return names;
}

/** 生成变量 JSON；已有同名值会保留 */
export function varsToJson(names: string[], existing?: Record<string, string>): string {
  const obj: Record<string, string> = {};
  for (const n of names) obj[n] = existing?.[n] ?? "";
  return JSON.stringify(obj);
}

/** 安全解析已填的变量 JSON（解析失败返回空对象） */
export function safeParseVars(raw: string): Record<string, string> {
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? (v as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export type PreviewSegment = { text: string; kind: "text" | "value" | "missing" };

/**
 * 预览用：把正文按占位拆成片段，用示例值替换 ${x} / {{x}} / {x}。
 * 没填示例值的占位原样保留并标为 missing（界面上高亮提示）。纯函数。
 */
export function previewSegments(text: string, sample: Record<string, string>): PreviewSegment[] {
  const out: PreviewSegment[] = [];
  const re = /\$\{\s*([^}\s]+)\s*\}|\{\{\s*([^}\s]+)\s*\}\}|\{\s*([^}\s]+)\s*\}/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ text: text.slice(last, at), kind: "text" });
    const key = m[1] ?? m[2] ?? m[3] ?? "";
    const v = sample[key];
    out.push(v ? { text: v, kind: "value" } : { text: m[0], kind: "missing" });
    last = at + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), kind: "text" });
  return out;
}
