import { NextResponse } from "next/server";
import { authenticateApiKey, authErrorResponse, keyAllowsMethod, keyDb } from "@/lib/api-auth";
import { quotaView } from "@/lib/dispatch/quota";

// 渠道可用性与上游额度（只读）：列出当前密钥有权限的 method 下的分组及其渠道的启用状态、
// 上游额度快照（剩余 / 总量 / 状态 / 同步时间）。不返回任何凭证。
// ?group=<分组编号> 只看一个分组。
// 租户：只列密钥所属租户的分组 / 渠道 / 快照（keyDb 自动注入 tenantId），并受租户允许的方式限制。
export async function GET(req: Request) {
  const auth = await authenticateApiKey(req);
  if (!auth.ok) return authErrorResponse(auth);
  const key = auth.key;
  const groupCode = new URL(req.url).searchParams.get("group") || undefined;

  const db = keyDb(key);
  const groups = await db.channelGroup.findMany({
    where: groupCode ? { code: groupCode } : undefined,
    include: { channels: { orderBy: { createdAt: "asc" } } },
    orderBy: [{ method: "asc" }, { createdAt: "asc" }],
  });
  const visible = groups.filter((g) => keyAllowsMethod(key, g.method));
  const ids = visible.flatMap((g) => g.channels.map((c) => c.id));
  const quotas = new Map(
    (await db.channelQuota.findMany({ where: { channelId: { in: ids } } })).map((q) => [q.channelId, q]),
  );

  return NextResponse.json({
    success: true,
    groups: visible.map((g) => ({
      code: g.code,
      name: g.name,
      method: g.method,
      strategy: g.strategy,
      enabled: g.enabled,
      channels: g.channels.map((c) => ({
        id: c.id,
        name: c.name,
        provider: c.provider,
        enabled: c.enabled,
        priority: c.priority,
        weight: c.weight,
        rateLimitPerMin: c.rateLimitPerMin,
        quota: quotaView(quotas.get(c.id) ?? null, c.provider),
      })),
    })),
  });
}
