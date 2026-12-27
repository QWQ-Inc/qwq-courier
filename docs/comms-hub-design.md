# QWQCourier → 通讯中枢（Comms Hub）：传真 / SIP 电话 / 呼叫中心 / 移动端
## 架构与实施方案（综合 6 维调研）

> 本文综合了 codebase / voice / fax / integration / mobile / callcenter 六份维度调研，并对关键文件做了二次核验（文中行号均来自真实代码）。目标：把现在的"消息分发工具"升级为一个 **provider-agnostic（不绑死任何服务商）、开源可自建、也可挂商用云** 的通讯中枢，支持传真收发、SIP 双向通话/呼叫中心，并提供网页端 + iOS + Android 软电话。

---

## 1. 决策摘要（给负责人看，大白话版）

### 1.1 一句话定位转变
从「**一次性把一条文本消息发出去**」的分发器，升级为「**既能发、也能收、还能实时通话**」的通讯中枢。短信/邮件/webhook 那套"发完就结束"的模型继续保留；传真和电话是**全新的两类能力**，带来三样现在完全没有的东西：**入站（别人发给我们）、异步（要等几秒到几分钟才有结果）、实时（一通电话活着好几分钟）**。

### 1.2 整体架构：一刀切成"轻的"和"重的"两半

```
          ┌───────────────── 控制面 / 大脑（仍是现在这个 Next.js 应用）─────────────────┐
  用户/API │  渠道与服务商配置 · 发传真 · 签发软电话临时凭证 · 接收服务商回调(webhook)     │
  网页/App │  通话/传真记录(CDR) · 文件指针 · 权限 · UI 页面                              │
          └───────────────────────────────┬──────────────────────────────────────────┘
                                           │ 只走 HTTP/REST/Webhook（请求-响应，轻）
                     ┌─────────────────────┴──────────────────────┐
                     ▼                                             ▼
      ┌──────────────────────────┐              ┌──────────────────────────────────────┐
      │  A路：服务商云代劳媒体       │              │  B路：自建媒体服务器（重家伙，常驻）       │
      │  （Telnyx/Sinch 传真API、   │              │  FreeSWITCH / Kamailio+rtpengine /     │
      │   WebRTC 直连、Call-Control）│              │  Asterisk / jambonz + coturn(TURN)     │
      │  我方零常驻实时组件          │              │  跑 SIP 信令 + RTP/SRTP 语音流 + T.38   │
      └──────────────────────────┘              └──────────────────────────────────────┘
```

**核心铁律：真正的语音/传真媒体流（RTP、SRTP、T.38）永远不经过这个 Next.js 应用。** Next.js 只做"大脑和账本"，不碰"电话线"。

### 1.3 轻的能很快做 vs 必须常驻运维的"重家伙"

| 能力 | 归属 | 能不能塞进现在的应用？ | 需要新常驻组件吗？ |
|---|---|---|---|
| 传真**发送**（云传真 API，如 Telnyx/Sinch） | 控制面 | ✅ 能，很快 | 否 |
| 传真**接收**（服务商回调 webhook） | 控制面 | ✅ 能 | 否（但要存文件） |
| 网页软电话 — **WebRTC 直连服务商云** | 控制面只发凭证 | ✅ 能 | 否（媒体在服务商） |
| 外呼/挂断 — **Call-Control REST + webhook** | 控制面 | ✅ 能 | 否 |
| 坐席在线状态、来电实时推送到网页 | — | ⚠️ 勉强（单实例 SSE） | **是**（常驻 WebSocket；多副本要 Redis） |
| **自建 SIP 中继 / T.38 传真 / 呼叫中心排队混音** | 媒体面 | ❌ 绝对不行 | **是**（独立媒体服务器 + coturn，k8s 特殊网络） |
| iOS/Android 来电唤醒 | — | 控制面发推送 | **是**（APNs VoIP / FCM 依赖） |

一句话：**传真收发 + 网页软电话（直连服务商云）可以很快做，基本不动现有基建；呼叫中心和自建 SIP 是"重家伙"，需要在 Next.js 之外单独跑有状态的实时服务。**

### 1.4 关键取舍
1. **"开源不绑死" vs "运维成本"**：用户要求"abc 都要支持（开源项目），但要做好集成"。结论是 **双轨**：默认走服务商云（零自建、最省心），同时提供一套可完全自建的参考实现（FreeSWITCH/Kamailio 等）作为**可选的独立部署件**，运行期可切换。自建那套是真正的"重家伙"。
2. **同步 vs 异步**：现在发消息是"发完立刻知道成没成"。传真/外呼是"先排队、几秒~几分钟后服务商回调才知道终态"。必须引入"任务 + 状态机 + 回调回填"，不能硬套现在的一次性结果模型。
3. **SQLite 单实例 vs 实时规模化**：现在是"单实例 + SQLite + 重启即重建(Recreate)"。这套**扛不住实时通话**（重启掉线所有在途通话、无法多副本共享在线状态）。语音/呼叫中心规模化基本要求切 **Postgres + Redis**（项目已内置 `@prisma/adapter-pg`）。
4. **移动端的"开源悖论"**：苹果 APNs 推送证书、安卓 FCM 都绑定到具体 App 包名和开发者账号。开源项目**无法用一个官方 App 连所有自建服务端**。要么每个部署方用自己的账号出"自有品牌 App"，要么做共享推送中继（有信任/隐私问题）。

### 1.5 需要负责人拍板的事（按重要性排序）
1. **🔴 要不要在 k8s 上自建媒体服务器？** 这是最大的分水岭。
   - **不自建**（推荐先走）：只接"给 WebRTC SDK / Call-Control REST / 传真 HTTP API"的服务商 → 我方零常驻实时组件，架构基本不变。
   - **自建**：接"只给传统 SIP 中继"的服务商 → 必须上 FreeSWITCH/Kamailio+rtpengine + coturn，作为独立 StatefulSet/DaemonSet（很可能 hostNetwork、开一大段 UDP 端口），运维复杂度和成本是**阶跃式上升**。
2. **🟠 是否接受从 SQLite 升级到 Postgres + 引入 Redis + 对象存储？** 语音/呼叫中心规模化的前提。传真/网页软电话阶段可暂不升，但要提前规划。
3. **🟠 录音/传真文档存哪里、留存多久？** 这是大二进制 + 敏感 PII，不能进 SQLite 卷。需要对象存储（S3 兼容/MinIO）或独立卷，并定合规留存策略。
4. **🟡 移动端分发策略**：官方出一个可配置服务端地址的通用 App（+ 共享推送中继），还是每个运营方用自有 Apple/Google 账号出品牌 App？谁持有 APNs/FCM 凭证？
5. **🟡 呼叫中心规模**：要不要 IVR/排队/转接/坐席状态/督导监听？目标并发坐席数、并发通话数？这直接决定媒体节点容量和选型。

