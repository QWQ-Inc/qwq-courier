import { prisma } from "@/lib/db";
import { getI18n } from "@/lib/i18n/server";
import { requireFeature } from "@/lib/auth";
import { allowedMethods } from "@/lib/permissions";
import { resolveConfig } from "@/lib/comm/credentials";
import { resolveAuthSecret } from "@/lib/secret";
import { receiptToken } from "@/lib/dispatch/receipts";
import { quotaSupported } from "@/lib/dispatch/quota";
import { PageHeader } from "@/components/page-header";
import { ChannelsView, type GroupDTO } from "@/components/channels/channels-view";
import type { FolderDTO } from "@/components/folders/folders-ui";

export default async function ChannelsPage() {
  const user = await requireFeature("channels");
  const allowed = allowedMethods(user);
  const { dict } = await getI18n();
  const p = dict.pages.channels;

  const [raw, folderRows, channelFolderRows] = await Promise.all([
    prisma.channelGroup.findMany({
      where: allowed ? { method: { in: allowed } } : undefined,
      include: { channels: { orderBy: { createdAt: "asc" } } },
      orderBy: [{ method: "asc" }, { createdAt: "asc" }],
    }),
    prisma.folder.findMany({ where: { kind: "GROUP" }, orderBy: { createdAt: "asc" } }),
    prisma.folder.findMany({ where: { kind: "CHANNEL" }, orderBy: { createdAt: "asc" } }),
  ]);
  // 上游额度快照（仅支持额度查询的服务商）
  const quotaRows = await prisma.channelQuota.findMany({
    where: { channelId: { in: raw.flatMap((g) => g.channels.map((c) => c.id)) } },
  });
  const quotaById = new Map(quotaRows.map((q) => [q.channelId, q]));
  const quotaDTO = (id: string, provider: string) => {
    if (!quotaSupported(provider)) return null;
    const q = quotaById.get(id);
    return {
      status: q?.status ?? "unknown",
      remaining: q?.remaining ?? null,
      limit: q?.limitValue ?? null,
      unit: q?.unit ?? null,
      label: q?.label ?? null,
      error: q?.error ?? null,
      fetchedAt: q?.fetchedAt.toISOString() ?? null,
    };
  };
  const nameById = new Map(raw.flatMap((g) => g.channels.map((c) => [c.id, c.name] as const)));
  const quotaAlerts = quotaRows.filter((q) => ["low", "exhausted", "paused"].includes(q.status));
  const folders: FolderDTO[] = folderRows.map((f) => ({ id: f.id, name: f.name }));
  const channelFolders: FolderDTO[] = channelFolderRows.map((f) => ({
    id: f.id,
    name: f.name,
    scopeId: f.scopeId,
  }));

  const groups: GroupDTO[] = raw.map((g) => ({
    id: g.id,
    method: g.method,
    code: g.code,
    name: g.name,
    strategy: g.strategy,
    enabled: g.enabled,
    folderId: g.folderId,
    channels: g.channels.map((ch) => ({
      id: ch.id,
      provider: ch.provider,
      name: ch.name,
      // 解密后回填编辑表单（机密字段在库里是 enc:v1: 密文，不能直接发给前端）
      config: JSON.stringify(resolveConfig(ch.config)),
      enabled: ch.enabled,
      weight: ch.weight,
      rateLimitPerMin: ch.rateLimitPerMin,
      priority: ch.priority,
      // 送达回执入口（带每渠道令牌），供管理员复制到服务商控制台
      receiptPath: `/api/receipts/${ch.id}?token=${receiptToken(ch.id, resolveAuthSecret())}`,
      quota: quotaDTO(ch.id, ch.provider),
      folderId: ch.folderId,
    })),
  }));

  return (
    <>
      <PageHeader title={p.title} description={p.desc} />
      {quotaAlerts.length > 0 && (
        <p className="mb-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-700">
          {dict.channels.quotaNotice}{" "}
          {quotaAlerts
            .map((q) => `${nameById.get(q.channelId) ?? q.channelId}（${(dict.channels.quotaStatus as Record<string, string>)[q.status] ?? q.status}${q.remaining !== null ? ` · ${q.remaining}${q.unit ?? ""}` : ""}）`)
            .join("、")}
        </p>
      )}
      <ChannelsView
        groups={groups}
        allowedMethods={allowed}
        folders={folders}
        channelFolders={channelFolders}
      />
    </>
  );
}
