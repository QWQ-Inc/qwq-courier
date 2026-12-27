# QWQCourier 语音媒体栈（Asterisk + coturn）

让浏览器 / 手机经 **WebRTC** 拨打、接听电话，由 Asterisk 桥接到 **Photon SIP 中继** → PSTN。
这是 QWQCourier「通讯中心」的**可选加装件**：不装的人照常用短信/邮件/Webhook/传真/消息；装了的人才有网页/手机通话。

> 完整设计（架构、每条配置的查证来源、风险清单）见 [`docs/voice-media-design.md`](../../docs/voice-media-design.md)。

## 为什么要单独一台
一通电话只有「浏览器 ⇄ Asterisk」这条腿需要 NAT 穿透（DTLS-SRTP + ICE，靠 coturn）。这套栈要**大段 UDP 公网端口**和 **host 网络**，k8s/StackEnigma 做不到（无公网 UDP、无 hostNetwork），所以它跑在**集群外的 VM / 专用媒体节点**，QWQCourier 主应用照常跑在 PaaS 上，两者经内网 ARI + webhook 对接。

## 快速开始（自托管 VM）
1. 装好 Docker + Docker Compose，开放下方端口。
2. `cp .env.example .env`，填好 `PUBLIC_IP / MEDIA_DOMAIN / PHOTON_* / TURN_SECRET / ARI_PASSWORD`（密钥用 `openssl rand -hex 32`）。
3. 准备证书：把浏览器公信证书（Let's Encrypt）放到 `./certs/`（`fullchain.pem`、`privkey.pem`；coturn 另需 `tls.crt`、`tls.key`）。详见设计 §⑤ P4 的两种 WSS 证书链路。
4. 构建并启动：
   ```bash
   docker compose build
   docker compose up -d
   ```
5. 在 QWQCourier 后台「渠道配置」新建一个 **VOICE 分组**与 **Photon 语音**渠道，填：
   - `媒体服务器 ARI 基础地址` = `http://<媒体节点内网地址>:8088`（**内网**，别填公网 8089）
   - `ARI 用户名/口令` = 与 `.env` 的 `ARI_USERNAME/ARI_PASSWORD` 一致
   - `TURN 地址` = `turn:<MEDIA_DOMAIN>:3478,turns:<MEDIA_DOMAIN>:5349,stun:<MEDIA_DOMAIN>:3478`
   - `TURN 共享密钥` = 与 `.env` 的 `TURN_SECRET` 一致
   - `Photon 中继 DID` = `.env` 的 `PHOTON_DID`
   - `入站验签密钥` = 自定一枚（给媒体节点的事件转发 sidecar 用）

## 端口（防火墙放行，务必与 `.env` 端口段一致）
| 端口 | 协议 | 用途 | 暴露 |
|---|---|---|---|
| 8089 | TCP | 浏览器 WSS（只转发 `/ws`） | 公网（经反代/边缘，TLS 终结）|
| 8088 | TCP | ARI + 事件 WS | **仅内网**（只放行 QWQCourier）|
| 5061 | TCP | 到 Photon 的 SIP-TLS | 出向到 Photon |
| 20000–20400 | UDP | Asterisk RTP 媒体 | 必达公网 |
| 3478 / 5349 | UDP+TCP | coturn STUN/TURN(+TLS) | 必达公网 |
| 49160–49560 | UDP | coturn TURN relay 段 | 必达公网，且与防火墙放行段**完全一致** |

## 安全要点（已内置，但部署时请复核）
- **ARI 只在内网 8088**，绝不让公网 `:8089/ari` 可达。上线自测：从公网 `curl https://<MEDIA_DOMAIN>:8089/ari/asterisk/info` 应**不可达**。
- Photon trunk 的 TLS 已开 `verify_server=yes`（校验对端证书）。
- coturn 已封死私网段（防 SSRF/内网探测）、关 CLI、限配额；版本须 ≥4.18。
- 证书：浏览器对自签 `wss://` 直接拒连，生产必须公信 CA。

## 本期范围（诚实交底）
- **已就绪可部署**：trunk 出入站、coturn TURN REST（QWQCourier 的 `/api/voice/grant` 已能签发时限 TURN 凭证）、ARI 外呼发起、CDR 回填。
- **需真机联调验证（B2）**：浏览器 WSS 的 DTLS-SRTP/ICE 端到端、JsSIP 软电话、PJSIP realtime 动态下发坐席 SIP 口令、ARI 桥接两腿、Opus↔G.711 转码、Photon digest 实选（SHA-256/MD5）。
- 这些配置均按 Asterisk 22 / coturn 4.19 **当前稳定版官方文档查证**编写；真机环境里仍需按设计 §⑪「风险清单」逐项核实（端口/NAT、DTLS、digest、证书、fail2ban 等）。

## 一键部署到 StackEnigma（可选）
见 [`../stackenigma/qwqcourier-media.template.json`](../stackenigma/qwqcourier-media.template.json)。注意：StackEnigma 模板只能承载 **TCP/HTTP 面 + 变量脚手架**，UDP 媒体面仍需本 VM 方案。发布模板是写账号的操作，需由账号属主在控制台确认。