### 1.6 开源许可证红线速览（详见 §7）
- ✅ **可以直接打包进本项目（MIT）的**：SIP.js、JsSIP、react-native-webrtc、flutter_webrtc、dart-sip-ua、flutter_callkit_incoming（均 MIT）、@twilio/voice-sdk（Apache-2.0）、react-native-callkeep（ISC）。
- ⚠️ **只能作为独立进程/容器、经网络协议（SIP/ESL/ARI/webhook）调用，绝不链接或打进主镜像的**：FreeSWITCH（MPL-1.1）、Asterisk（GPLv2）、Janus（GPLv3）、Kamailio（GPLv2+）、rtpengine（GPL-3.0）。进程隔离下 MIT 主仓保持干净。
- ⚠️ **文档转换**：优先 libtiff（BSD）+ poppler（GPLv2）；Ghostscript/MuPDF 是 **AGPL 或商用**，若打进核心镜像会波及整个应用，建议做成可选的独立 sidecar。
- 🚫 **上架有摩擦、尽量避开的**：原生 SIP 栈 Linphone（AGPLv3）、PJSIP（GPLv2 双授权）——App Store 对 GPL/AGPL 历史上有真实下架先例（VLC 案）。移动端优先用 permissive 的 WebRTC 栈。

---

## 2. Provider-agnostic 驱动中台

### 2.1 为什么要先统一（这是"做好集成"的地基）
现在"加一个新渠道类型"要同时改 **3 处分散的地方**，和"第三方可贡献 adapter"的目标冲突：
- **行为**：`src/lib/dispatch/senders.ts` 的 `SENDERS` 映射（L136-147）+ `runSender`（L149）。
- **UI 字段 + 归属**：`src/lib/constants.ts` 的 `PROVIDERS`（L26）/ `PROVIDER_FIELDS`（L79）/ `methodOfProvider`（L150）。

好消息是 **底层本来就有"注册表 + 纯函数驱动"的雏形**（`SENDERS: Record<provider, fn>`），我们只需把它"**能力化**"升级成一个自描述的统一驱动契约，而不是推倒重来。现有短信/邮件/webhook 驱动只是 `capabilities = {send:true}` 的特例，**零破坏迁移**。

### 2.2 统一驱动契约 `CommDriver`（接口草图）
新建 `src/lib/comm/`，用**一个自描述的驱动 + 能力声明 + 显式数组注册表**，取代分散的 SENDERS/PROVIDERS/PROVIDER_FIELDS/methodOfProvider。关键：**UI、派发、鉴权都按"能力(capability)"而非"方式(method)"自适应。**

```ts
// src/lib/comm/driver.ts （server-only，Node runtime——用到 crypto/net，不能进 Edge）
export interface CommDriver {
  readonly id: string;                 // 稳定 key = Channel.provider（向后兼容现有 VOLC/SMTP/...）
  readonly label: Bi;                  // 双语展示名
  readonly capabilities: CapabilityDescriptor[];
  readonly credentialSpec: CredentialField[];   // 配置表单字段（FieldDef 的超集，带 secret 标记）

  validateConfig(config: ResolvedConfig): ValidationResult;
  healthCheck(ctx: DriverContext): Promise<HealthResult>;

  // ① 出站（短信/邮件/webhook/传真发）——现有 SendResult 的超集，沿用现有派发引擎
  send?(ctx: DriverContext, payload: DispatchPayload): Promise<SendResult>;

  // ② 实时接入（语音 WebRTC / SIP 注册）——只签发短时效临时凭证，媒体不经我方
  issueRealtimeGrant?(ctx: DriverContext, opts: { identity: string; ttlSec?: number }): Promise<RealtimeGrant>;

  // ③ 入站（传真接收 / 来电 / 状态回调）——先验签再归一化
  verifyWebhook?(ctx: DriverContext, req: Request): Promise<boolean>;
  parseInbound?(ctx: DriverContext, req: Request): Promise<InboundEvent>;
  fetchMedia?(ctx: DriverContext, ref: MediaRef): Promise<Uint8Array>;  // 媒体 URL 会过期，拉取落盘（走 SSRF 校验）
}
```

### 2.3 能力发现 `CapabilityDescriptor`
驱动自己声明能干什么、需要什么基础设施；前端据此决定渲染"发送表单/传真收件箱/拨号软电话"，派发层据此选路，运维据 `realtime` 判断是否要起常驻服务。

```ts
export type Capability =
  | "sms-send" | "email-send" | "webhook-notify" | "im-notify"   // 现有四类能力化
  | "fax-send" | "fax-recv"
  | "voice-webrtc"   // 浏览器/移动端软电话，媒体直连服务商云（我方零常驻）
  | "voice-trunk"    // SIP 中继，需常驻媒体服务
  | "voice-pstn-in" | "voice-pstn-out";

export type Transport =
  | "rest-outbound"    // 我方 HTTP 推送（最贴合现有模型）
  | "inbound-webhook"  // 服务商回调我方
  | "webrtc-token"     // 我方签临时凭证，客户端直连服务商边缘
  | "sip-register" | "sip-trunk"   // SIP 注册型 / IP 中继型（需自建媒体）
  | "t38-gateway";     // 传真走 SIP/T.38

export type CapabilityDescriptor = {
  capability: Capability;
  transport: Transport;
  direction: "outbound" | "inbound" | "bidirectional";
  realtime: boolean;                   // true = 需要 Next.js 之外的常驻媒体/信令服务
  media: "none" | "audio" | "document";
};
```

### 2.4 凭证安全（复用现有 AES-256-GCM）
现状缺口：渠道凭证 `Channel.config` 目前是**明文 JSON**（`schema.prisma:80`，`channels.ts:250` 直接 `JSON.stringify`）。而项目已有现成的对称加密 `src/lib/hash.ts` 的 `encryptSecret`/`decryptSecret`（L45/L52，AES-256-GCM，密钥 = `sha256(AUTH_SECRET)`，密文格式 `iv.tag.enc` base64 以 `.` 连接），目前只用于受限 API key。

**方案**：`CredentialField` 增加 `secret: true` 标记；落库前对 secret 字段加密并加版本前缀 `enc:v1:`，读取时解密；非机密字段仍明文。这同时**顺手修复了"渠道凭证明文入库"的历史问题**。SIP 密码、传真 API Key 属长期高价值机密，必须加密。

