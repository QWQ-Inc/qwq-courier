import "server-only";
import type { ChannelConfig, DispatchPayload, SendOptions, SendResult } from "../types";
import { networkFailure, permanentByHttpStatus } from "../classify";

// Photon（photon.codes）统一消息 —— 一个 provider 覆盖 iMessage/SMS/WhatsApp/WhatsApp Business/Telegram/Email。
// 详见 docs/photon-integration-plan.md。
//
// ⚠️ 参考适配器：发送端点 `POST /v1/projects/{projectId}/messages` 来自 Photon Beta 文档（已确认）；
//    「发起新会话」用到的 createOrGetUser / createOrGetSpace 的**原始 HTTP 路径**文档未明确给出，
//    下方按 REST 约定实现并标注，接入前请对照 https://api.photon.codes/openapi.json 核实（Beta 近月仍在改）。
// 安全：固定域名 api.photon.codes（无用户可控 URL / 无 SSRF 面）；apiToken 仅放 Authorization 头，绝不回显。
//
// 用法两种：
//  1) 回复/已知会话（最稳，端点已确认）：配置里填 spaceId（+ 可选 senderId），直接投递到该会话。
//  2) 发起新会话：留空 spaceId，payload.to = 收信人 handle；按 platform 建用户+会话再发
//     （注意 Photon 侧：共享线只能在对方先私信后回复，主动发起需专属线/Business 档）。

const DEFAULT_API_VERSION = "2026-07-01";

type PhotonErr = { code?: string; title?: string; detail?: string; requestId?: string };

function base(projectId: string): string {
  return `https://api.photon.codes/v1/projects/${encodeURIComponent(projectId)}`;
}

async function photonFetch(
  url: string,
  token: string,
  apiVersion: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "Photon-Version": apiVersion,
    },
    body: JSON.stringify(body),
    cache: "no-store",
    redirect: "error",
    signal,
  });
  const data = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data };
}

function errText(status: number, data: unknown): string {
  const e = data as PhotonErr | null;
  if (e && (e.detail || e.title || e.code)) {
    return [e.code, e.title, e.detail].filter(Boolean).join(" · ").slice(0, 300);
  }
  return `HTTP ${status}`;
}

export async function sendPhoton(
  config: ChannelConfig,
  payload: DispatchPayload,
  opts: SendOptions = {},
): Promise<SendResult> {
  const projectId = (config.projectId || "").trim();
  const token = (config.apiToken || "").trim();
  if (!projectId) return { ok: false, error: "缺少 projectId / Missing projectId" };
  if (!token) return { ok: false, error: "缺少 API Token / Missing API token" };

  const platform = (config.platform || "").trim();
  const apiVersion = (config.apiVersion || "").trim() || DEFAULT_API_VERSION;
  const senderId = (config.senderId || "").trim() || undefined;
  const spaceId = (config.spaceId || "").trim() || undefined;

  const content = { type: "text", format: "plain", text: payload.content ?? "" };

  try {
    // 目标会话：优先配置里的 spaceId；否则按 handle 发起新会话。
    let targetSpaceId = spaceId;

    if (!targetSpaceId) {
      const handle = (payload.to || "").trim();
      if (!handle) {
        return {
          ok: false,
          error: "未配置 spaceId 且缺少收信人 handle（payload.to）/ No spaceId and no recipient handle",
        };
      }
      if (!platform) return { ok: false, error: "发起新会话需指定 platform / platform required to start a conversation" };

      // --- 发起新会话（端点路径按 REST 约定；接入前对照 openapi.json 核实）---
      const u = await photonFetch(`${base(projectId)}/users`, token, apiVersion, { handle, platform }, opts.signal);
      if (!u.ok) return { ok: false, error: `createOrGetUser: ${errText(u.status, u.data)}`, info: "verify path vs openapi.json" };
      const userId = (u.data as { id?: string } | null)?.id;
      if (!userId) return { ok: false, error: "createOrGetUser 未返回用户 id / no user id returned" };

      const participantIds = senderId ? [senderId, userId] : [userId];
      const s = await photonFetch(`${base(projectId)}/spaces`, token, apiVersion, { platform, participantIds }, opts.signal);
      if (!s.ok) return { ok: false, error: `createOrGetSpace: ${errText(s.status, s.data)}`, info: "verify path vs openapi.json" };
      // 202 = 异步建会话；同步返回时取 id
      targetSpaceId = (s.data as { id?: string } | null)?.id;
      if (!targetSpaceId) {
        return {
          ok: false,
          error: "会话创建为异步（需监听 space.created 事件后再发）/ space creation is async — listen for space.created",
          info: "Photon 返回 202：建会话是异步的，入站事件接入后可改为事件驱动重试",
        };
      }
    }

    // --- 发送（端点已确认）---
    const msgBody: Record<string, unknown> = { spaceId: targetSpaceId, content };
    if (senderId) msgBody.senderId = senderId;
    const r = await photonFetch(`${base(projectId)}/messages`, token, apiVersion, msgBody, opts.signal);
    // 202 = 已受理异步投递（成功提交，非已送达）
    if (r.status === 202 || r.ok) {
      const id = (r.data as { id?: string } | null)?.id;
      return { ok: true, info: id ? `messageId=${id} (accepted/202)` : "accepted", providerMessageId: id };
    }
    return {
      ok: false,
      error: errText(r.status, r.data),
      code: String(r.status),
      permanent: permanentByHttpStatus(r.status),
    };
  } catch (e) {
    return networkFailure(e);
  }
}
