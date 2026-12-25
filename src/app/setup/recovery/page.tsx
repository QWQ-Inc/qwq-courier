import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { getSession } from "@/lib/auth";
import { getI18n } from "@/lib/i18n/server";
import { AuthShell } from "@/components/auth-shell";
import { RecoveryCodes } from "@/components/recovery-codes";
import { SETUP_RECOVERY_COOKIE } from "@/lib/session";

export default async function RecoveryPage() {
  // 必须是刚完成设置的已登录拥有者；无会话则回登录
  const session = await getSession();
  if (!session) redirect("/login");

  const raw = (await cookies()).get(SETUP_RECOVERY_COOKIE)?.value;
  let codes: string[] = [];
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) codes = parsed.map(String);
    } catch {
      codes = [];
    }
  }
  if (!codes.length) redirect("/");

  const { dict } = await getI18n();
  return (
    <AuthShell title={dict.auth.recoveryReady} subtitle={dict.auth.initSubtitle}>
      <RecoveryCodes codes={codes} />
    </AuthShell>
  );
}
