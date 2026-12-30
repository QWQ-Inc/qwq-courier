"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { requireUser, ACTIVE_TENANT_COOKIE } from "@/lib/auth";
import { logOperation } from "@/lib/audit";
import { DEFAULT_TENANT_ID } from "@/lib/tenancy/shared";

// 实例管理员的租户操作（后台）：切换当前租户 / 新建 / 暂停恢复。
// 精细管理（方式/配额/密钥/渠道…）走租户管理 API（API.md §17），或切换进租户后在各页面操作。

export type TenantFormState = { ok?: boolean; error?: string } | undefined;

/** 切换「当前操作的租户」（仅实例管理员）；之后所有页面与动作都在该租户内进行 */
export async function switchTenantAction(fd: FormData) {
  const user = await requireUser();
  if (!user.instanceAdmin) return;
  const id = String(fd.get("tenantId") ?? "").trim() || DEFAULT_TENANT_ID;
  const store = await cookies();
  if (id === DEFAULT_TENANT_ID) {
    store.delete(ACTIVE_TENANT_COOKIE);
  } else {
    // tenant: global —— 校验目标租户存在
    const t = await prisma.tenant.findUnique({ where: { id } });
    if (!t) return;
    store.set(ACTIVE_TENANT_COOKIE, id, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 24 * 7,
    });
  }
  await logOperation(user, "tenant.switch", id, DEFAULT_TENANT_ID);
  const back = String(fd.get("back") ?? "/");
  redirect(back.startsWith("/") && !back.startsWith("//") ? back : "/");
}

export async function createTenantAction(_prev: TenantFormState, fd: FormData): Promise<TenantFormState> {
  const user = await requireUser();
  if (!user.instanceAdmin) return { error: "无权限 / no permission" };
  const name = String(fd.get("name") ?? "").trim();
  const externalRef = String(fd.get("externalRef") ?? "").trim() || null;
  if (!name) return { error: "请填写名称 / name required" };
  if (externalRef && (await prisma.tenant.findUnique({ where: { externalRef } }))) {
    return { error: "外部引用已存在 / externalRef exists" };
  }
  const t = await prisma.tenant.create({ data: { name: name.slice(0, 120), externalRef } });
  await logOperation(user, "tenant.create", `${t.name} (${t.externalRef ?? t.id})`, DEFAULT_TENANT_ID);
  revalidatePath("/tenants");
  return { ok: true };
}

export async function setTenantStatusAction(fd: FormData) {
  const user = await requireUser();
  if (!user.instanceAdmin) return;
  const id = String(fd.get("id") ?? "");
  const status = String(fd.get("status") ?? "") === "SUSPENDED" ? "SUSPENDED" : "ACTIVE";
  if (!id || id === DEFAULT_TENANT_ID) return;
  const t = await prisma.tenant.update({ where: { id }, data: { status } }).catch(() => null);
  if (t) await logOperation(user, status === "SUSPENDED" ? "tenant.suspend" : "tenant.resume", t.name, DEFAULT_TENANT_ID);
  revalidatePath("/tenants");
}