```ts
// src/lib/comm/credentials.ts
export function serializeConfig(spec: CredentialField[], input: ResolvedConfig): string {
  const out: Record<string,string> = {};
  for (const f of spec) {
    const v = (input[f.key] ?? "").trim(); if (!v) continue;
    out[f.key] = f.secret ? `enc:v1:${encryptSecret(v)}` : v;   // 版本化，便于日后密钥轮换迁移
  }
  return JSON.stringify(out);
}
export function resolveConfig(raw: string): ResolvedConfig {
  const parsed = JSON.parse(raw || "{}") as Record<string,string>;
  const out: ResolvedConfig = {};
  for (const [k,v] of Object.entries(parsed))
    out[k] = v.startsWith("enc:v1:") ? (decryptSecret(v.slice(7)) ?? "") : v;  // 兼容旧明文
  return out;
}
```
> ⚠️ **AUTH_SECRET 一经使用不可更改**（见 `src/lib/secret.ts`）：用它派生的密钥加密大量长期 SIP/传真凭证后，轮换密钥会使**旧密文全不可解**。`enc:v1:` 前缀就是为未来密钥版本化 + 再加密迁移预留的。这也影响全站导入导出（见 §4.5）。

### 2.5 第三方如何贡献 adapter
- 在 `src/lib/comm/drivers/<driver-id>/index.ts` 实现一个 `CommDriver`（默认导出）。
- 在 `src/lib/comm/registry.ts` 的**显式数组**里 `import` 并加入（**不做运行时 fs 扫描**，保证 server-only 与 tree-shaking）。
- 配套：`CommDriver` 接口即契约文档、一个 mock/echo 模板驱动、`docs/CONTRIBUTING-DRIVERS.md`、以及一套共享的 **driver-conformance 测试**（校验 `credentialSpec` 与声明的 `capabilities` 一致）。
- 每个 adapter 的 README 标注**各自的许可证**（服务商 SDK 可能不同）。

### 2.6 与现有引擎的桥接（向后兼容、低风险）
`src/lib/dispatch/engine.ts` 的 `sendViaChannel`（L27）与 `runSender`（`senders.ts:149`）最小改动：
```ts
// runSender 改为 registry 优先，回落 legacy map（现有行为零变化）
const d = getDriver(provider);
if (d?.send) return d.send({ channelId, config: resolveConfig(raw), publicBaseUrl }, payload);
return LEGACY_SENDERS[provider]?.(config, payload) ?? { ok:false, error:`未知渠道类型 ${provider}` };
```
现有 10 个 sender 可先用 `legacy` 包装成 `{send:true}` 的 CommDriver，provider key 原样保留，分组容灾/加权轮询/限速/CallLog（`engine.ts` L77-164）全部不变。

---

## 3. 各子系统架构与 driver 接口

> 现有 `DispatchPayload`（`types.ts:5`）是纯文本、`content` 必填、无媒体字段；`SendResult`（L14）是同步终态、无 jobId/状态。两者都要做**向后兼容的可选扩展**（见 §4.2）。另注意命名陷阱：现有 `CallLog`（`schema.prisma:137`）是 **API 调用日志**，不是电话呼叫，电话/传真一律新建模型，别复用。

### 3.1 传真 Fax（收发都要）
**plain**：发传真 = 把 PDF 提交给服务商，它拨号传过去；收传真 = 别人发到我们的号码，服务商把 PDF 回调给我们。

**两种接入形态（driver 用 `transport` 能力位区分）：**
- **`http-api` 型（默认，能在 Next.js 内落地）**：发 = HTTP 提交 PDF（`media_url`/上传），立即返回 `jobId + QUEUED`，终态靠 webhook 回填；收 = 服务商回调入站 webhook。参考 adapter：**Telnyx**（`POST /v2/faxes`，webhook 状态 `fax.queued/.delivered/.failed`，入站媒体 URL **会过期需调 Refresh 端点**）、**Sinch**（原 Phaxio，入站为 `multipart/form-data`，支持 **HMAC-SHA256 签名验签**（Phaxio `X-Phaxio-Signature` / Sinch v3 `X-Sinch-Signature`），应优先验签而非 basic auth）。**不同服务商入站鉴权各异 → 每个 driver 各自验签（优先 HMAC 签名）。**
- **`sip-t38` 型（可选、独立部署的"瘦驱动"）**：不在 Node 里跑 SIP，把任务投给独立媒体服务（FreeSWITCH+GOfax.IP 或 HylaFAX+）。`requiresMediaServer = true`。

**⚠️ 关键事实**：**Twilio Programmable Fax 已于 2021-12-17 停服（错误码 34005）**，不能作为现行服务商设计，只能作迁移来源——这正好印证"传真必须 provider-agnostic"是硬需求。

**driver 接口要点**（`src/lib/comm/drivers/*/`，实现 `CommDriver` 的 `send/parseInbound/fetchMedia/pollStatus`）：
```ts
export type FaxJobStatus = "queued"|"converting"|"sending"|"delivered"|"failed"|"no_answer"|"busy"|"partial"|"received";
export type FaxInboundEvent =
  | { type:"status";   providerJobId:string; status:FaxJobStatus; pagesSent?:number; error?:string }
  | { type:"received"; providerCallId:string; from?:string; to?:string; pages?:number; mediaRef:MediaRef; receivedAt:string };
```
**文档格式**：传真要 TIFF「Class F」（G3/G4、1-bit 单色、水平 204dpi / 垂直 98 或 196 lpi）或 PDF。转换工具是原生二进制（libtiff BSD / poppler GPLv2，避开 AGPL 的 Ghostscript/MuPDF），**纯 JS 跑不了**，要打进镜像或做转换 sidecar（A 期若只做"收到传真→存 PDF"可先不转换）。

### 3.2 语音 Voice（双向通话）
**plain**：让网页/手机变成一个能打能接的"软电话"。

**三种接入形态（决定要不要自建实时设施）：**
| transport | 说明 | 我方要常驻组件吗 | 优先级 |
|---|---|---|---|
| `webrtc-direct` | 服务商给 SIP-over-WSS，浏览器用 JsSIP（首选）直连注册，**媒体完全不经我方** | 否（只签凭证） | ⭐ 先做 |
| `call-control-api` | 服务商托管媒体，我方只调 REST 外呼 + 收 webhook，**最贴合现有 HTTP 模型** | 否 | ⭐ 先做 |
| `sip-trunk` | 服务商只给传统 SIP 中继，**必须自建媒体网关/SBC 做 WebRTC↔SIP 桥接** | **是** | 后置、可选 |

