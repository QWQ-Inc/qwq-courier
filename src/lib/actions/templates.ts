"use server";

import { revalidatePath } from "next/cache";
import { requireScope } from "@/lib/auth";
import type { TenantDb } from "@/lib/tenancy/db";
import { logOperation } from "@/lib/audit";
import { canUseMethod, canAccessFeature } from "@/lib/permissions";
import { getLocale } from "@/lib/i18n/server";
import { getDictionary } from "@/lib/i18n/dictionaries";
import { METHOD_KEYS, type MethodKey } from "@/lib/constants";
import { extractTemplateVars } from "@/lib/template-vars";

export type FormState = { ok?: boolean; error?: string } | undefined;

function str(fd: FormData, k: string) {
  return String(fd.get(k) ?? "").trim();
}
async function readForm(db: TenantDb, fd: FormData) {
  const content = str(fd, "content");
  const data = {
    code: str(fd, "code"),
    name: str(fd, "name"),
    method: str(fd, "method"),
    groupId: str(fd, "groupId") || null,
    subject: str(fd, "subject") || null,
    content,
    signName: str(fd, "signName") || null,
    providerTemplateId: str(fd, "providerTemplateId") || null,
    // 变量清单直接从正文里的 ${...} / {{...}} 占位自动解析，不再手填
    variables: JSON.stringify(extractTemplateVars(content)),
  };
  // 绑定分组必须与模板分发方式一致，否则忽略该绑定（回退到自动选组）
  if (data.groupId) {
    const g = await db.channelGroup.findUnique({ where: { id: data.groupId } });
    if (!g || g.method !== data.method) data.groupId = null;
  }
  return data;
}

export async function createTemplateAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const { user, db } = await requireScope();
  const t = getDictionary(await getLocale()).templates;
  if (!canAccessFeature(user, "templates")) return { error: t.errNoPermission };
  const data = await readForm(db, fd);

  if (!data.code) return { error: t.errCode };
  if (!data.name) return { error: t.errName };
  if (!METHOD_KEYS.includes(data.method as MethodKey)) return { error: t.errName };
  if (!canUseMethod(user, data.method)) return { error: t.errNoPermission };
  if (await db.template.findFirst({ where: { code: data.code } })) {
    return { error: t.errCodeExists };
  }

  await db.template.create({ data });
  await logOperation(user, "template.create", `${data.name} (${data.code})`);
  revalidatePath("/templates");
  return { ok: true };
}

export async function updateTemplateAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const { user, db } = await requireScope();
  const t = getDictionary(await getLocale()).templates;
  if (!canAccessFeature(user, "templates")) return { error: t.errNoPermission };
  const id = str(fd, "id");
  const data = await readForm(db, fd);

  if (!id) return { error: t.errName };
  if (!data.code) return { error: t.errCode };
  if (!data.name) return { error: t.errName };
  if (!canUseMethod(user, data.method)) return { error: t.errNoPermission };

  const existing = await db.template.findUnique({ where: { id } });
  if (!existing) return { error: t.errName };
  if (!canUseMethod(user, existing.method)) return { error: t.errNoPermission };

  const other = await db.template.findFirst({ where: { code: data.code } });
  if (other && other.id !== id) return { error: t.errCodeExists };

  await db.template.update({ where: { id }, data });
  await logOperation(user, "template.update", `${data.name} (${data.code})`);
  revalidatePath("/templates");
  return { ok: true };
}

export async function deleteTemplateAction(fd: FormData) {
  const { user, db } = await requireScope();
  if (!canAccessFeature(user, "templates")) return;
  const id = String(fd.get("id") ?? "");
  if (id) {
    const tpl = await db.template.findUnique({ where: { id } });
    if (!tpl || !canUseMethod(user, tpl.method)) return;
    await db.template.delete({ where: { id } });
    await logOperation(user, "template.delete", `${tpl.name} (${tpl.code})`);
    revalidatePath("/templates");
  }
}

export async function setTemplateEnabledAction(fd: FormData) {
  const { user, db } = await requireScope();
  if (!canAccessFeature(user, "templates")) return;
  const id = String(fd.get("id") ?? "");
  const enabled = String(fd.get("enabled") ?? "") === "true";
  if (id) {
    const tpl = await db.template.findUnique({ where: { id } });
    if (!tpl || !canUseMethod(user, tpl.method)) return;
    await db.template.update({ where: { id }, data: { enabled } });
    await logOperation(user, enabled ? "template.enable" : "template.disable", `${tpl.name} (${tpl.code})`);
    revalidatePath("/templates");
  }
}
