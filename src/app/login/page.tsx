import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { isSsoEnabled } from "@/lib/sso";
import { hasRecoveryCodes } from "@/lib/setup-state";
import { getI18n } from "@/lib/i18n/server";
import { AuthShell } from "@/components/auth-shell";
import { LoginForm } from "@/components/login-form";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string }>;
}) {
  const sp = await searchParams;

  const userCount = await prisma.user.count();
  if (userCount === 0) redirect("/setup");

  // 用「有效用户」而非仅 Cookie 判断：账号停用 / 所属租户暂停时不再在 / 与 /login 间来回跳
  if (await getCurrentUser()) redirect("/");

  const { dict } = await getI18n();
  const [ssoEnabled, recoverEnabled] = await Promise.all([isSsoEnabled(), hasRecoveryCodes()]);

  return (
    <AuthShell title={dict.auth.welcomeBack} subtitle={dict.auth.loginSubtitle}>
      <LoginForm
        next={sp.next ?? "/"}
        ssoEnabled={ssoEnabled}
        recoverEnabled={recoverEnabled}
        error={sp.error}
      />
    </AuthShell>
  );
}