**driver 接口**（`issueRealtimeGrant` 只发短时效凭证，`placeCall/hangup/handleWebhook` 走控制面）：
```ts
export type RealtimeGrant = {
  kind: "webrtc" | "sip";
  token?: string;                       // provider-sdk 模式
  sip?: { server:string; transport:"wss"|...; username?:string; authId?:string; shortLivedPassword?:string; realm?:string };
  iceServers?: { urls:string|string[]; username?:string; credential?:string }[];   // 含 coturn 时限凭证
  expiresAt: string;                    // 短时效、最小权限、可吊销——绝不下发长期 SIP 明文口令
};
```
- **网页端**：封装一个 `VoicePhone` 组件，同一套通话 UI 可驱动"服务商 WSS / 服务商 SDK / 自建 Kamailio WSS 边缘"。用 **JsSIP（首选，活跃维护 3.15.x；SIP.js 已实质停更于 0.21.2，不作首选）**。
- **TURN/STUN（coturn）**：几乎所有需要浏览器/移动端媒体的形态都要（NAT 穿透），项目要能签发 HMAC 时限 TURN 凭证。
- **自建媒体选型**（仅 sip-trunk）：FreeSWITCH（一体机、含 T.38，MPL）/ Kamailio+rtpengine（信令+媒体代理，最省 CPU、最易横扩，但组件最多，GPL）/ Asterisk（GPLv2）/ jambonz（MIT，自带 provider-agnostic，但近期有商业许可并存需确认）/ drachtio（MIT，Node 控制面贴合本技术栈，媒体仍需外挂 rtpengine）。

### 3.3 呼叫中心 Call Center
**plain**：在"能打能接"之上，加排队、分配坐席、转接、会议、录音、IVR 语音菜单、报表。

**最大分水岭：ACD（排队选路）谁来跑？** 用能力位 `acd: "provider" | "self"` 声明：
- **Provider 代劳**：Twilio TaskRouter（含 ACD）+ Studio（可视化 IVR）最省自建；Amazon Connect 全托管但最锁定；**Telnyx 只有 `enqueue/leave_queue` 原语、无 TaskRouter 式 ACD，排队选路要自建**。
- **自建**：Asterisk `app_queue` / ARI；FreeSWITCH `mod_callcenter`（含命名坐席/路由策略/tier 分级）。

**铁律**：把**路由策略和 IVR 流程存在本项目的中立模型里**再"编译"下发到各骨干，**绝不**把业务逻辑沉淀在 TaskRouter/Studio/Contact-Flows 等 provider 专有物里，否则 provider-agnostic 名存实亡。

**坐席在线状态（presence）在任何骨干下都是本项目自己的实时职责**：provider 事件只是输入，面向坐席工作台仍需自建 **常驻 WebSocket 推送 + 共享热状态（Redis）**，不能放内存（单实例 Recreate 会丢、多副本无法共享）。

坐席身份建议**复用现有 IAM**（`User.role=IAM` + `parentId` + `permissions`，`schema.prisma:15-41`），挂一个 `Agent` profile，而不是另起账号体系。

### 3.4 移动 App（iOS + Android）
**plain**：手机上的软电话。传真对移动端只是"上传/下载文件 + 查状态"的 REST，工作量远低于语音。

**选型**（全链路 permissive）：
- **React Native**（与现有 TS 栈对齐，可抽共享 `@qwqcourier/sdk`）：react-native-webrtc(MIT) + JsSIP(MIT, 首选) + react-native-callkeep(ISC) + react-native-voip-push-notification。
- **Flutter**（音频/通话 UX 更成熟）：flutter_webrtc + dart-sip-ua(MIT) + flutter_callkit_incoming(MIT)。
- 默认引擎 WebRTC + SIP-over-WSS；原生 SIP 栈（Linphone AGPLv3 / PJSIP GPLv2）作为**可选、许可证隔离**的引擎驱动，仅在必要且已购商业授权时启用。

**来电唤醒是硬骨头**（把"来电"从客户端问题变成**必须有服务端推送组件**）：
- **iOS**：收到 PushKit VoIP push 必须在回调返回前 `reportNewIncomingCall` 报给 CallKit，否则系统终止 App；iOS16 起无 `unrestricted-voip` entitlement 的 App，其 PushKit 推送受频率限制（真正硬约束是"每个 push 必须上报 CallKit"）；**中国区 App Store 必须停用 CallKit（2018 起）**——国内服务商场景几乎必踩，需出"去 CallKit"降级构建。
- **Android**：targetSdk 34+ 必须声明前台服务类型 `phoneCall` + `FOREGROUND_SERVICE_PHONE_CALL`；FCM 高优先级消息可豁免后台启前台服务；**国内 Android 普遍收不到 FCM**，需接小米/华为/OPPO/vivo 推送或自建长连。
- **开源分发约束**：APNs VoIP 证书绑 bundle id、FCM 绑 Firebase 项目 → 见 §1.4 的"开源悖论"。

---

## 4. 数据模型变更要点（对齐现有 Prisma / 渠道约定）

### 4.1 字符串约定不动 → 新增取值**零迁移**
`schema.prisma` 顶部注释明确：SQLite 不支持枚举，`method`/`provider` 都是**自由字符串列**（`ChannelGroup.method` L59、`Channel.provider` L78、`Template.method` L98、`CallLog.method` L143），应用层用 `constants.ts` + zod 约束。因此**只新增 `METHODS.FAX`/`METHODS.VOICE` 和新 provider 取值，不需要任何数据库迁移**——直接吃新字符串。
> 只有**新增模型**（号码/传真任务/通话）才需要 migration。

### 4.2 派发载荷/结果扩展（向后兼容，全部可选字段）
```ts
// src/lib/dispatch/types.ts
export type DispatchPayload = {
  to?: string; subject?: string; content: string;   // content 保持必填，老调用零影响
  variables?: Record<string,string>; templateCode?: string;
  mediaUrls?: string[];                              // 新增：传真文档(PDF/TIFF)、放音文件
  kind?: "MESSAGE" | "FAX" | "VOICE_CALL";           // 新增：区分载荷语义，默认 MESSAGE
};
export type SendResult = {
  ok: boolean; error?: string; info?: string;
  jobId?: string;                                    // 新增：服务商异步任务 ID
  status?: "QUEUED"|"SENDING"|"DELIVERED"|"FAILED"|"RINGING"|"ANSWERED";  // 新增：初始态
};
```
> 加 `mediaUrls` 会触及所有 sender 的类型签名，但因是可选字段，现有实现不受影响。

