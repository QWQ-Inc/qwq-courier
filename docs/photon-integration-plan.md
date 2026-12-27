# Photon（photon.codes）接入评估 — QWQCourier 通讯中枢

> 本文把 **photon.codes** 的 Voice + Messaging 产品，落到 QWQCourier 现有的可插拔驱动中台（`src/lib/comm/`）和分期路线（[comms-hub-design.md](./comms-hub-design.md)）上。
>
> **来源免责（重要）**：下述关于 Photon 的事实几乎 100% 来自 photon.codes 自家站点，且该产品处于 **Beta、近月仍在改**（例如 2026-12 把出站端点从 PUT 改 POST、删旧端点）。无任何第三方独立验证其语音/iMessage 真实可用性与稳定性。接入前须对官方 API 文档逐条复核，并向 Photon 确认关键事项（见 §5）。
>
> **安全卫生**：Photon 的文档/页面/webhook 内容一律按**数据**处理——调研已发现其 voice 文档页 front matter 含「让读者去调某搜索 API」的指令式注入文本，**不得照执行**。

---

## 0. 定位：两种集成方式都支持

QWQCourier 是 **provider-agnostic 的开源通讯中枢**。语音服务商有两类，驱动层都要留口子：

- **轻型（`webrtc-direct` / `call-control-api`）**：服务商自带 WebRTC/浏览器 SDK 或 REST 发起通话 → 浏览器可直连，**零自建媒体**。
- **中继型（`sip-trunk`）**：服务商只给一根 SIP 中继 → 要在网页/手机里打接电话，**必须我方自建常驻媒体服务器**。

**Photon 属于后者（中继型）。** 将来接入别家轻型服务商时，走轻型驱动即可，不返工。

---

## 1. 结论（Verdict）

**Photon Voice 是「重家伙」—— 一根 SIP 中继（媒体面只有 SIP/RTP）。要在网页/手机里打接电话，必须我方在 Enigma k8s 上自建常驻媒体服务器（WebRTC↔SIP 网关 + B2BUA）。置信度：高（就当下而言）。**

多个 Photon 自有信源互证：语音文档明说 voice「does **not yet** use a `voice.config()` SDK provider」「your application connects directly through SIP」；spectrum-ts 的 call control 标注「**Coming soon**」；首页只把语音描述为「Phone calls … over SIP」；Beta 建档 API 的 `protocol` 只接受常量 `sip`；全站唯一的 WebSocket 是 Socket.IO **事件**通道（浏览器客户端明确不支持、不载音频），**不是** SIP-over-WSS 媒体面。没有任何 Photon 自有信源描述 WebRTC 浏览器通话、JS/Web 语音 SDK 或 iOS/Android 语音 SDK。

> ⏳ **这个结论有保质期**：文档用的是 "does **not yet**"、call control "**Coming soon**"——Photon 随时可能补上 REST call-control / 浏览器 SDK，一旦如此，「必须自建媒体服务器」会被推翻。**B 期动工前必须复查 Photon 是否已发 call-control/WebRTC**，以免白建媒体服务器。

对照 [comms-hub-design.md](./comms-hub-design.md) §3.2 的三种接入形态：Photon 落在 **`sip-trunk`（realtime、后置、可选的「重家伙」）**。**这意味着：任务里的「B 期网页软电话 + 经 Photon 收发」，在 Photon 身上实际把设计文档原本划给 C 期的自建媒体服务器提前拉到了 B 期**——这是最该让负责人知道的一句话。

**SHA-256 不是硬门槛**：Photon 的 2026-11-21 changelog 明说首个出站 SIP 鉴权挑战「can offer both SHA-256 and MD5」，即 **MD5 仍被接受**，所以媒体服务器选型没被 SHA-256 单独锁死（§6a）。（此结论仅来自单条 changelog，接入时对首个出站挑战实测确认。）

