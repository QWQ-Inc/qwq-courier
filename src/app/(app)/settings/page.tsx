import { listIamUsers, iamScopeForUser } from "@/lib/iam-core";
import { getI18n } from "@/lib/i18n/server";
import { requireUser } from "@/lib/auth";
import { isSsoEnabled } from "@/lib/sso";
import { PageHeader } from "@/components/page-header";
import { ChangePassword } from "@/components/settings/change-password";
import { SsoBind } from "@/components/settings/sso-bind";
import { IamManager, type IamDTO } from "@/components/settings/iam-manager";

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ bound?: string; error?: string }>;
}) {
  const user = await requireUser();
  const { dict } = await getI18n();
  const p = dict.pages.settings;
  const isManager = user.role !== "IAM";
  const sp = await searchParams;
  const ssoOn = await isSsoEnabled();

  const accounts: IamDTO[] = isManager
    ? (
        await listIamUsers(iamScopeForUser(user))
      ).map((a) => ({
        id: a.id,
        username: a.username,
        displayName: a.displayName,
        status: a.status,
        permissions: JSON.stringify({ features: a.features, methods: a.methods }),
      }))
    : [];

  return (
    <>
      <PageHeader title={p.title} description={p.desc} />
      <div className="space-y-6">
        <ChangePassword hasPassword={!!user.passwordHash} />
        <SsoBind
          bound={!!user.ssoSubject}
          ssoEnabled={ssoOn}
          justBound={sp.bound === "1"}
          errorCode={sp.error}
        />
        {isManager && <IamManager accounts={accounts} />}
      </div>
    </>
  );
}