### 4.3 新增 Prisma 模型（字段级建议）
```prisma
/// 已开通的号码（DID/传真号），入站归属
model PhoneNumber {
  id String @id @default(cuid())
  channelId String; channel Channel @relation(fields:[channelId], references:[id], onDelete: Cascade)
  e164 String @unique
  capabilities String @default("[]")   // JSON: ["FAX","VOICE"]
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
}
/// 传真收发任务（异步 + 回调更新）—— A 期核心
model FaxJob {
  id String @id @default(cuid())
  direction String                      // INBOUND | OUTBOUND
  channelId String?; providerJobId String?
  fromNo String?; toNo String?; pages Int?
  mediaRef String?                      // 对象存储/独立卷的指针，不存二进制本体
  status String                         // queued|converting|sending|delivered|failed|received|...
  errorMsg String?
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  @@index([status]) @@index([createdAt])
}
/// 通话 CDR（B 期起）—— 电话是有状态会话，CallLog 不适用
model VoiceCall {   // 亦可命名 CallSession
  id String @id @default(cuid())
  direction String; channelId String?; providerCallId String?
  fromNo String?; toNo String?
  status String                         // RINGING|ANSWERED|BUSY|FAILED|ENDED
  startedAt DateTime?; answeredAt DateTime?; endedAt DateTime?; durationSec Int?
  recordingRef String?
  createdAt DateTime @default(now())
  @@index([createdAt])
}
/// 移动端推送令牌（D 期）
model DeviceToken {
  id String @id @default(cuid())
  userId String; platform String        // IOS_APNS_VOIP | ANDROID_FCM | XIAOMI | ...
  token String; bundleId String; env String  // sandbox|prod
  createdAt DateTime @default(now())
  @@unique([platform, token])
}
```
**呼叫中心（C 期）再加**：`Agent`、`AgentState`（热态建议另存 Redis）、`Queue`、`QueueMember`、`Call`（含 queueId/agentId/parentCallId/waitSec/talkSec）、`CallEvent`（追加式时间线、`eventId @unique` 做幂等、高写入优先 Postgres）、`Recording`（storageRef/consentObtained/retentionUntil/encrypted）、`Ticket`（跨渠道工单）。

### 4.4 Channel.config 加密
见 §2.4：secret 字段落库前 `enc:v1:` 加密。`collectConfig`（`channels.ts:216`）改为用 driver 的 `credentialSpec` + `serializeConfig`。

### 4.5 ⚠️ data-io.ts 必须同步（否则备份不完整）
`src/lib/data-io.ts` 是**手写模型清单 + 固定外键顺序 upsert**：
- **只加 method/provider 字符串 → 零改动**。
- **新增模型必须同步加入**：`exportAllData`（L35-43 的 `Promise.all` + L50-58 的 `data`）和 `importAllData`（按外键依赖顺序，Channel 之后加 `PhoneNumber`→`FaxJob`/`VoiceCall`；replace 分支 L126-139 的反序删除也要加），否则备份/迁移丢数据。
- **加密的副作用**：导出的密文绑定当前 `AUTH_SECRET`，换实例迁移时若不带同一密钥则不可解——需明确导出策略（要求目标实例同 `AUTH_SECRET`，或导出时再加密）。
- **录音/传真文档是大二进制 + PII**，不进 DB，也不进现有导出；需单独的脱敏/加密备份与访问控制策略。

---

## 5. 分期路线 A / B / C / D（按基础设施重量递增）

### A 期 —— 通讯中台地基 + 传真收发（HTTP-API 型）
- **交付物**：统一 `CommDriver` 契约 + 能力模型 + 显式注册表（`src/lib/comm/`）；凭证加密（`enc:v1:`）；**传真发送 + 接收**（Telnyx、Sinch 两个样例 adapter 证明 provider-agnostic）；入站 webhook 基础设施（各自验签 + 幂等）；传真收件箱/任务列表 UI；新模型 `PhoneNumber`/`FaxJob`；data-io 同步。
- **依赖**：无新外部组件。
- **基础设施**：仍是"一个 Next.js 应用 + 数据库"，契合现有单实例 + SQLite。唯一新增：**传真 PDF 存储**（建议独立卷或对象存储，A 期可先用独立 PVC 路径起步）。
- **风险**：异步状态机若套错会丢中间态；入站 webhook 是新公开攻击面（必须验签 + 限速）；媒体 URL 过期要及时抓取；AGPL 转换器若引入要法务复核（A 期尽量不做格式转换）。

### B 期 —— 网页软电话 + 零自建媒体的语音
- **交付物**：`voice-webrtc` + `call-control-api` 两种 driver；`issueRealtimeGrant` 临时凭证签发端点；网页 `VoicePhone`（JsSIP 首选）；外呼/挂断 REST + 通话事件 webhook；`VoiceCall` CDR 模型；拨号盘 + 通话记录 UI；**把授权从 method 粒度升级到 capability 粒度**（`keyAllowsMethod`→`keyAllowsCapability`，`connect.ts` scope 升级，带旧值映射）。
- **依赖**：选定一个"给 WebRTC SDK / Call-Control REST"的服务商。
- **基础设施**：**首次引入常驻实时组件** —— 一个常驻 WebSocket/SSE 服务推送来电/在线状态；**TURN（coturn）**；写放大（状态回调/CDR）可能需切 **Postgres**（已内置 pg 适配器）。媒体仍在服务商云，我方不自建媒体服务器。
- **风险**：单实例 Recreate 不适合持长连接；浏览器软电话强制 WSS + DTLS-SRTP（证书管理）；首选 JsSIP（SIP.js 已停更于 0.21.2）；维护活跃度需锁版本核实。

### C 期 —— 自建 SIP/媒体骨干（sip-trunk / T.38）+ 呼叫中心
- **交付物**：`sip-trunk` 瘦驱动（走 ESL/ARI/RPC + webhook）；T.38 传真驱动；ACD/队列/转接/会议/录音/IVR；呼叫中心模型（Agent/Queue/Call/CallEvent/Recording/Ticket）；督导（whisper/barge）。
- **依赖**：**自建媒体服务器**（FreeSWITCH / Kamailio+rtpengine / Asterisk / jambonz 之一）+ coturn + 对象存储。
- **基础设施**：**重家伙**。媒体服务器作为独立 StatefulSet/DaemonSet（很可能 hostNetwork/NodePort、固定 UDP 端口段），单独扩缩容与滚动升级（非 Recreate）；**Redis**（presence/队列/幂等热态）；**Postgres**（CallEvent 高写入）；录音对象存储。
- **风险**：k8s 实时媒体是最大难点（NAT 改 5-tuple 断媒体、UDP 端口、防盗打、紧急呼叫合规）；GPL/MPL 许可证边界；录音合规（双向同意/留存/加密/跨境）；容量规划（每路通话占媒体 CPU + 端口）。