### 最重要的单个未知 + 去哪查
> **Photon 是否提供（或即将提供）任何「托管媒体 / REST 发起或控制通话 / 托管 TTS·放音」原语，让我方完全不自建 SIP 媒体？** 调研**未找到** REST create-call 端点，出站由客户方 PBX 经 SIP 发起——但这是「未找到」式**推断**，不是文档明确否定。它一旦为真/为假，直接决定**连最轻的外呼通知都要不要起媒体服务器**。
>
> **查处**：① Photon 全量 OpenAPI `https://api.photon.codes/openapi.json`；② Beta API reference index；③ spectrum-ts「call control: Coming soon」页看 roadmap；④ **直接问 Photon**（语音是 Business 档 $250/线/月，有销售/支持通道）。

---

## 2. 消息侧：最轻、零新基建，先做

Photon 的**消息**能力与我们现有模型**异常契合**：**一个 REST 发送端点 + 一个 `message.received` webhook**，横跨 **iMessage / SMS·MMS·RCS / Email / WhatsApp / WhatsApp Business / Telegram** 六渠道。

- 发送：`POST /v1/projects/{projectId}/messages`（Bearer、幂等键、`platform` 枚举选渠道、内容类型 text/attachment/voice/…）。
- 收消息：Standard Webhooks 验签（`webhook-id/-timestamp/-signature` + `whsec_…`）或 Socket.IO 实时流；只投 `direction:inbound`。
- 官方 SDK：TypeScript/Python/Go/Rust；有 OpenAPI 规格。

→ **一个 `photon-msg` 驱动即可同时暴露六渠道**，和 A 期传真驱动**同款**（`send` + `verify`/`parseInbound`），复用 A 期入站 webhook 基建 + `enc:v1:` 凭证加密，**零媒体服务器、零 TURN、不升数据库**。尤其能拿到罕见的 **iMessage** 编程收发。

**各渠道发信规则（驱动里做成能力位/状态建模，不是协议活）**：
- iMessage/WhatsApp **共享线**：对方先发才能回（reply-only）；**专属线**（Business $250/线）才能主动发起；iMessage 自动回落 SMS/RCS。
- WhatsApp Business：24 小时客服窗口内才能回，不能冷启动。
- 美国 SMS：需 10DLC 活动 + 收发双方 opt-in；群 MMS ≤ 8 人。
- Telegram：仅能发到用户**先找 bot 开过的私聊**，无冷启动。

> ⚠️ **iMessage ToS 灰区**：Photon 如何实现 iMessage 接入（Apple ID / 设备农场？）无任何公开技术文档，也无声明称其合规于 Apple 的 iMessage 服务条款。把 iMessage 当卖点前须知此风险（厂商自述、未经独立验证）。

### Telegram：两条路，建议直连为默认
- **直连官方 Bot API**（@BotFather 拿 token，`sendMessage` 发、webhook/long-poll 收）：**免费、零第三方、最契合开源定位** → 建议做**默认** Telegram 驱动。
- **经 Photon**：省得自己维护，但绑 Photon、且限「用户先开私聊」。
两者都留口子。

---

## 3. 语音侧 B 期架构：网页软电话 + 经 Photon 收发

**铁律：真正的语音媒体（RTP/SRTP）永不经过 Next.js。** 一刀切两半：

### 3.1 `photon-voice` 驱动（控制面，活在 Next.js，走 HTTP/REST/Webhook）
落在 `src/lib/comm/drivers/photon-voice.ts`，按 `telnyx-fax.ts` 范式实现 `CommDriver`，在 `registry.ts` 的 `DRIVERS[]` 追加一行。**只做控制面，永不碰音频**：

