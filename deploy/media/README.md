# QWQCourier 语音媒体栈（Asterisk + coturn）

让浏览器 / 手机经 **WebRTC** 拨打、接听电话，由 Asterisk 桥接到 **Photon SIP 中继** → PSTN。
这是 QWQCourier「通讯中心」的**可选加装件**：不装的人照常用短信/邮件/Webhook/传真/消息；装了的人才有网页/手机通话。

> 完整设计（架构、每条配置的查证来源、风险清单）见 [`docs/voice-media-design.md`](../../docs/voice-media-design.md)。

## 部署在哪：外部 VM（默认）或 StackEnigma 主机网络（PR #1560）
一通电话只有「浏览器 ⇄ Asterisk」这条腿需要 NAT 穿透（DTLS-SRTP + ICE，靠 coturn）。这套栈要**大段 UDP 公网端口**且端口号必须原样可达。两条路：
- **外部 VM（默认/永远可用）**：跑在集群外 VM / 专用媒体节点，QWQCourier 主应用照常在 PaaS，两者经内网 ARI + webhook 对接。无自管直连公网机器时这是唯一路径。
- **StackEnigma 主机网络（需 PR #1560 上线）**：原先「k8s 无公网 UDP/无 hostNetwork」的结论已被 PR #1560 改写——主机网络模式让服务用宿主网卡、声明端口原样出现在公网 IP（端口号不变）。若你有一台**自管、直连公网、非平台/NAT/集群节点的单机**，本栈可直接上平台。详见设计 [`§⑫`](../../docs/voice-media-design.md)。
  > ⚠️ PR #1560 处于 Labs 内测、**未在真实集群验证**。上线前必须真机验证（UDP 公网可达且端口号不变、单实例先停后启），并逐项过设计 §⑫.10 开放问题。此项未过，走外部 VM。

公网唯一入口是 **edge-proxy**（见 `media/edge-proxy/`）：独占 8089、终结 WSS TLS、只转 `/ws`、deny `/ari`。Asterisk 的 HTTP(含 `/ari`+`/ws`) 全在回环明文，ARI 绝不公网。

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

## 端口（防火墙 default-deny，仅放行以下；务必与 `.env` 端口段一致）
| 端口 | 协议 | 用途 | 暴露 |
|---|---|---|---|
| 8089 | TCP | 浏览器 WSS（edge-proxy 终结 TLS、只转 `/ws`） | 公网 |
| 8088 | TCP | Asterisk HTTP = ARI + `/ws`（明文） | **仅回环**（`ARI_BIND_ADDR=127.0.0.1`，绝不公网、绝不声明）|
| 5061 | TCP | 到/从 Photon 的 SIP-TLS | **入站须限到 Photon 精确 CIDR**（安全组）；出向到 Photon |
| 20000–20400 | UDP | Asterisk RTP 媒体 | 公网（每通≈4 口，N≈100 时近零余量，扩容需上调并同步声明）|
| 4000–4400 | UDP | T.38 传真 UDPTL（asterisk-fax） | 公网（仅用到 SIP trunk 传真时）|
| 3478 | UDP+TCP | coturn STUN/TURN（含 TCP：UDP 被封的浏览器靠它） | 公网 |
| 5349 | UDP+TCP | coturn TURN/DTLS over TLS（turns:） | 公网 |
| 49160–49560 | UDP | coturn TURN relay 段 | 公网，且与放行段**完全一致**；勿回退 coturn 默认全段 |

> 主机网络下还需：在各服务「网络」页声明以上 public 段（见 `../stackenigma/qwqcourier-media.template.json` 的 `_hostNetworkPortsDeclare`），云安全组/机器防火墙**手工放行且 default-deny**，并 DROP `host→宿主公网IP:{22,6443,51820,30000-32767}`（防 coturn SSRF/横向，设计 §⑫.5(3)）。

## 安全要点（已内置，但部署时请复核）
- **ARI 绝不公网**：Asterisk HTTP 绑回环（`ARI_BIND_ADDR=127.0.0.1`），公网 8089 由 edge-proxy 独占、只转 `/ws`、deny `/ari`。单 HTTP server 无路径级 ACL，「只放行 8089 不放 8088」保护不了 `/ari`——必须靠 edge-proxy 按路径过滤。上线自测：公网 `curl -k https://<MEDIA_DOMAIN>:8089/ari/asterisk/info` 应 **403/不可达**。
- Photon trunk 的 TLS 已开 `verify_server=yes`（校验对端证书）。
- **5061 入站限源**：`pjsip identify match` 只是应用层路由、不是包过滤；真正的入站源限制靠云安全组把 `5061/tcp` 限到 Photon 精确 CIDR（`.env` 的 `PHOTON_SRC_IP` 占位偏宽，须向 Photon 核实真实 CIDR）。
- coturn 已封死私网段（防 SSRF/内网探测）、关 CLI、限配额；版本须 ≥4.18。**主机网络下还须**封宿主自身公网 IP 的 6443/22/51820/NodePort（见 `turnserver.conf` 注释与设计 §⑫.5(3)）。
- 证书：浏览器对自签 `wss://` 直接拒连，生产必须公信 CA；主机网络不经平台网关，证书自管挂到 edge-proxy。
- **IPv6 默认不接入**（coturn deny 段为 v4-only，接 v6 中继会重开 SSRF）。

## 本期范围（诚实交底）
- **已就绪可部署**：trunk 出入站、coturn TURN REST（QWQCourier 的 `/api/voice/grant` 已能签发时限 TURN 凭证）、ARI 外呼发起、CDR 回填。
- **需真机联调验证（B2）**：浏览器 WSS 的 DTLS-SRTP/ICE 端到端、JsSIP 软电话、PJSIP realtime 动态下发坐席 SIP 口令、ARI 桥接两腿、Opus↔G.711 转码、Photon digest 实选（SHA-256/MD5）。
- 这些配置均按 Asterisk 22 / coturn 4.19 **当前稳定版官方文档查证**编写；真机环境里仍需按设计 §⑪「风险清单」逐项核实（端口/NAT、DTLS、digest、证书、fail2ban 等）。

## 一键部署到 StackEnigma（需 PR #1560 主机网络上线）
见 [`../stackenigma/qwqcourier-media.template.json`](../stackenigma/qwqcourier-media.template.json)。更新：PR #1560 主机网络模式让整栈（edge-proxy + asterisk + coturn）可直接上平台——模板不再只是「TCP/HTTP 面脚手架」。但 PR #1560 未在真实集群验证，模板为草案，上线前须真机验证并过设计 §⑫.10 开放问题；没有自管直连公网机器时走上面的外部 VM 方案。发布模板是写账号的操作，需由账号属主在控制台确认。