### D 期 —— 移动 App（iOS + Android）
- **交付物**：RN/Flutter 软电话 App（复用 B 期凭据签发接口与共享 SDK）；`DeviceToken` 模型；APNs VoIP / FCM 推送端点；CallKit/ConnectionService 集成；**中国区去 CallKit 降级包 + 国内厂商推送**；开源分发脚本（各运营方出自有品牌 App）。移动端传真 = 文件上传/下载 + 状态查询（复用 A 期）。
- **依赖**：各自 Apple 开发者账号 + Firebase/APNs 凭证；国内推送通道。
- **基础设施**：APNs AuthKey/FCM 凭证管理；来电投递的在线状态扇出（复用 B 期 WS 中枢）。
- **风险**：GPL/AGPL 原生栈上架摩擦；iOS 来电强绑 CallKit 而中国区禁用；Android 碎片化 + 国内收不到 FCM；开源分发悖论；双向录音合规。

---

## 6. A 期具体落地清单（文件级，可直接据此开工）

> 原则：**additive（新增为主）、向后兼容、不动现有发送行为**。所有新代码 server-only + Node runtime。

### 6.1 Prisma schema
- `prisma/schema.prisma`：
  - 新增 `model PhoneNumber`、`model FaxJob`（见 §4.3，A 期只需这两张）。
  - `model Channel` 加反向关系 `phoneNumbers PhoneNumber[]`。
  - **`method`/`provider` 不改**（新增 FAX 取值零迁移）。
  - 生成迁移：按项目既定流程执行（见用户记忆 `qwq-massage-run.md` 的"改表后怎么迁移" + Prisma 7 适配器注意点），勿擅自跑陌生命令。

### 6.2 新增模块 `src/lib/comm/`
- `src/lib/comm/capability.ts` —— `Capability` / `Transport` / `CapabilityDescriptor`（§2.3）。
- `src/lib/comm/credentials.ts` —— `CredentialField`（FieldDef 超集 + `secret`）、`serializeConfig`/`resolveConfig`（§2.4，复用 `@/lib/hash` 的 encryptSecret/decryptSecret）。
- `src/lib/comm/driver.ts` —— `CommDriver`、`InboundEvent`、`DriverContext`（含 `publicBaseUrl`，取自 `connect.ts:getPublicBase`）、`MediaRef`、`capabilitiesOf()`。
- `src/lib/comm/registry.ts` —— 显式 `DRIVERS[]` + `getDriver`/`listDrivers`/`driversWithCapability`。
- `src/lib/comm/drivers/legacy.ts` —— 把现有 10 个 `SENDERS` 条目包装为 `{send:true}` 的 CommDriver（provider key 原样）。
- `src/lib/comm/drivers/telnyx-fax/index.ts` —— 样例传真 driver（send + parseInbound 验签 + fetchMedia + pollStatus）。
- `src/lib/comm/drivers/sinch-fax/index.ts` —— 第二个样例（HMAC 签名验签 + multipart 入站，证明 provider-agnostic）。
- `src/lib/comm/drivers/_template/index.ts` —— mock/echo 模板驱动（贡献者起点）。
- `src/lib/comm/fax.ts` —— 传真服务：建 `FaxJob`、调 `driver.send`、入站事件 → 落库/落盘。
- `src/lib/comm/__tests__/driver-conformance.ts` —— 契约一致性测试。

### 6.3 接入现有派发（桥接）
- `src/lib/dispatch/types.ts` —— 给 `DispatchPayload` 加 `mediaUrls?`/`kind?`，`SendResult` 加 `jobId?`/`status?`（§4.2，均可选）。
- `src/lib/dispatch/senders.ts` —— `runSender` 改为 registry 优先、legacy 回落（§2.6）。
- `src/lib/dispatch/ssrf.ts` —— 扩展 `assertPublicHttpUrl` 允许服务商媒体域名、仍挡内网（`fetchMedia` 用）。
- `src/lib/constants.ts` —— `METHODS` 加 `FAX`（L13 块）；`PROVIDERS.FAX = [{key:"FAX_TELNYX",...},{key:"FAX_SINCH",...}]`（L26 块）；`PROVIDER_FIELDS` 加对应字段（L79 块）。
  - **避免重复**：让 fax driver 的 `credentialSpec` **直接引用** `PROVIDER_FIELDS[providerKey]`（同一份字段），A 期以 constants 为 UI 源，B 期再收敛到"registry 为唯一源"。
  - `methodOfProvider`（L150）因 PROVIDERS 已含 FAX provider 而自动正确（`engine.ts:48` 的 method 解析依赖它）。

### 6.4 API 路由（新增）
- `src/app/api/fax/inbound/[provider]/route.ts` —— **公开**入站 webhook（仿 `src/app/api/compat/generic/[token]/route.ts` 的无 API-key 端点模式）：`getDriver(provider).verifyWebhook` + `parseInbound`，写 `FaxJob`，`fetchMedia` 落盘；接 `rate-limit.ts` + `client-ip.ts` 限速。
- `src/app/api/fax/send/route.ts` —— 带 API-key 的发传真端点（鉴权复用 `authenticateApiKey` + `keyAllowsMethod(key,"FAX")`，`api-auth.ts:43`），返回 `jobId + status`；或扩展 `src/app/api/v1/send/route.ts`（L42 构造 payload 处）透传 `mediaUrls`，当 `group.method==="FAX"` 时走传真路径。
- `src/app/.well-known/qwq-courier.json/route.ts` —— 发现文档输出各 driver 的 `CapabilityDescriptor`（当前输出 `METHOD_KEYS`，新 method 自动纳入）。

### 6.5 Server actions / UI
- `src/lib/actions/fax.ts` —— `listFaxJobs` / `sendFaxAction` / `resendFax` / `downloadFaxMedia`（鉴权 gate）。
- `src/lib/actions/channels.ts` —— `collectConfig`（L216）改用 `credentialSpec` + `serializeConfig`（secret 加密）；`createChannelAction`（L249）/`updateChannelAction`（L279）的 `JSON.stringify(config)` 换成 `serializeConfig`；读取处（如 `queryVolcTemplatesAction` L44、`engine.ts:33`）经 `resolveConfig` 解密（兼容旧明文）。
- `src/app/(app)/fax/page.tsx` —— 传真收件箱 + 发送表单 + 任务状态列表。
- `src/app/(app)/channels/page.tsx` —— **无需改**：按 `METHOD_KEYS` + `PROVIDER_FIELDS` 动态渲染，加 FAX 后自动出现（核验其 method 选择器遍历 METHOD_KEYS 即自动覆盖）。
- 必要时新增 `src/components/fax-compose.tsx` 等。

### 6.6 权限 / 侧边栏 / i18n
- `src/lib/permissions.ts` —— `IAM_FEATURES`（L3）加 `"fax"`（`canUseMethod("FAX")` 按 method 字符串自动覆盖，无需改函数）。
- `src/components/sidebar.tsx` —— `NAV`（L28-55）加 `{ href:"/fax", key:"fax", icon: Printer }`（lucide `Printer`/`Inbox`），放在"调用"组或新分组；`canAccessFeature` 自动过滤（L88）。
- `src/lib/i18n/dictionaries.ts` —— **两处 locale 都要改**：
  - `methods` 块加 `FAX`：zh L155-163、en L711 附近。
  - `nav` 块加 `fax`：zh L12-28、en L568 附近。
  - 新增 `fax` 字典段（页面文案）zh + en。