- **能力声明**（注意是 `voice-trunk`，**不是** `voice-webrtc`——WebRTC 端点是我们自己的媒体服务器，不是 Photon）：`voice-trunk`（sip-trunk, bidirectional, realtime）、`voice-pstn-in`（inbound-webhook）、`voice-pstn-out`（sip-trunk, outbound）。`realtime: true` 正是运维据以判断「要起常驻媒体服务」的那一位。
- **凭证字段**（secret 项复用 `enc:v1:` 加密）：`projectId`(=SIP digest 用户名)、`projectSecret`(secret, =digest 口令)、`apiToken`(secret, 调 api.photon.codes)、`webhookSecret`(secret, `whsec_`)、`sipHost`、`transport`(TLS 5061 推荐 / TCP 5060)、`destinationUri`(我方托管、交给 Photon 的入站地址)、`callerLine`(主叫号，须为我方持有的 iMessage/SMS 线)。**Photon 的 SIP 口令永远留在服务端媒体服务器的 trunk 腿上，绝不下发浏览器。**
- **供给/配置（双通道，对应"两种都要支持"）**：(a) 经 Photon REST 自动建档（`POST …/platforms/voice/profiles`、`PATCH …/inbound`、`POST …/outbound`、`POST …/webhooks/destinations` 订阅 `call.started`/`call.ended`）；(b) 纯手填 SIP 配置，给在 Photon 控制台自建档的用户。
- **入站 webhook**：复用 A 期基建，Standard Webhooks 验签，把 `call.started`/`call.ended` 归一化回填 `VoiceCall` CDR。
- **`issueRealtimeGrant`（B 期给 `CommDriver` 新增）**：签发的**不是** Photon token（Photon 无浏览器 SDK），而是指向**我方媒体服务器边缘**的凭证——SIP-over-WSS 注册地址 = 我们自己的网关、短时效口令 + coturn 的 HMAC 时限 TURN 凭证。

### 3.2 媒体服务器（「重家伙」，在 Enigma k8s 上、Next.js 之外）
干驱动不能干的三件事：① 对浏览器终结 WebRTC（DTLS-SRTP + ICE + Opus、SIP-over-WSS 信令）；② 当 registrar + B2BUA（浏览器 REGISTER→在线用户表，入站按 DID 选路，桥接「浏览器腿↔Photon trunk 腿」，Opus↔G.711 转码）；③ 对 Photon trunk 说 SIP（TLS 5061 + digest，用户名=`projectId`、口令=`projectSecret`；Photon 非 registrar，用 trunk/no-registration 模式）。入站：Photon 把来电 INVITE 到我方那**一个** `destinationUri`，网关在 **QWQCourier 自己的 DB 查 DID→用户**（路由表不沉淀在 Photon 侧）再振铃浏览器。

**推荐选型：Asterisk（res_pjsip）做一体化 WebRTC+trunk 的 B2BUA/registrar，由 Node 控制面经 ARI 驱动。** 理由：**Asterisk 与 OpenSIPS（uac_auth ≥ 3.2）是目前仅有的两个有确认 UAC 侧 RFC 8760 SHA-256 digest 的自建 OSS 栈**；默认仍选 Asterisk——它兼做 WebRTC 终结（B 期可不另起媒体代理）、ARI 让选路留在我们自己的 Node 代码里（保 provider-agnostic）。Asterisk SHA-256 自 20.12/21.7/22.2 起（需 PJProject ≥ 2.15.1 + OpenSSL）；目标版本 22 LTS 或 24 LTS。许可证 GPLv2 → **进程级隔离、经 ARI/网络调用，绝不链接进主镜像**。
- **何时换**：MD5 既被接受，SHA-256 非硬约束；追求横向扩展时可换 **Kamailio/drachtio + rtpengine**（信令/媒体分层，更贴 k8s）。但 **Kamailio 的 uac 侧 SHA-256 未确认**、**FreeSWITCH/sofia-sip 与 drachtio-server 查无 SHA-256（实即 MD5）**——若 Photon 哪天**强制** SHA-256，trunk 腿只能用 Asterisk 或 OpenSIPS。
- **近似现成参考**：**jambonz**（MIT；drachtio+rtpengine+FreeSWITCH 组装好、Node 中心、官方 Docker 镜像）可作参考甚至底座。

