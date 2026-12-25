import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { hasRecoveryCodes } from "@/lib/setup-state";
import { getI18n } from "@/lib/i18n/server";
import { AuthShell } from "@/components/auth-shell";
import { RecoverForm } from "@/components/recover-form";

export default async function RecoverPage() {
  const userCount = await prisma.user.count();
  if (userCount === 0) redirect("/setup");

  const session = await getSession();
  if (session) redirect("/");

  // 没有配置恢复码时，找回功能无意义——退回登录页（登录页也不会显示找回链接）
  if (!(await hasRecoveryCodes())) redirect("/login");

  const { dict } = await getI18n();
  return (
    <AuthShell title={dict.auth.recoverTitle} subtitle={dict.auth.recoverSubtitle}>
      <RecoverForm />
    </AuthShell>
  );
}