### 6.7 鉴权（A 期按 method 粒度，够用）
- `keyAllowsMethod`（`api-auth.ts:43`）、`canUseMethod`（`permissions.ts:38`）、`CONNECT_SCOPES`（`connect.ts:8`，method 无关）**对新 FAX method 自动生效，A 期无需改**。capability 粒度细化留到 B 期。
- **入站 webhook 是新公开攻击面**：务必每 driver `verifyWebhook` 验签 + 限速 + 按事件 ID 幂等去重。

### 6.8 data-io / 文档 / 依赖
- `src/lib/data-io.ts` —— `exportAllData`（L35/L50）加 `phoneNumbers`/`faxJobs`；`importAllData` 在 Channels（L204-215）之后加 `PhoneNumber`→`FaxJob` 两趟 upsert；`replace` 删除（L126-139）按反序加这两张。文档中注明媒体文件需单独备份。
- `docs/CONTRIBUTING-DRIVERS.md` —— driver 贡献指南 + 许可证标注要求。
- **依赖**：传真 http-api 用内置 `fetch`，**A 期无需新增 npm 原生依赖**；文档格式转换（libtiff/poppler）A 期若只"存收到的 PDF"可不引入，留到需要转换时做成可选 sidecar。
- 遵循 `AGENTS.md`：写码前读 `node_modules/next/dist/docs` 对应指南（这是魔改版 Next.js 16.2.10）；入站 webhook 用普通 Route Handler（请求/响应式），**不要尝试用 custom server 持长连接**（与 standalone 输出互斥且不解决媒体问题）。

---

## 7. 开源许可证注意点（汇总，发版前逐项核实官方 LICENSE）
| 组件 | 许可证 | 结论 |
|---|---|---|
| SIP.js / JsSIP | MIT | ✅ 可打包进网页/移动前端（SIP.js 含 JsSIP 代码，需保留署名声明） |
| react-native-webrtc / flutter_webrtc / dart-sip-ua / flutter_callkit_incoming | MIT | ✅ 可用 |
| react-native-callkeep | ISC | ✅ permissive（维护活跃度需评估） |
| @twilio/voice-sdk | Apache-2.0 | ✅ 可用 |
| @telnyx/webrtc | **未核实**（npm 无 license 字段） | ⚠️ 打包前必须查仓库 LICENSE |
| FreeSWITCH | MPL-1.1 | ⚠️ 独立进程（ESL/mod_verto）调用；与 GPL 不兼容，勿与 GPL 组件链接混编 |
| Asterisk | GPLv2（Sangoma 商业双授权） | ⚠️ 独立进程（ARI/AMI）调用，勿链接库 |
| Janus | GPLv3 | ⚠️ 独立进程 |
| Kamailio | GPLv2+ | ⚠️ 独立进程 |
| rtpengine | GPL-3.0 | ⚠️ 独立进程 |
| jambonz | MIT（**近期有商业许可并存**） | ⚠️ 自托管条款需向官方确认 |
| drachtio-srf | MIT | ✅（媒体仍需外挂 rtpengine/FreeSWITCH） |
| libtiff | BSD 风格 | ✅ 可进核心镜像 |
| poppler | GPLv2 | ⚠️ 可用但注意边界 |
| Ghostscript(9.07+) / MuPDF | **AGPL 或商用** | 🚫 别打进核心镜像，做可选独立进程 sidecar + 法务复核 |
| Linphone SDK | AGPLv3 + 商业双授权（含专利编解码器） | 🚫 上架摩擦，避开或购商业授权 |
| PJSIP | GPLv2 + 商业双授权 | 🚫 同上 |

**总原则**：所有 GPL/AGPL/MPL 媒体与转换组件一律**作为独立进程/容器、经网络协议（SIP/ESL/ARI/webhook/CLI）调用**，与 MIT 主仓保持**进程级隔离**，并以可选 Docker 镜像/Helm chart 形态分发，**绝不把其源码或库链接/打进主仓镜像**。

---

## 8. 仍需向服务商 / 负责人确认的开放问题
1. **🔴 服务商到底给什么形态？**（逐家确认，决定要不要自建媒体）
   - 语音：给 **WebRTC SDK / SIP-over-WSS**（可零自建）？还是 **Call-Control REST + webhook**（贴合现有模型）？还是**只给传统 SIP 中继**（必须自建 SBC）？
   - 传真：给 **HTTP Fax API**（简单）？还是只有 **SIP/T.38**（需自建媒体服务）？
   - 是否支持**入站 webhook**（收传真、来电、状态）、**媒体下载 URL**、**短时效临时凭证**？
2. **🔴 要不要在 k8s 上自建媒体服务器？**（§1.5 第 1 条——整个方案的分水岭）
3. **🟠 是否接受切 Postgres + 引入 Redis + 对象存储（S3 兼容/MinIO）？** 语音/呼叫中心规模化前提。
4. **🟠 录音/传真文档**：存哪里？留存期、双向同意告知、PII、加密、跨境合规口径由谁定？
5. **🟠 号码（DID/传真号）**：由服务商控制台开通还是通过 driver API？归属哪个分组/分机？计费？
6. **🟡 呼叫中心规模**：是否要 IVR/排队/转接/坐席状态/督导监听/质检？目标并发坐席数、并发通话数？（决定媒体节点容量与选型）
7. **🟡 移动端**：是否上公开应用商店（决定能否用 GPL/AGPL）？中国市场占比（决定去-CallKit + 国内推送投入）？官方通用 App vs 各运营方品牌 App？APNs/FCM 凭证谁持有运维？
8. **🟡 团队取向**：移动端选 React Native（复用 TS 栈）还是 Flutter（通话 UX 成熟）？是否已有移动人手？
9. **🟡 密钥轮换**：是否需要 `AUTH_SECRET`/`ENC_KEY` 轮换 + 凭证再加密迁移？若要，现在就把 `enc:v1:` 版本化设计纳入。
10. **🟡 jambonz 商业许可**边界是否可接受自托管（若选它自建）？

---

