import "server-only";
import { tenantDb } from "@/lib/tenancy/db";
import { selectChannelsForGroup } from "@/lib/dispatch/engine";
import { bumpChannelUsage } from "@/lib/dispatch/counters";
import { getDriver } from "./registry";
import { resolveConfig } from "./credentials";
import { saveMedia } from "./media";
import type { VoiceInboundEvent, RealtimeGrant, RealtimeGrantContext } from "./types";

// 语音编排（镜像 fax.ts）：发起出站、签发软电话凭证、持久化入站事件到 CDR。
// 真正的 RTP/SRTP 永不过此处；这里只建/更新 VoiceCall 记录并调驱动的控制面方法。

export type VoiceCallArgs = {
  tenantId: string; // 所属租户（必填）：分组/渠道只在本租户内查找
  group?: string; // VOICE 分组编号
  channelId?: string; // 指定渠道（优先于 group）
  to: string;
  from?: string;
  userExtension?: string;
  apiKeyId?: string;
  userId?: string;
  requestIp?: string;
};

export type VoiceCallOutcome = {
  ok: boolean;
  callId?: string;
  providerCallId?: string;
  status?: string;
  error?: string;
  info?: string;
  httpStatus?: number;
};

/** 发起出站通话：按分组容灾顺序逐渠道尝试，失败自动换下一个。 */
export async function originateVoiceCall(args: VoiceCallArgs): Promise<VoiceCallOutcome> {
  const { to, from } = args;
  if (!to) return { ok: false, error: "缺少被叫号码 / missing callee", httpStatus: 400 };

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
    if (group.method !== "VOICE") return { ok: false, error: `分组 ${args.group} 不是语音分组`, httpStatus: 400 };
    const ordered = await selectChannelsForGroup(group.id, args.tenantId);
    if (!ordered || ordered.length === 0) return { ok: false, error: `分组无可用渠道: ${args.group}`, httpStatus: 400 };
    channels = ordered;
  } else {
    return { ok: false, error: "必须提供 group（分组编号）或 channelId", httpStatus: 400 };
  }

  const errors: string[] = [];
  for (const ch of channels) {
    const driver = getDriver(ch.provider);
    if (!driver?.originateCall) {
      errors.push(`${ch.name}: 该渠道不支持语音外呼`);
      continue;
    }
    const config = resolveConfig(ch.config);
    const r = await driver.originateCall(config, {
      to,
      from: from ?? config.photonDid,
      userExtension: args.userExtension ?? "api",
    });

    const call = await db.voiceCall
      .create({
        data: {
          direction: "OUTBOUND",
          status: r.ok ? "RINGING" : "FAILED",
          channelId: ch.id,
          groupCode: args.group ?? null,
          provider: ch.provider,
          toNumber: to,
          fromNumber: from ?? config.photonDid ?? null,
          userExtension: args.userExtension ?? null,
          userId: args.userId ?? null,
          providerCallId: r.providerCallId ?? null,
          error: r.ok ? null : (r.error ?? "failed").slice(0, 500),
          apiKeyId: args.apiKeyId ?? null,
          requestIp: args.requestIp ?? null,
          startedAt: new Date(),
        },
      })
      .catch(() => null);

    await db.channel
      .update({ where: { id: ch.id }, data: { usageCount: { increment: 1 }, lastUsedAt: new Date() } })
      .catch(() => {});
    await bumpChannelUsage(ch.id, Date.now(), args.tenantId).catch(() => {}); // LEAST_USED 的近期用量

    if (r.ok) {
      return { ok: true, callId: call?.id, providerCallId: r.providerCallId, status: "RINGING", info: r.info };
    }
    errors.push(`${ch.name}: ${r.error ?? "failed"}`);
  }

  return { ok: false, error: `外呼失败 → ${errors.join(" | ")}`.slice(0, 500), httpStatus: 502 };
}

/** 为登录用户签发软电话短时效凭证（B1：仅 iceServers）。 */
export async function issueVoiceGrant(
  tenantId: string,
  channelId: string,
  ctx: RealtimeGrantContext,
): Promise<{ ok: boolean; grant?: RealtimeGrant; error?: string; httpStatus?: number }> {
  const ch = await tenantDb(tenantId).channel.findFirst({ where: { id: channelId } });
  if (!ch || !ch.enabled) return { ok: false, error: "渠道不存在或已停用 / channel not found", httpStatus: 404 };
  const driver = getDriver(ch.provider);
  if (!driver?.issueRealtimeGrant) return { ok: false, error: "该渠道不支持软电话凭证 / not supported", httpStatus: 400 };
  const config = resolveConfig(ch.config);
  try {
    const grant = await driver.issueRealtimeGrant(config, ctx);
    return { ok: true, grant };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "签发失败", httpStatus: 500 };
  }
}

/** 持久化入站事件：来电建 INBOUND CDR；状态事件回填（含录音落盘）。镜像 recordFaxInbound 两分支。 */
export async function recordVoiceInbound(
  channel: { id: string; provider: string; tenantId: string },
  event: VoiceInboundEvent,
): Promise<string | null> {
  const db = tenantDb(channel.tenantId);
  if (event.type === "incoming") {
    const call = await db.voiceCall
      .create({
        data: {
          direction: "INBOUND",
          status: "RINGING",
          channelId: channel.id,
          provider: channel.provider,
          fromNumber: event.from ?? null,
          toNumber: event.to ?? null,
          providerCallId: event.providerCallId ?? null,
          startedAt: new Date(),
        },
      })
      .catch(() => null);
    return call?.id ?? null;
  }

  // status：回填已有记录（出/入站皆可能）
  if (!event.providerCallId) return null;

  // 带录音引用时，驱动拉流后落盘
  let recordingPath: string | null = null;
  let recordingType: string | null = null;
  if (event.recordingRef) {
    const driver = getDriver(channel.provider);
    if (driver?.fetchVoiceMedia) {
      try {
        const ch = await db.channel.findFirst({ where: { id: channel.id } });
        const config = ch ? resolveConfig(ch.config) : {};
        const bytes = await driver.fetchVoiceMedia(config, event.recordingRef);
        if (bytes) {
          const s = await saveMedia(bytes, "audio/wav");
          recordingPath = s.relPath;
          recordingType = s.contentType;
        }
      } catch {
        /* 落盘失败不阻断状态回填 */
      }
    }
  }

  const answered = event.status === "ANSWERED";
  const ended = event.status === "ENDED" || event.status === "FAILED" || event.status === "NO_ANSWER" || event.status === "BUSY";
  // 只回填本渠道所属租户的通话记录
  await db.voiceCall
    .updateMany({
      where: { providerCallId: event.providerCallId },
      data: {
        status: event.status,
        durationSec: event.durationSec ?? undefined,
        error: event.error ?? undefined,
        recordingPath: recordingPath ?? undefined,
        recordingType: recordingType ?? undefined,
        answeredAt: answered ? new Date() : undefined,
        endedAt: ended ? new Date() : undefined,
      },
    })
    .catch(() => {});
  return null;
}