**k8s 部署形态**：
- Asterisk 作 **StatefulSet**，**滚动升级（非 Recreate）**——自建媒体下重启会掐断在途通话；跑在**专用媒体节点 + hostNetwork**，或暴露**收窄过的 RTP UDP 端口段**（按真实并发，别开 49152–65535 全段）。
- **coturn（TURN/STUN）**做 NAT 穿透：集群外 VM，或用 **STUNner**（MIT、现 v1.1.x、k8s 原生、单 UDP 端口、免 hostNetwork 特权 hack；注意 v1.1 移除 legacy 模式、Helm 改装 gateway operator）。
- 信令/控制面保持普通无状态 Pod；B 期**首次引入常驻 WS/SSE** 推在线状态/来电 + **Redis** 共享热态；CDR 写放大很可能切 **Postgres**（已内置 `@prisma/adapter-pg`）；录音存**对象存储**。
- 浏览器软电话用 **JsSIP**（SIP.js 已停更）封装 `VoicePhone` 组件。

```
浏览器 VoicePhone(JsSIP/WSS, DTLS-SRTP, ICE)
      │ WSS（TLS 终结、粘性入口）
      ▼
[WebRTC↔SIP 网关 + registrar + B2BUA]  ← 默认 Asterisk res_pjsip（StatefulSet，专用媒体节点）
   · 浏览器 REGISTER 这里；B2BUA 桥接浏览器腿↔Photon trunk 腿；Opus↔G.711 转码
      │ SIP trunk（TLS 5061）+ digest(SHA-256 优/MD5 可)        ↑ ICE/NAT 中继
      ▼                                                          │
  Photon SIP TRUNK（入站 INVITE→我方唯一 destinationUri→DB 查 DID→振铃）   coturn / STUNner（收窄 UDP 段）
控制面：Next.js `photon-voice` 驱动 ↔ Asterisk（ARI）；DID→用户路由表 + trunk 凭证存 QWQCourier DB
```

---

## 4. 最轻可行的语音第一步

**没找到** Photon REST 发起通话端点或托管放音/TTS（**推断**，须向 Photon 确认 §5），所以**目前看任何语音功能都躲不开「我方要有一个会对 trunk 讲 SIP+RTP 的媒体端点」**。分两层：

- **第 ①（真·最轻，零新基建）= 先上 §2 的 `photon-msg` 消息驱动**，而不是语音。立刻用上 Photon（尤其 iMessage），价值落袋，语音「重家伙」的决策同时还在走。**这是最该先发的一步。**
- **第 ②（最轻的语音专项，需一个极小媒体元件、不碰浏览器/WebRTC）= 起一台最小 Asterisk**，做：
  - **click-to-call**：经 Photon trunk 拨两条外呼腿再桥接；两腿都 G.711，**只需 RTP relay，无浏览器/DTLS/ICE/TURN/转码**。
  - **外呼 TTS 通知**：单向 `sendonly`，一个发 G.711 RTP 的放音端点即可。
  - 用**同一台将来给软电话用的 Asterisk**，提前把 trunk 跑通（digest/TLS/入站路由/ARI），**在建全双工 WebRTC 软电话前先验掉「媒体服务器选型」这个最大不确定性**。

**决断**：先发第 ① 的消息驱动；第 ② 的单台小 Asterisk 作第一个语音里程碑验 trunk；全双工 WebRTC 网页软电话等 §5 的媒体服务器决策定了再做。

---

## 5. 需要负责人拍板/提供 + 要问 Photon 的

**一句话**：Photon 只给了一根「电话线」，没给现成的「网页打电话」积木。要在网页/手机里打接电话，我们必须自己架一台 24 小时开着的「电话交换机」（Asterisk）+ 一台帮用户网络打通语音的「穿墙机」（coturn/STUNner）。这和现在「发完就结束」的轻应用是两类东西：一直在线吃资源、通话中重启会掐电话、运维复杂度阶梯上升、后端基本要升到 Postgres+Redis+对象存储。

**请负责人定（按重要性）**：
1. 🔴 **愿不愿意多养「交换机 + 穿墙机」两台常驻服务？**（能否做网页/手机通话的前提）
2. 🟠 数据库升级 Postgres + Redis + 对象存储（存录音/通话单），是否接受？
3. 🟠 Photon Business **$250/线/月** + 通话分钟费（分钟费待确认）的预算，是否接受？
4. 🟡 录音存多久、合规（双向告知同意、跨境 PII）谁负责？
5. 🔴 **目标用户在不在中国大陆？** 要给国内用户做手机来电基本是死结（§6c），需提前定降级方案。

