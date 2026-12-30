import "server-only";
import { tenantDb } from "@/lib/tenancy/db";
import { selectChannelsForGroup } from "@/lib/dispatch/engine";
import { bumpChannelUsage } from "@/lib/dispatch/counters";
import { getDriver } from "./registry";
import { resolveConfig } from "./credentials";
import { saveMedia } from "./media";
import type { FaxDocument, FaxInboundEvent } from "./types";

export type FaxSendArgs = {
  tenantId: string; // 所属租户（必填）：分组/渠道只在本租户内查找
  group?: string; // 传真分组编号（FAX 方式）
  channelId?: string; // 指定渠道（优先于 group）
  to: string;
  from?: string;
  document: FaxDocument;
  apiKeyId?: string;
  requestIp?: string;
};

export type FaxSendOutcome = {
  ok: boolean;
  jobId?: string;
  providerJobId?: string;
  status?: string;
  error?: string;
  info?: string;
  httpStatus?: number;
};

/** 发传真：按分组容灾顺序逐渠道尝试，失败自动换下一个。 */
export async function sendFax(args: FaxSendArgs): Promise<FaxSendOutcome> {
  const { to, from, document } = args;
  if (!to) return { ok: false, error: "缺少接收号码 / missing recipient", httpStatus: 400 };
  if (!document?.bytes && !document?.url) {
    return { ok: false, error: "缺少传真文档 / missing document", httpStatus: 400 };
  }

  const db = tenantDb(args.tenantId);
  let channels: { id: string; provider: string; config: string; name: string }[] = [];
  if (args.channelId) {
    const ch = await db.channel.findFirst({ where: { id: args.channelId } });
    if (!ch || !ch.enabled) return { ok: false, error: "渠道不存在或已停用 / channel not found", httpStatus: 404 };
    channels = [ch];
  } else if (args.group) {
    const group = await db.channelGroup.findFirst({ where: { code: args.group } });
    if (!group) return { ok: false, error: `分组不存在: ${args.group}`, httpStatus: 404 };
    if (!group.enabled) return { ok: false, error: `分组已停用: ${args.group}`, httpStatus: 400 };
    if (group.method !== "FAX") return { ok: false, error: `分组 ${args.group} 不是传真分组`, httpStatus: 400 };
    const ordered = await selectChannelsForGroup(group.id, args.tenantId);
    if (!ordered || ordered.length === 0) return { ok: false, error: `分组无可用渠道: ${args.group}`, httpStatus: 400 };
    channels = ordered;
  } else {
    return { ok: false, error: "必须提供 group（分组编号）或 channelId", httpStatus: 400 };
  }

  // 出站文档落盘备查（url 型不落盘）
  let mediaPath: string | null = null;
  let mediaType: string | null = null;
  if (document.bytes) {
    try {
      const saved = await saveMedia(document.bytes, document.contentType);
      mediaPath = saved.relPath;
      mediaType = saved.contentType;
    } catch {
      /* 落盘失败不阻断发送 */
    }
  }

  const errors: string[] = [];
  for (const ch of channels) {
    const driver = getDriver(ch.provider);
    if (!driver?.sendFax) {
      errors.push(`${ch.name}: 该渠道不支持传真发送`);
      continue;
    }
    const config = resolveConfig(ch.config);
    const r = await driver.sendFax(config, { to, from, document });

    const job = await db.faxJob
      .create({
        data: {
          direction: "OUTBOUND",
          status: r.ok ? (r.status ?? "QUEUED") : "FAILED",
          channelId: ch.id,
          groupCode: args.group ?? null,
          provider: ch.provider,
          toNumber: to,
          fromNumber: from ?? config.from ?? null,
          pages: r.pages ?? null,
          mediaPath,
          mediaType,
          providerJobId: r.providerJobId ?? null,
          error: r.ok ? null : (r.error ?? "failed").slice(0, 500),
          apiKeyId: args.apiKeyId ?? null,
          requestIp: args.requestIp ?? null,
        },
      })
      .catch(() => null);

    await db.channel
      .update({ where: { id: ch.id }, data: { usageCount: { increment: 1 }, lastUsedAt: new Date() } })
      .catch(() => {});
    await bumpChannelUsage(ch.id, Date.now(), args.tenantId).catch(() => {}); // LEAST_USED 的近期用量

    if (r.ok) {
      return { ok: true, jobId: job?.id, providerJobId: r.providerJobId, status: r.status ?? "QUEUED", info: r.info };
    }
    errors.push(`${ch.name}: ${r.error ?? "failed"}`);
  }

  return { ok: false, error: `发送失败 → ${errors.join(" | ")}`.slice(0, 500), httpStatus: 502 };
}

/** 持久化入站事件：状态事件回填出站任务；收到新传真则落盘建 INBOUND 记录。 */
export async function recordFaxInbound(
  channel: { id: string; provider: string; tenantId: string },
  event: FaxInboundEvent,
): Promise<string | null> {
  if (event.type === "status") {
    if (event.providerJobId) {
      // 只回填本渠道所属租户的任务，防止伪造的 providerJobId 串改别的租户
      await tenantDb(channel.tenantId).faxJob
        .updateMany({
          where: { providerJobId: event.providerJobId, direction: "OUTBOUND" },
          data: {
            status: event.status,
            pages: event.pages ?? undefined,
            error: event.error ?? undefined,
          },
        })
        .catch(() => {});
    }
    return null;
  }

  let mediaPath: string | null = null;
  let mediaType: string | null = null;
  if (event.media?.bytes) {
    try {
      const s = await saveMedia(event.media.bytes, event.media.contentType);
      mediaPath = s.relPath;
      mediaType = s.contentType;
    } catch {
      /* ignore */
    }
  }

  const job = await tenantDb(channel.tenantId).faxJob
    .create({
      data: {
        direction: "INBOUND",
        status: "RECEIVED",
        channelId: channel.id,
        provider: channel.provider,
        toNumber: event.to ?? null,
        fromNumber: event.from ?? null,
        pages: event.pages ?? null,
        mediaPath,
        mediaType,
        providerJobId: event.providerJobId ?? null,
      },
    })
    .catch(() => null);
  return job?.id ?? null;
}