### 附：核验到的关键代码坐标（本文结论的事实依据）
- 驱动注册表 `SENDERS`/`runSender`：`src/lib/dispatch/senders.ts:136,149`
- 派发引擎/容灾/限速：`src/lib/dispatch/engine.ts:27,48,77-164`
- 载荷/结果类型：`src/lib/dispatch/types.ts:5,14`
- 渠道类型注册中心：`src/lib/constants.ts:13(METHODS),26(PROVIDERS),79(PROVIDER_FIELDS),150(methodOfProvider)`
- Prisma（字符串列 + 明文 config + CallLog）：`prisma/schema.prisma:59,78,80,137-157`
- 复用加密 AES-256-GCM：`src/lib/hash.ts:45,52`（密钥派生 L40，注意 `src/lib/secret.ts` 的 AUTH_SECRET 不可变）
- IAM 权限：`src/lib/permissions.ts:3(IAM_FEATURES),38(canUseMethod)`
- 密钥鉴权/scope：`src/lib/api-auth.ts:43(keyAllowsMethod)`；一键连接 scope：`src/lib/connect.ts:8,11`
- 动态表单收集：`src/lib/actions/channels.ts:216(collectConfig),249/279(JSON.stringify config)`
- 公开发送接口：`src/app/api/v1/send/route.ts:42`；兼容入站范式：`src/app/api/compat/generic/[token]/route.ts`
- 侧边栏 NAV：`src/components/sidebar.tsx:28-55`；i18n：`src/lib/i18n/dictionaries.ts`（nav zh L12/en L568；methods zh L155/en L711）
- 全站导入导出清单：`src/lib/data-io.ts:35-58(export),142-269(import order),126-139(replace delete)`

---

## 9. 技术复核：修正与补强（发版前必读 —— 本节结论优先于前文）

> 本节是对上面方案做的一轮对抗性技术/许可证复核（独立代理 + 联网核实）的结论。**凡与前文冲突，以本节为准。** 总评：整体可信度高、事实依据扎实，核心架构与许可证判断经核实均成立；需要修正/补强的集中在下列几点。

### 9.1 必须更正的事实（已同步修正前文）
1. **软电话库首选 JsSIP，不是 SIP.js。** SIP.js 已实质停更（最新 0.21.2、逾年无发布、第三方健康评级 inactive）；**JsSIP 仍活跃（3.15.1）**。前文 §3.2/§3.4/§5 的"首选"已改为 JsSIP；选型时以 JsSIP 为默认引擎。两者仍均为 MIT。
2. **传真入站鉴权优先用 HMAC 签名验签，不是 basic auth。** Phaxio 入站回调提供 `X-Phaxio-Signature`（对 raw body 做 HMAC-SHA256）、Sinch Fax v3 用 `X-Sinch-Signature`。前文 §3.1/§6.2 的 Sinch 样例已更正。"每个 driver 各自验签"方向正确，但**默认走 HMAC**，不要退化成 basic-auth。
3. **@telnyx/webrtc 可定论为 MIT**（仓库 LICENSE 为 MIT），不必再"悬而未决"，可打包。
4. **传真分辨率表述**：水平 204 dpi、垂直 98（标准）/196（精细）lpi，并非各向 204 dpi（细节，不影响结论）。

### 9.2 阻断性缺口 —— 动工前必须有答案
- **🔴 中国区 iOS 后台来电唤醒基本是死结。** 两条已核实的事实叠加 ⇒ 结论：中国区 App Store 必须停用 CallKit（2018 起）＋ 自 iOS 26 SDK 起**任何**收到 VoIP push 却未上报 CallKit 的 App 都会被系统终止、持续不合规会被**永久吊销该设备的 VoIP push**。因此**在中国区，PushKit VoIP push 事实上不可用**。面向国内服务商/用户时，iOS 后台来电只能退化为：普通 APNs 通知（用户手动点开进前台才接）、或接入苹果许可的国内推送通道、或长连接（会被系统杀）。**这是面向国内场景最大的实操风险，必须在移动端动工前定方案。**
- **🟠 出站 PSTN 合规（若要能打真实电话号码）**：美国/加拿大的 **STIR/SHAKEN**（主叫号码鉴权）对任何 `voice-pstn-out` 能力是强制要求，自建 SIP 中继尤甚；**E911**（Kari's Law 可直拨 911 + RAY BAUM'S Act 位置分派）是硬法律要求。前文仅一行带过，需作为 C 期的设计约束展开。若只做国内呼叫，另按国内主叫合规要求处理。

### 9.3 需要补强的设计点
- **Android 来电集成不止前台服务类型**：还需 **self-managed ConnectionService / TelecomManager**（Android 版 CallKit 等价物，`react-native-callkeep` 在安卓封装的就是它）、`PhoneAccount` 注册、音频焦点处理。前文只讲了 `FOREGROUND_SERVICE_PHONE_CALL`，这块要补。
- **T.38 不是"既定可行"**：T.38 对抖动/时延敏感，公网成功率不稳；业界常用 **G.711 pass-through** 传真作短页替代/降级。自建传真要给可靠性边界与降级方案，不要当作稳态能力。
- **B 期"零自建媒体"要区分媒体 vs 信令**：媒体确实不经我方；但**在线状态/来电推送需要一个常驻、有状态的 WebSocket/SSE 服务**（Next.js standalone 不能持长连接），多副本还要 Redis。"零自建"只对媒体成立。另外：对 B 期（媒体走客户端↔服务商云）而言，Next.js 重启丢的只是信令跟踪与 presence，**在途媒体不必然中断**——前文"重启掉线所有通话"是对自建媒体才成立，B 期语境应弱化。
- **凭证加密 KDF 偏弱**：`ENC_KEY = sha256(AUTH_SECRET)` 是无盐裸哈希、无拉伸，仅在 `AUTH_SECRET` 高熵时勉强可接受；SIP/传真口令是长期高价值机密。`enc:v1:` 版本前缀要配一条**真正的密钥轮换 + 全库再加密迁移**路径（`AUTH_SECRET` 不可变意味着一旦泄露需整库重加密）。
- **实时子系统可观测性/测试**：在途通话、SIP 注册、媒体质量（MOS/丢包）、webhook 幂等重放的监控与端到端测试要一并规划——有状态实时服务的运维盲点。
- **编解码器专利**：默认 Opus（免专利）正确；若自建转码走 G.729（专利 2017 已过期）/H.264（仍有专利池）或视频，需评估授权。

### 9.4 复核结论
**批准总体方向与分期（A→D）**。但在进入涉及它们的阶段前，必须先解决：① 中国区 iOS 来电方案（移动端前）；② 出站 PSTN 的 STIR/SHAKEN + E911（C 期自建/PSTN 前）；③ Android ConnectionService（移动端）；④ 软电话库改以 JsSIP 为默认。所有"带服务商具体声明"的样例 driver（如 Telnyx 队列能力、入站媒体 URL 过期等）在编码前须对该服务商官方 API 文档逐条复核，不要直接照搬本文样例当作事实。