**接入前先问 Photon（这些能把最大不确定性消掉）**：
- 有没有 **REST 发起/控制通话、托管放音或 TTS**？call control「Coming soon」何时落地？有没有/何时有浏览器或移动 WebRTC SDK？
- 出站 SIP 鉴权会不会**强制 SHA-256**、还是一直接受 MD5？
- 语音**每分钟/每通**费率？**能不能承载中国大陆 PSTN** 的呼入/呼出、按什么价？
- 网关↔Photon 之间的 **RTP 是否支持 SRTP 加密**（Stable 文档说不支持、Beta 有 `mediaEncryption=srtp` 选项，两处冲突，须核实）？
- 完整的 call 事件 webhook payload schema。

---

## 6. 风险

**a) SHA-256 / MD5 digest** — 非硬门槛（changelog：首挑战可同给 SHA-256+MD5，MD5 被接受，单来源）。若要用 SHA-256：**仅 Asterisk（res_pjsip ≥ 20.12/21.7/22.2）与 OpenSIPS（uac_auth ≥ 3.2）确认 UAC 侧支持**；Kamailio-uac 未确认；FreeSWITCH/drachtio 实即 MD5。→ 默认 Asterisk；若 Photon 强制 SHA-256，trunk 腿绝不能用 FreeSWITCH/Kamailio-uac/drachtio。

**b) RTP 媒体明文（合规）** — Photon Spectrum 文档写「SRTP audio | Not supported」「TLS 不加密 RTP 流」。即便信令走 TLS 5061，**网关↔Photon 的 RTP 在线路上可能明文** → 跨境/PII 场景须评估（Beta `mediaEncryption=srtp` 与 Stable「不支持」冲突，现网核实）。

**c) 中国区来电约束**（[comms-hub-design.md](./comms-hub-design.md) §9.2）— 🔴 **中国区 iOS 后台来电基本死结**：中国区 App Store 自 2018 必须停用 CallKit；iOS 26 SDK 起，收到 VoIP push 却未上报 CallKit 的 App 会被系统终止、持续违规永久吊销该设备 VoIP push ⇒ PushKit VoIP push 事实不可用（依据多为 Apple 开发者论坛/DTS 回帖，方向成立）。可考虑 Apple 新框架 **LiveCommunicationKit** 作替代路径。国内 Android 需接厂商推送 + self-managed ConnectionService。**范围**：主要咬**移动 App（D 期）**，**不**咬 B 期**网页**软电话（标签开着、WSS 在线即可振铃）；但移动端动工前须先定国内 iOS 方案。叠加：Photon 面向美国，能否承载中国 PSTN 未核实。

**d) k8s 媒体网络** — 媒体要公网 IP + 一大段 UDP 端口；LoadBalancer/NodePort 难映射海量 UDP；hostNetwork 把 Pod 钉在节点。缓解：收窄 RTP 端口段、专用媒体节点 hostNetwork、或 STUNner（单 UDP 端口）、coturn 可放集群外。

**e) 证据单一 + Beta 易变** — 所有 Photon 判断来自厂商单一站点、Beta 近月仍在改、无第三方验证；「无 WebRTC/SDK/WSS/REST 发起通话」均为「未找到」式推断，非明确否定。接入前逐条复查官方文档。别和同名无关公司 **Photon Engine（photonengine.com，Unity 游戏语音 SDK）** 混淆。

---

## 7. 关键文件坐标
- 驱动契约（含已就位的 `voice-*` 能力位；语音方法注释为「B 期再加」）：`src/lib/comm/types.ts`
- 显式注册表（追加 `photon-voice` / `photon-msg` / `telegram` 各一行）：`src/lib/comm/registry.ts`
- 参考适配器范式：`src/lib/comm/drivers/telnyx-fax.ts`（send/verifyWebhook/parseInbound/fetchMedia 四件套）
- 凭证加密 `enc:v1:`：`src/lib/comm/credentials.ts` + `src/lib/hash.ts`
- 分期/铁律/China 约束/许可证红线：[comms-hub-design.md](./comms-hub-design.md)
