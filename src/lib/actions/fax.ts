"use server";

import { revalidatePath } from "next/cache";
import { requireScope } from "@/lib/auth";
import { logOperation } from "@/lib/audit";
import { canAccessFeature, canUseMethod } from "@/lib/permissions";
import { getLocale } from "@/lib/i18n/server";
import { getDictionary } from "@/lib/i18n/dictionaries";
import { sendFax } from "@/lib/comm/fax";

export type FaxActionResult =
  | { ok?: boolean; error?: string; jobId?: string; status?: string; info?: string }
  | undefined;

export async function sendFaxAction(_prev: FaxActionResult, fd: FormData): Promise<FaxActionResult> {
  const { user } = await requireScope();
  const t = getDictionary(await getLocale()).fax;
  if (!canAccessFeature(user, "fax") || !canUseMethod(user, "FAX")) {
    return { ok: false, error: "无权限 / no permission" };
  }

  const group = String(fd.get("group") ?? "").trim();
  const to = String(fd.get("to") ?? "").trim();
  const from = String(fd.get("from") ?? "").trim() || undefined;
  const file = fd.get("file");

  if (!group) return { ok: false, error: t.noGroups };
  if (!to) return { ok: false, error: t.to };
  if (!file || typeof file === "string" || file.size === 0) return { ok: false, error: t.needFile };

  const bytes = new Uint8Array(await file.arrayBuffer());
  const r = await sendFax({
    tenantId: user.activeTenantId,
    group,
    to,
    from,
    document: { bytes, filename: file.name, contentType: file.type || "application/octet-stream" },
  });

  if (!r.ok) return { ok: false, error: r.error };
  await logOperation(user, "fax.send", `${to} via ${group}`);
  revalidatePath("/fax");
  return { ok: true, jobId: r.jobId, status: r.status, info: r.info };
}
