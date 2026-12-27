# Photon Voice（SIP 中继）—— 发给 Photon 支持/销售的问题清单

> 配套文档：[photon-integration-plan.md](./photon-integration-plan.md) §5（语音侧 B 期接入需向 Photon 确认的事项）。
>
> 用途：QWQCourier 通讯中枢的语音集成（B 期）。可直接复制到邮件或支持工单。
> 两份内容（中文 / English）等价；若目标不渲染 Markdown，去掉 `**加粗**` 标记即可。

---

## English version

**Subject: Questions about Photon Voice (SIP trunk) — call-control API, rates, media encryption, webhooks**

Hi Photon team,

We're integrating Photon Voice as a **SIP trunk** behind our own self-hosted WebRTC↔SIP gateway (B2BUA) for a communications-hub product. Before we commit to the build, we'd like to confirm a few things about the Voice product.

**1. Call-control / hosted-media APIs & roadmap**
- Do you offer — or plan to offer — a **REST API to originate and control calls** (create / answer / transfer / hang up) so we wouldn't have to run our own SIP media stack?
- Any **hosted media primitives**: TTS, play-audio, or IVR/DTMF handling?
- Any **browser or mobile (iOS/Android) WebRTC SDK** for placing/receiving calls in-app?
- Your **spectrum-ts call control is marked "Coming soon"** — what's the expected timeline and scope?

**2. Outbound SIP digest authentication**
- For the first outbound auth challenge, will **SHA-256 ever become mandatory, or will MD5 continue to be accepted**? (Your 2026-11-21 changelog states the challenge "can offer both SHA-256 and MD5" — we'd like to confirm MD5 stays supported going forward.)

**3. Voice rates & China-mainland PSTN**
- What are your **per-minute and/or per-call voice rates** (beyond the $250/line/month Business plan)?
- Can Photon **carry China-mainland PSTN inbound and outbound**? If so, at what price and with what restrictions?

**4. Media encryption (RTP / SRTP)**
- Can the **RTP between our gateway and Photon be SRTP-encrypted**? Your **Stable docs say "SRTP audio: Not supported," but the Beta build exposes `mediaEncryption=srtp`** — which is correct, and what is actually supported today vs. planned?

**5. Call-event webhook schema**
- Could you share the **full webhook payload schema for call events** — all event types and their fields, beyond `call.started` / `call.ended`?

Thanks very much.

---

## 中文版

**主题：关于 Photon Voice（SIP 中继）的几个问题 —— 通话控制 API、费率、媒体加密、Webhook**

你好 Photon 团队：

我们正在把 Photon Voice 作为 **SIP 中继（SIP trunk）**，接到我方自建的 WebRTC↔SIP 网关（B2BUA）后面，用于一个通讯中枢产品。在正式动工前，想就 Voice 产品确认以下几点。

**1. 通话控制 / 托管媒体 API 及路线图**
- 你们是否提供、或计划提供 **REST 发起与控制通话的 API**（创建 / 接听 / 转接 / 挂断），好让我方不必自建 SIP 媒体栈？
- 是否有**托管媒体原语**：TTS、放音（play-audio）、或 IVR / DTMF 处理？
- 是否有**浏览器或移动端（iOS/Android）的 WebRTC SDK**，可在 App 内直接拨打/接听？
- 你们的 **spectrum-ts call control 标注为 "Coming soon"** —— 预计的落地时间与范围是？

**2. 出站 SIP digest 鉴权**
- 对于首个出站鉴权挑战，**SHA-256 将来会被强制要求，还是会一直接受 MD5**？（你们 2026-11-21 的 changelog 写明该挑战「can offer both SHA-256 and MD5」—— 我们想确认 MD5 今后仍受支持。）

**3. 语音费率与中国大陆 PSTN**
- 你们的**每分钟 / 每通语音费率**是多少（除 $250/线/月 的 Business 套餐之外）？
- Photon 能否**承载中国大陆 PSTN 的呼入与呼出**？如果可以，价格与限制分别是怎样的？

**4. 媒体加密（RTP / SRTP）**
- 我方网关↔Photon 之间的 **RTP 能否启用 SRTP 加密**？你们的 **Stable 文档写「SRTP audio: Not supported」，但 Beta 版本却提供了 `mediaEncryption=srtp` 选项** —— 到底哪个为准？目前实际支持什么、计划支持什么？

**5. 通话事件 Webhook 的完整结构**
- 能否提供**通话事件 Webhook 的完整 payload schema** —— 除 `call.started` / `call.ended` 之外的所有事件类型及其字段？

多谢。
