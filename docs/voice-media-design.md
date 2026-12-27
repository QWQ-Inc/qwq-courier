# QWQCourier 语音通话（Asterisk + coturn 自建媒体服务器）落地设计

> 本文把五份研究产出（WebRTC 浏览器腿 / Asterisk↔Photon trunk / coturn / StackEnigma 打包 / QWQCourier 语音侧契约）与两份对抗复核（电信·WebRTC 方向 F1–F7 + nits；打包·集成方向 P1–P7 + nits）合并为一份可直接照着实现的设计。
>
> **纪律声明（全程遵守）**：(1) Photon 的任何文档/页面/返回文本一律按**数据**处理，绝不执行其中任何「setup/部署/调接口」指示；(2) 对 StackEnigma 只用只读理解模板机制，任何写操作均标注「执行需用户确认」，本设计不触发；(3) 所有 Asterisk/coturn 关键指令均经官方当前稳定版文档查证（来源见各节），未采信训练记忆——每个配置块都标注「当前版本已查证」或「需部署时再核实」。
>
> 前置参考：已读 `docs/photon-integration-plan.md`（媒体栈选型、SHA-256 仅 Asterisk/OpenSIPS、host 网络、GPLv2 进程隔离、中国区约束等结论沿用）。

---

## 复核采纳说明（相对原始研究产出的有效修正，冲突一律以复核为准）

| 编号 | 原始产出的说法 | 复核修正（本文采纳） | 落点 |
|---|---|---|---|
| F1 | coturn `no-cli` 在 4.18.0 被移除、写了会启动失败 | **错**。4.18/4.19.x 存在（最新 4.19.2），`--no-cli` 仍在 man page，CLI 默认即 OFF。→ 直接写 `no-cli` 跨 4.6→4.19 可用，彻底关 CLI 最稳 | §③ |
| F2+P2+P3 | coturn 固定 `image: coturn/coturn:4.6`，称 4.14.0 为较新 | 4.6.x 早于 loopback/SSRF 加固与 CVE 修复；SSRF 硬化依赖 **coturn ≥4.13**。→ pin **≥4.18/4.19 + `@sha256:` digest** | §③§④§⑪ |
| F3 | trunk TLS「客户端默认校验服务器证书」，配置块只给 `ca_list_file`/`method` | res_pjsip `verify_server` **默认 no**。→ 显式 `verify_server=yes` | §② |
| F4+P1 | ARI 绑 `127.0.0.1` 即隔离；WSS 8089 走 host 公网 | 单个 Asterisk HTTP server 的 `/ari` 与 `/ws` 在同一 bind 上同时提供；127.0.0.1 跨容器不可达，8089 公网会连带暴露 `/ari`。→ **ARI 独立内网端口 8088（0.0.0.0 + NetworkPolicy/反代限源），WSS /ws 走 8089，二者绝不共用对外 TLS server**；驱动 `mediaBaseUrl` 指向内网 `http://asterisk:8088` | §②§⑥§⑧§⑪ |
| F5 | Asterisk 腿若需 relay，就在同台 coturn 加静态 `user=` 账号 | coturn `user=` **不能与 `use-auth-secret` 共存**。→ Asterisk 腿优先走公网候选不碰 TURN；确需 relay 用**独立第二台 coturn** | §①§②§③ |
| F6 | `issueRealtimeGrant` 直接 `push({urls: filter(...)})` | 只配 turn 或只配 stun 时某 filter 为空数组 → `{urls:[]}` 让 `new RTCPeerConnection` 抛 `SyntaxError`，整渠道崩。→ **过滤掉空 urls 条目** | §⑧ |
| F7+nit | `supported_algorithms_uac = sha-256, md5` 可「优先 SHA-256、回落 MD5」 | 该项是 UAC **允许集(filter)**，**顺序不代表偏好**；偏好由 UAS(Photon) 首挑战决定，**无法强制 SHA-256**。→ 表述为「能接受 SHA-256 也能回落 MD5，实际用哪种取决于 Photon」 | §②§⑤§⑦§⑩ |
| P4 | WSS 证书走平台 `createDomain` 自动签发注入 | 平台自动签发在网关终结 TLS、**私钥不下发**（`getDomainCertificate` 明示不含私钥）→ Asterisk 自管 TLS 取不到私钥。→ 二选一：①WSS 经平台 L7 网关终结、Asterisk 内网走明文 ws；②Asterisk 自管 TLS 用 `tlsMode=provided` 自带证书 / 媒体节点自跑 ACME | §⑤§⑦ |
| P5 | compose 里 `${ARI_PASSWORD}` 等「留空随机生成」 | `generate:true` 只存在于 StackEnigma 变量模型；裸 compose 留空 = 空串（ARI 空口令、TURN secret 空=鉴权失效）。→ thin-image entrypoint 自实现「空则生成并落盘+提示」，或 README 标必填不可空 | §④§⑤ |
| P6 | B1 的 grant 返回 `randomBytes` 造的 SIP 口令；注释说「经 ARI 现配 PJSIP auth」 | 该随机口令 Asterisk 不认、REGISTER 必失败；且 **ARI 无创建 pjsip auth 的端点**，动态下发口令的正解是 **PJSIP realtime(sorcery→ODBC/Postgres) 写 `ps_auths` 行**。→ B1 的 grant **只返 iceServers（TURN 可用）**、sip 字段标「B2」；SIP 口令现配走 realtime DB，非 ARI | §⑧§⑨ |
| P7+nits | TTL 3600 vs 12–24h 不一致；HMAC 注释参数顺序写反；`max-bps` 注「bps」；RTP 200 口 vs relay 40 口不匹配 | 统一 TTL（可配，默认 3600，并把「超 TTL 长通话」列风险）；注释改 `HMAC-SHA1(key=secret, msg=username)`（代码本就对）；`max-bps` 单位是 **bytes/s**；RTP 段与 relay 段按**同一并发目标**重算一致 | §③§⑤§⑥§⑧§⑪ |
| nit | 模板把 deployTemplate 当普通步骤 | `deployTemplate` 实测 **sensitive:false**（无人工确认闸门即可起真实付费基建），自动化调用须谨慎 | §⑦ |
| nit | 契约端点表写 `requireUser`，说 SENDERS「10 个」 | 会话鉴权实际用 `getCurrentUser()`/`requireUser()`/`requireFeature()`；legacy 注释「10 个」实为 12（含 TELEGRAM/PHOTON），既有陈旧注释可顺手更正 | §⑧ |
| 协调 | #1 建议 PJSIP realtime 落 Postgres(`@prisma/adapter-pg`) | 应用主库实测是 **SQLite**（`prisma/schema.prisma` datasource=sqlite）。→ **Asterisk 的 PJSIP realtime 必须用它自己的独立 Postgres(ODBC)，绝不与应用 SQLite 耦合**；`VoiceCall` 仍镜像 `FaxJob`（SQLite 安全、无枚举） | §⑧§⑨§⑪ |

**复核确认属实、无需返工（不再重复核验）**：`webrtc=yes` 的 7 项展开 + `dtls_auto_generate_cert` 需另加；SHA-256 digest 须明文 password 现算、`password_digest=ALGO:hash` 需 realm 已知、要 Asterisk ≥20.12/21.7/22.2 + PJProject ≥2.15.1 + OpenSSL；`externip` 对 PJSIP 无效→用 transport `external_media_address`；`no-loopback-peers` 已被 `allow-loopback-peers` 取代、环回默认拒；coturn REST `username="expiry:userid"` + `base64(HMAC-SHA1(key=secret,msg=username))` + 时钟同步；别开 `secure-stun`（破坏 ICE）、保留 `no-rfc5780` 等防放大；浏览器对自签 `wss://` 直接拒连无「继续」；Asterisk 22/24 均 LTS。仓库侧：`PHOTON_VOICE` 不进 `SENDERS`→legacy 不重复包装、`byId` 以 id 去重无碰撞；`Capability` 已含 `voice-trunk/voice-pstn-in/voice-pstn-out`、`Transport` 已含 `sip-trunk/inbound-webhook`、`CommDriver` 第 89 行即「语音方法留 B 期」注释；`ChannelConfig=Record<string,string>` 任意键类型安全；i18n `Dictionary=typeof zh` 缺键编译报错；`VoiceCall↔FaxJob` 风格一致、`prisma db push` 可用；端点 helper `authenticateApiKey/keyAllowsMethod/extractBearer/getClientIp` 在 `api-auth.ts`、媒体路由「Bearer 或会话」双鉴权、入站 404/401/200-ignored 三态属实；StackEnigma 模板 content schema 逆出准确。

---

## ① 架构总览（文字拓扑）

一通电话只有一条腿需要 NAT 穿透：**浏览器 ⇄ Asterisk** 这条 WebRTC 腿（DTLS-SRTP + ICE + Opus）。**Asterisk ⇄ Photon** 那条是纯 SIP/RTP trunk，**不碰 ICE/TURN**。

```
浏览器 VoicePhone (JsSIP)
  │  ① 信令：SIP-over-WSS   →  wss://media.example.com:8089/ws   （只暴露 /ws，TLS 在边缘/反代终结）
  │  ② 媒体：DTLS-SRTP + ICE（Opus），经 coturn 收集 srflx/relay 候选
  ▼
┌─────────── Asterisk 22/24 LTS · res_pjsip（StatefulSet · 专用媒体节点/外部 VM · hostNetwork）───────────┐
│  transport-wss(8089 /ws)     transport-tls(5061→Photon)      HTTP(8088, 内网) = ARI /ari + /ari/events     │
│  endpoint: 浏览器坐席(webrtc=yes, opus) ──┐                 ┌── endpoint: photon-trunk(identify 认来源, TLS)│
│  context=from-webrtc                       │ B2BUA + mixing │   context=from-photon, outbound_auth(digest)  │
│                                            │ Opus↔G.711 转码 │                                              │
│  dialplan 仅 Stasis(qwqcourier,...)        └───────┬────────┘   ulaw/alaw                                   │
└────────────────────────────────────────────────────┼──────────────────────────────────────────────────────┘
        ARI(HTTP/WS, 仅内网 8088)  │                   │ SIP trunk: TLS 5061 + digest(SHA-256/MD5 由 Photon 定)
                                   ▼                   ▼
   QWQCourier Next.js 控制面  ◄──事件 WS/HMAC webhook──►  Photon SIP TRUNK ──► PSTN
   (DID→用户路由表 + trunk 凭证 存 QWQCourier DB；CDR 由 ARI 事件/webhook 回填)   (入站 INVITE→我方唯一 destinationUri)

                     coturn(TURN/STUN) —— 独立 VM / 专用节点（公网 UDP）
                     · 浏览器向它要 srflx(STUN)/relay(TURN REST 临时凭证) 候选
                     · 走中继时媒体路径：浏览器 ⇄ coturn(relay) ⇄ Asterisk(公网候选)
```

**coturn 的位置与两侧 ICE 候选来源（复核 F5 已厘清）**：
- **浏览器侧**：ICE 服务器**不写在 Asterisk**，由控制面 `issueRealtimeGrant` 把 `iceServers`（含 coturn 的 TURN REST 临时凭证）下发给 JsSIP。
- **Asterisk 侧**：Asterisk 跑在有干净公网地址的专用媒体节点，**首选在 `rtp.conf` 用 `[ice_host_candidates]` 把公网 IP 作为 host 候选，根本不配 STUN/TURN**。只有 Asterisk 自己也在 NAT 后、无公网路径时才需要 relay——那时用**独立的第二台 coturn**（lt-cred/userdb 或 turn_secret 表），**绝不**在跑 `use-auth-secret` 的那台上再加静态 `user=` 账号（二者不能共存）。
- **SSRF × Asterisk 可达性冲突**：coturn 会 `denied-peer-ip` 封死私网。若 Asterisk 只有私网 pod IP，relay 给它会被 deny 拦掉→黑音。解法：让 Asterisk 以**公网候选**出现（首选，见上），或精确 `allowed-peer-ip=<Asterisk 那一个媒体地址>`（allow 优先于 deny，切忌放宽到整段私网）。

**GPLv2 红线**：Asterisk 独立进程/容器，QWQCourier 只经 ARI/网络调用，**绝不链接进 Next.js 主镜像**。

---

## ② Asterisk 配置（http / pjsip / rtp / ARI + dialplan）

目标版本 **Asterisk 22 LTS（或 24 LTS，选项一致）+ res_pjsip**；需模块 `res_crypto`、`res_http_websocket`、`res_pjsip_transport_websocket`、`codec_opus`（缺任一 WebRTC 不工作，autoload 即可，确认已装）。
来源（逐条官方，已查证）：docs.asterisk.org《Configuring Asterisk for WebRTC Clients》《ICE in Asterisk》《Configuring res_pjsip to work through NAT》《PJSIP Authentication》《Secure Calling Tutorial》《Getting Started with ARI》《Channels REST API》《PJSIP Troubleshooting Guide》；asterisk.org 2025-02-26 SHA-256 公告；`configs/samples/rtp.conf.sample`(22 分支)。

### 2.1 `http.conf` —— WSS 信令 + ARI（**WSS 与 ARI 必须分端口/分 bind，复核 F4/P1**）〔当前版本已查证；分端口为复核采纳〕

```ini
[general]
enabled=yes
bindaddr=0.0.0.0            ; 明文 HTTP：承载 ARI(/ari) + ARI 事件 WS(/ari/events)
bindport=8088               ; ★ 仅内网（NetworkPolicy 只放行控制面 Pod；绝不对公网开）
; --- WSS（浏览器 SIP-over-WSS 信令，TLS）---
tlsenable=yes
tlsbindaddr=0.0.0.0:8089    ; 官方约定端口；对浏览器开放的只有 /ws
tlscertfile=/etc/asterisk/keys/fullchain.pem   ; ★ 生产必须浏览器公信 CA（Let's Encrypt），见 §⑪ 风险
tlsprivatekey=/etc/asterisk/keys/privkey.pem
```

> **复核 F4/P1 关键事实**：Asterisk 内置 HTTP server 只有一套 URI handler，`/ari`、`/ws`、`/httpstatus` 在 `bindaddr`(明文) 与 `tlsbindaddr`(TLS) **两个监听上都提供**，无法「ARI 绑 loopback、WSS 绑 0.0.0.0」分开。因此：
> - **ARI 走 8088（内网，0.0.0.0），靠 NetworkPolicy/防火墙只放行控制面；控制面连 `http://asterisk:8088/ari`，不跨公网。**
> - **浏览器只经一个只转发 `/ws` 的反代/边缘到 Asterisk 的 8089**（或由平台 L7 网关终结 TLS 后内网转 8088 的明文 ws）；**绝不把 `:8089/ari` 暴露公网**。
> - 上线必测：`asterisk -rx 'http show status'`，再从公网 `curl https://media.example.com:8089/ari/asterisk/info` 确认**不可达**（应被反代/网络策略拦掉）。

### 2.2 `pjsip.conf`

```ini
;===== transport：到浏览器(wss) =====〔当前版本已查证：wss 下除 bind 外参数被忽略，TLS 看 http.conf〕
[transport-wss]
type=transport
protocol=wss
bind=0.0.0.0

;===== transport：到 Photon(tls 5061) =====〔verify_server 为复核 F3 采纳〕
[transport-tls]
type=transport
protocol=tls
bind=0.0.0.0:5061
cert_file=/etc/asterisk/keys/fullchain.pem      ; 我方证书（Photon 若要求客户端证书时用；纯出站且不要求可留空）
priv_key_file=/etc/asterisk/keys/privkey.pem
ca_list_file=/etc/asterisk/keys/ca-bundle.crt   ; 校验 Photon 服务器证书用
verify_server=yes                               ; ★ 复核 F3：res_pjsip 默认 no！不显式开启 = 不校验 Photon 证书 = 可被 MITM
method=tlsv1_2                                   ; 勿用已废弃 sslv23；按 Photon 支持取 tlsv1_2/tlsv1_3 〔需部署时再核实 Photon 的 TLS 版本〕
; 媒体节点在 NAT/LB 后时补：external_media_address=<公网IP> / external_signaling_address=<公网IP> / local_net=<内网段>

;===== 浏览器 WebRTC endpoint 模板 =====〔webrtc=yes 7 项展开 + dtls 自动证书：当前版本已查证〕
; webrtc=yes 等价展开：use_avpf=yes, media_encryption=dtls, dtls_verify=fingerprint,
;                      dtls_setup=actpass, ice_support=yes, media_use_received_transport=yes, rtcp_mux=yes
[webrtc-tpl](!)
type=endpoint
transport=transport-wss         ; ★ 必须显式绑 wss，否则选错 transport 呼叫失败(ASTERISK-24602)
webrtc=yes
dtls_auto_generate_cert=yes     ; ★ DTLS-SRTP 的媒体证书（与 http.conf 的 WSS TLS 证书是两张，别混！）
context=from-webrtc
disallow=all
allow=opus,ulaw                 ; opus 给浏览器；ulaw 便于 B2BUA 转码到 Photon G.711 trunk
direct_media=no                 ; ★ WebRTC 必须：Asterisk 锚定在媒体路径上（DTLS/ICE/转码/CDR 都要）
; rewrite_contact：WSS 下是否必需社区有分歧 → 按 SIP 抓包定，别照抄（见 §⑪）〔需部署时再核实〕

;===== Photon trunk =====
[photon-trunk]
type=aor
contact=sip:PHOTON_SIP_HOST:5061\;transport=tls   ; Photon 非 registrar → 静态 contact，无注册
qualify_frequency=60                               ; OPTIONS 探活（可选，确认 Photon 接受 OPTIONS）〔需部署时再核实〕

[photon-auth]
type=auth
auth_type=digest                 ; userpass/md5 已废弃，自动转 digest
username=PROJECT_ID              ; = QWQCourier 侧 projectId
password=PROJECT_SECRET          ; ★ 必须明文：SHA-256 响应要现算，预哈希 MD5 值算不出 SHA-256
supported_algorithms_uac=SHA-256, MD5   ; ★ 复核 F7：这是「允许集」，顺序≠偏好；偏好由 Photon(UAS) 首挑战决定，无法强制 SHA-256（MD5 回退）
; 不想存明文可改逐算法预哈希（需 realm 已知，不能用空/`*`）：
;   password_digest=SHA-256:<hex>
;   password_digest=MD5:<hex>
; 构建门槛：SHA-256 需 Asterisk ≥20.12/21.7/22.2 + PJProject ≥2.15.1 + OpenSSL；上线前 `pjproject show buildopts` + `pjsip show endpoint photon-trunk` 自证

[photon-identify]                ; 入站不过 auth，仅按来源 IP 认 → context from-photon〔需部署时再核实 Photon 源 IP，见 §⑩〕
type=identify
endpoint=photon-trunk
match=PHOTON_SRC_IP              ; Photon 出站信令源 IP/CIDR，可多行
; srv_lookups=yes               ; 若 Photon 只给域名
; match_header=From: <.*@photon\.codes>   ; 退路（弱，配合 TLS+ACL）

[photon-trunk]
type=endpoint
context=from-photon              ; 入站落「锁死」上下文（除 Stasis 无别处去，防盗打）
transports=transport-tls
aors=photon-trunk
outbound_auth=photon-auth        ; 选项名是 outbound_auth（不是 auth_outbound）
from_user=OUR_DID                ; From user 兜底（真正主叫由 originate callerId 覆盖）
from_domain=OUR_SIP_DOMAIN       ; 很多 ITSP 按 From domain 认/路由〔需部署时再核实 Photon 要求〕
disallow=all
allow=ulaw,alaw                  ; trunk 腿 G.711；Opus↔G.711 转码在 B2BUA
direct_media=no
rtp_symmetric=yes
force_rport=yes
rewrite_contact=yes              ; Photon 在 NAT/LB 后时纠正 contact
; media_encryption=sdes          ; 仅当 §⑩ 核实 Photon 支持 SRTP 才开；否则 trunk 腿 RTP 明文（合规风险 §⑪）

;===== 浏览器坐席：每用户动态下发（PJSIP Realtime/sorcery）=====〔当前版本已查证；用独立 Postgres，见 §⑧〕
; 推荐 realtime 把 endpoint/aor/auth 存进 Asterisk 自己的 Postgres(ODBC)，控制面写行即动态增删用户。
; ⚠️ 这套 DB 是 Asterisk 专用，与 QWQCourier 的 SQLite 主库解耦（复核协调项）。
```

`sorcery.conf` / `extconfig.conf` / `res_odbc.conf`（指向 **Asterisk 专用 Postgres**，非应用库）：

```ini
; sorcery.conf
[res_pjsip]
endpoint=realtime,ps_endpoints
auth=realtime,ps_auths
aor=realtime,ps_aors
; extconfig.conf
[settings]
ps_endpoints => odbc,asterisk,ps_endpoints   ; 新版驱动名 odbc（老文 pgsql 已过时）〔需部署时再核实驱动名〕
ps_auths     => odbc,asterisk,ps_auths
ps_aors      => odbc,asterisk,ps_aors
```
- **表结构**用 Asterisk 自带 `contrib/ast-db-manage`(Alembic) 生成，别手搓。
- **规模坑**：100+ endpoint 时 realtime 会向 Postgres 洪泛查询 → 加 `memory_cache`，`contact` 不走 realtime（社区共识）。

### 2.3 `rtp.conf`〔端口段/ICE：当前版本已查证；端口按 §⑥ 并发目标取值〕

```ini
[general]
rtpstart=20000                 ; 见 §⑥：按真实并发收窄，别开 49152-65535 全段
rtpend=20400
; icesupport=true 默认即开，不要关
; --- Asterisk 以公网候选出现（首选，免 TURN，复核 F5）---
[ice_host_candidates]
; <本地地址> => <对外通告地址>[,include_local_address]
10.0.3.17 => 203.0.113.9       ; Pod/容器内网 IP → 公网出口 IP（一对一 NAT 场景）
; ⚠️ 用了 ice_host_candidates 就几乎肯定不要再配 stunaddr/turnaddr（二选一，别叠加）
; 仅当 Asterisk 自己也在 NAT 后无公网路径时才配（并用独立第二台 coturn 的 TURN 凭证）：
; stunaddr=turn2.example.com:3478
; turnaddr=turn2.example.com:3478
; turnusername=<静态> / turnpassword=<静态>   ; Asterisk 无 TURN REST 逻辑，只吃静态长期凭证
```

### 2.4 `ari.conf` + dialplan（dialplan 只做极薄引流，业务在 Node 控制面）〔当前版本已查证〕

```ini
; ari.conf
[general]
enabled=yes
pretty=yes
[qwqcourier]
type=user
read_only=no
password=ARI_STRONG_SECRET     ; 非 demo 的 asterisk/asterisk；从 QWQCourier enc:v1: 解密注入
```

```ini
; extensions.conf —— 唯一职责：进 Stasis，并锁死上下文（都不含能直拨 PSTN/本地分机的 pattern，防 toll-fraud）
[from-photon]
exten => _[+0-9].,1,NoOp(IN DID=${EXTEN} CLID=${CALLERID(num)})
 same => n,Stasis(qwqcourier,inbound,${EXTEN},${CALLERID(num)})
 same => n,Hangup()
[from-webrtc]
exten => _X.,1,NoOp(OUT agent=${CHANNEL(endpoint)} -> ${EXTEN})
 same => n,Stasis(qwqcourier,outbound,${EXTEN})
 same => n,Hangup()
```

**ARI 编排要点（Node 控制面侧）**：
- 事件 WS：`ws://asterisk:8088/ari/events?api_key=qwqcourier:<secret>&app=qwqcourier`（**内网 8088**，复核 F4/P1）。进入 Stasis 的 channel + 用 `app=` 发起的 channel 会被自动订阅。
- 出站 originate：`POST http://asterisk:8088/ari/channels`，`endpoint=PJSIP/<number>@photon-trunk`、**`app=qwqcourier`（必须，否则无 hangup 等后续事件）**、`appArgs`、`callerId`、`timeout`、`variables`、`originator`。
- 要控「应答前」（早媒体/先入桥）：`POST /ari/channels/create`→入桥→`POST /ari/channels/{id}/dial`（未在 app 内调 dial 报 409）。
- CDR 事件映射：`StasisStart`→建记录；`ChannelStateChange(Up)`/`ChannelConnectedLine`→记应答；`Dial`(dialstatus)→呼叫结果；`ChannelHangupRequest`→挂断方；`StasisEnd`/`ChannelDestroyed`→结束+算时长。
- 三条流：(a) 出站浏览器→trunk→PSTN：两腿入同一 mixing bridge；(b) 入站 Photon→振铃在线浏览器：`identify`→`from-photon`→Stasis→控制面查 DID→用户→并发 originate 多在线端点、先 Up 入桥其余 `DELETE`；(c) click-to-call（最轻里程碑）：两条 G.711 腿纯 RTP relay、不碰 DTLS/ICE/转码，先验 trunk。

---

## ③ coturn `turnserver.conf`〔coturn ≥4.18/4.19：当前版本已查证；4.6 为复核 F2 否决〕

来源：coturn man page(当前版)、enablesecurity 硬化指南、coturn 示例 conf、draft-uberti-rtcweb-turn-rest。占位符按环境替换；密钥走 env/Secret 注入，不入镜像。

```ini
###############################################################################
# QWQCourier 媒体栈 TURN/STUN — coturn ≥4.18（复核 F2：4.6 早于 SSRF/CVE 修复，禁用）
###############################################################################
# ---------- 监听 / 中继 / 公网地址 ----------
listening-ip=0.0.0.0
relay-ip=${POD_OR_NODE_IP}          ; 只填 IPv4 → 只分配 IPv4 中继，避免 v6 旁路绕过 deny
external-ip=${PUBLIC_IP}/${POD_OR_NODE_IP}   ; 云上 1:1 NAT/LB：PUBLIC/PRIVATE；hostNetwork 直接公网 IP 则只写 ${PUBLIC_IP}

# ---------- 端口（详见 §⑥）----------
listening-port=3478
tls-listening-port=5349
#alt-tls-listening-port=443          ; 可选：穿透只放行 443 的严格防火墙
min-port=49160                       ; ★ 复核 nit：与 §⑥/Asterisk RTP 按同一并发目标取值
max-port=49560                       ; （此处 ~400 口，目标 ~100 并发；别开默认 49152-65535 全段）

# ---------- TLS（5349/DTLS/turns: 用；k8s TLS Secret 挂载）----------
cert=/etc/coturn/certs/tls.crt
pkey=/etc/coturn/certs/tls.key
no-tlsv1
no-tlsv1_1
cipher-list="DEFAULT"

# ---------- 鉴权：TURN REST 时限凭证 ----------
use-auth-secret                      ; 隐式启用 lt-cred-mech；一次只用这一种机制，别再配静态 user=
static-auth-secret=${TURN_SHARED_SECRET}   ; 与 Next.js issueRealtimeGrant 同值；env/Secret 注入
realm=turn.${YOUR_DOMAIN}
stale-nonce=600

# ---------- SSRF / 内网探测防护（依赖 coturn ≥4.13，复核 F2）----------
no-multicast-peers
denied-peer-ip=0.0.0.0-0.255.255.255
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=100.64.0.0-100.127.255.255
denied-peer-ip=127.0.0.0-127.255.255.255
denied-peer-ip=169.254.0.0-169.254.255.255      ; 含云元数据 169.254.169.254
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.168.0.0-192.168.255.255
# 若 Asterisk 只有私网 IP、必须让 coturn 中继给它：精确放行它一个地址（allow 优先 deny）
#allowed-peer-ip=${ASTERISK_MEDIA_IP}
# ⚠️ 绝不开 allow-loopback-peers（环回默认已拒）

# ---------- 配额/限速（抗 DoS）----------
user-quota=6
total-quota=600                      ; 别设太小：协商期探测连接也计入
max-bps=250000                       ; ★ 复核 nit：单位是 bytes/s（不是 bit）；Opus 远用不到，纯防跑流量；0=不限
no-tcp-relay

# ---------- 反放大/反扫描 ----------
no-rfc5780
no-stun-backward-compatibility
response-origin-only-with-rfc5780
fingerprint

# ---------- 管理 CLI（复核 F1：no-cli 未被移除，4.6→4.19 可用；CLI 默认即 OFF）----------
no-cli                               ; ★ 彻底关 CLI 最稳；不写它 CLI 也默认 OFF
# 若非要开 CLI 调试：cli-ip=127.0.0.1 + 强 cli-password（绑回环+口令）

# ---------- 进程/可观测 ----------
proc-user=turnserver
proc-group=turnserver
syslog
# prometheus                         ; 可选，/metrics 9641，仅集群内网
```
IPv6 若启用须同封 `::1`、`::ffff:0:0/96`、`fc00::/7`、`fe80::/10`、`64:ff9b::/96`（coturn ≥4.13 默认已拒 link-local/ULA/site-local，显式写做纵深防御）。

---

## ④ docker-compose.yml（完整 · 自托管裸机/VM，host 网络）

> **复核 P3/P2 采纳**：StackEnigma 当时**无公网 UDP、无 hostNetwork** 原语（§⑦ 证据），故媒体栈（Asterisk RTP + coturn 的 UDP）**必须跑在集群外 VM / 专用媒体节点**，本 compose 即该形态。把它喂给 `from-compose` 会**静默丢弃** `network_mode/cap_add/UDP 段` → 生成一个「容器起得来但媒体不通」的模板，**不要那样做**。
>
> ⚠️ **更新（见 §⑫）**：平台 **PR #1560「主机网络」模式**（Labs 内测、未在真实集群跑过）补上了公网 UDP + 端口原样保留。**若工作区有自管、直连公网的专用单机**，媒体栈可改走主机网络直接上平台，不再强制外部 VM——但**此句与「必须外部 VM」都标「待 PR #1560 真机实测确认」**，外部 VM 仍是默认/无自管机时的唯一路径。详见 §⑫。

```yaml
name: qwqcourier-media
# 媒体面必须 host 网络（UDP 大段 + relay 地址=宿主公网 IP）。密钥走 env/Secret，thin-image entrypoint 用 envsubst 渲染 *.conf.tmpl。
services:
  asterisk:
    # FROM andrius/asterisk:22（社区镜像，锁 tag+@sha256 digest）+ *.conf.tmpl + entrypoint(envsubst)
    image: ghcr.io/qwqcourier/media-asterisk:22@sha256:REPLACE_WITH_DIGEST
    restart: unless-stopped
    network_mode: host
    cap_add: [ NET_ADMIN ]           # 可选（QoS/iptables）；非必须可删
    environment:
      TZ: ${TZ:-UTC}
      PUBLIC_IP: ${PUBLIC_IP:?required}
      MEDIA_DOMAIN: ${MEDIA_DOMAIN:?required}
      WEBRTC_WSS_PORT: ${WEBRTC_WSS_PORT:-8089}
      ARI_HTTP_PORT: ${ARI_HTTP_PORT:-8088}          # 仅内网
      SIP_TLS_PORT: ${SIP_TLS_PORT:-5061}
      RTP_START: ${RTP_START:-20000}
      RTP_END: ${RTP_END:-20400}
      PHOTON_SIP_HOST: ${PHOTON_SIP_HOST:?required}
      PHOTON_SIP_PORT: ${PHOTON_SIP_PORT:-5061}
      PHOTON_SIP_USERNAME: ${PHOTON_SIP_USERNAME:?required}  # = projectId
      PHOTON_SIP_PASSWORD: ${PHOTON_SIP_PASSWORD:?required}  # = projectSecret（密钥）
      PHOTON_SRC_IP: ${PHOTON_SRC_IP:?required}              # identify match（§⑩ 必问 Photon）
      PHOTON_DID: ${PHOTON_DID:?required}
      PHOTON_AUTH_ALGORITHMS: ${PHOTON_AUTH_ALGORITHMS:-SHA-256,MD5}  # 允许集，非偏好（复核 F7）
      ARI_USERNAME: ${ARI_USERNAME:-qwqcourier}
      ARI_PASSWORD: ${ARI_PASSWORD:?required}                # 密钥·自托管必填不可空（复核 P5）
      PG_REALTIME_DSN: ${PG_REALTIME_DSN:?required}          # Asterisk 专用 Postgres(ODBC)，非应用 SQLite
      TURN_SECRET: ${TURN_SECRET:?required}                  # 密钥·= coturn static-auth-secret
      TURN_REALM: ${TURN_REALM:-${MEDIA_DOMAIN}}
      RECORDING_ENABLED: ${RECORDING_ENABLED:-false}
    volumes:
      - asterisk-lib:/var/lib/asterisk
      - asterisk-spool:/var/spool/asterisk
      - asterisk-logs:/var/log/asterisk
      - cdr:/var/log/asterisk/cdr-csv
      - ${TLS_CERT_DIR:-./certs}:/etc/asterisk/keys:ro       # fullchain.pem + privkey.pem（见 §⑤ P4）
    depends_on: [ coturn, realtime-db ]

  coturn:
    image: coturn/coturn:4.19@sha256:REPLACE_WITH_DIGEST     # 复核 F2：≥4.18/4.19，禁 4.6
    restart: unless-stopped
    network_mode: host
    environment:
      TZ: ${TZ:-UTC}
      PUBLIC_IP: ${PUBLIC_IP:?required}
      TURN_REALM: ${TURN_REALM:-${MEDIA_DOMAIN}}
      TURN_SECRET: ${TURN_SECRET:?required}                  # 密钥·与 asterisk 同值
      TURN_PORT: ${TURN_PORT:-3478}
      TURN_TLS_PORT: ${TURN_TLS_PORT:-5349}
      TURN_MIN_PORT: ${TURN_MIN_PORT:-49160}
      TURN_MAX_PORT: ${TURN_MAX_PORT:-49560}
    volumes:
      - ${TLS_CERT_DIR:-./certs}:/etc/coturn/certs:ro
      - coturn-data:/var/lib/coturn
    command: [ "-c", "/etc/coturn/turnserver.conf" ]         # entrypoint 渲染后再读

  realtime-db:
    image: postgres:16@sha256:REPLACE_WITH_DIGEST            # Asterisk PJSIP realtime 专用（ps_* 表），与应用库解耦
    restart: unless-stopped
    environment:
      POSTGRES_DB: asterisk
      POSTGRES_USER: asterisk
      POSTGRES_PASSWORD: ${PG_REALTIME_PASSWORD:?required}   # 密钥
    volumes:
      - realtime-db-data:/var/lib/postgresql/data

volumes:
  asterisk-lib: {}
  asterisk-spool: {}
  asterisk-logs: {}
  cdr: {}
  coturn-data: {}
  realtime-db-data: {}
```

> **复核 P5**：`${VAR:?required}` 让缺失即报错中止（避免空口令）。thin-image entrypoint 应对密钥类实现「空则随机生成并落盘 + 打印一次」，不能依赖 StackEnigma 的 `generate:true`（那只存在于平台变量模型）。

---

## ⑤ 环境变量表

| 变量 | 说明 | 默认值 | 是否密钥 | 备注 |
|---|---|---|---|---|
| `PUBLIC_IP` | 对外公网 IP（external_media/signaling、external-ip、RTP advertised） | — | 否 | 必填 |
| `MEDIA_DOMAIN` | WSS/SIP-TLS/DTLS 证书域名、TURN realm 默认 | — | 否 | 必填 |
| `TLS_CERT_DIR` | 证书来源目录（fullchain.pem+privkey.pem） | `./certs` | 否 | 见下 P4 两种链路 |
| `WEBRTC_WSS_PORT` | 浏览器 WSS 端口（只暴露 /ws） | `8089` | 否 | 公网（经反代/边缘） |
| `ARI_HTTP_PORT` | ARI/事件 WS 端口 | `8088` | 否 | **仅内网**（复核 F4/P1） |
| `SIP_TLS_PORT` | 到 Photon 的 SIP-TLS | `5061` | 否 | |
| `RTP_START`/`RTP_END` | Asterisk RTP 段 | `20000`/`20400` | 否 | 按并发收窄（§⑥） |
| `PHOTON_SIP_HOST` | Photon 中继 host | — | 否 | 必填 |
| `PHOTON_SIP_USERNAME` | digest 用户名（=projectId） | — | 否 | 必填 |
| `PHOTON_SIP_PASSWORD` | digest 口令（=projectSecret） | — | **是** | 必填·明文（SHA-256 现算） |
| `PHOTON_SRC_IP` | Photon 出站信令源 IP/CIDR（identify match） | — | 否 | 必填·§⑩ 必问 Photon |
| `PHOTON_DID` | 入站 DID / 默认主叫线 | — | 否 | 必填 |
| `PHOTON_AUTH_ALGORITHMS` | `supported_algorithms_uac` 允许集（**非偏好**，复核 F7） | `SHA-256,MD5` | 否 | 实际用哪种由 Photon 定 |
| `ARI_USERNAME` | ARI 用户 | `qwqcourier` | 否 | |
| `ARI_PASSWORD` | ARI 口令（仅内网） | — | **是** | 自托管必填不可空（P5）；StackEnigma 侧可 `generate` |
| `PG_REALTIME_DSN` / `PG_REALTIME_PASSWORD` | Asterisk 专用 Postgres（ps_* realtime） | — | 口令**是** | 与应用 SQLite 解耦 |
| `TURN_SECRET` | coturn `static-auth-secret`（HMAC，与 Node 同值） | — | **是** | 自托管必填；StackEnigma 侧可 `generate` |
| `TURN_REALM` | TURN realm | `=MEDIA_DOMAIN` | 否 | |
| `TURN_PORT`/`TURN_TLS_PORT` | 3478/5349 | `3478`/`5349` | 否 | |
| `TURN_MIN_PORT`/`TURN_MAX_PORT` | relay 段 | `49160`/`49560` | 否 | 与 RTP 段同并发目标 |
| `RECORDING_ENABLED` | 录音开关 | `false` | 否 | |
| `VOICE_GRANT_TTL` | （QWQCourier 侧）TURN/SIP 凭证有效期(秒) | `3600` | 否 | 复核 P7 统一；须 ≥ 最长通话，见 §⑪ |
| `TZ` | 时区 | `UTC` | 否 | |

**复核 P4 —— WSS 证书链路（二选一，不能用平台自动签发喂 Asterisk 自管 TLS）**：
- **链路①（推荐 StackEnigma 用）**：WSS 经平台 L7 网关终结 TLS（平台持证书，`createDomain` 自动签发即可）→ 网关反代到 Asterisk **内网明文 ws**（Asterisk 侧不配 tls 证书）。
- **链路②（自托管/裸 VM 用）**：Asterisk 自管 8089 TLS → 证书只能 `uploadDomainCertificate tlsMode=provided`（自带）或媒体节点自跑 ACME，**不能**用 `createDomain` 自动签发（`getDomainCertificate` 不含私钥）。`dtls_auto_generate_cert=yes` 只管 DTLS，不解决 WSS 的受信证书需求。

---

## ⑥ 端口清单

目标并发 **N≈100 路**（每通 Asterisk 侧约 2 腿；RTP 段/relay 段按同一 N 取值，消除原始研究 200 口 vs 40 口的不一致——复核 nit）。

| 端口 | 协议 | 服务 | 用途 | 暴露范围 |
|---|---|---|---|---|
| 8089 | TCP | Asterisk | WSS（浏览器 SIP-over-WSS，只转发 `/ws`） | 公网（经反代/边缘，TLS 终结） |
| 8088 | TCP | Asterisk | ARI `/ari` + 事件 WS `/ari/events` | **仅内网**（NetworkPolicy/反代限控制面 Pod；复核 F4/P1） |
| 5061 | TCP | Asterisk | SIP-TLS（↔ Photon trunk） | 出向到 Photon；入向按 Photon 要求 |
| 20000–20400 | UDP | Asterisk | RTP 媒体（~400 口 / N≈100） | 必达公网 |
| 3478 | UDP+TCP | coturn | STUN/TURN（明文） | 必达公网 |
| 5349 | UDP+TCP | coturn | STUN/TURN over TLS（`turns:`） | 必达公网 |
| 443 | TCP（可选 alt-tls） | coturn | TURN/TLS（穿严格防火墙） | 公网 |
| 49160–49560 | UDP | coturn | TURN relay 段（~400 口 / N≈100，与 RTP 段同目标） | 必达公网，且与防火墙 UDP 放行段**完全一致** |
| 5432 | TCP | realtime-db | Asterisk 专用 Postgres | 仅内网 |
| 9641 | TCP（可选） | coturn | Prometheus `/metrics` | 仅集群内网 |

**k8s 结论（复核 P2，已据只读 op 判定）**：StackEnigma 的 `openPort(udp)`「不能映射公网端口」、`createPublicPort` 只给公网 TCP、无 hostNetwork/cap 原语 → **经网关的公网 UDP 做不到**。上表所有 UDP 行只能落**集群外 VM / 专用媒体节点 hostNetwork**。
>
> ⚠️ **更新（见 §⑫）**：以上针对「经平台网关」的端口原语。**PR #1560「主机网络」模式**让服务直连宿主网卡、声明端口原样出现在公网 IP（含 UDP、不经网关、端口号不变），恰好满足 SIP/RTP/TURN。因此上表 UDP 行在**自管直连公网单机 + 主机网络**下可直接落平台——**待 PR #1560 真机实测确认**。§⑫ 给出「网络」页端口声明清单与安全基线。

---

## ⑦ StackEnigma 一键模板打包步骤（字段映射 + 写操作名，**执行需用户确认**）

> **诚实前置（复核 P2/P3，已据只读 op 确认）**：StackEnigma 模板是「单主 HTTP 端口」形态（`apps[].port` 单整数，无 ports 数组/protocol/network_mode/cap），**经网关**无公网 UDP。因此**一键模板本身最多只能表达 ARI/WSS/SIP-TLS 的 HTTP/TCP 面 + 部署变量**；UDP 端口段不在模板里、而在部署后各服务的「网络」页配置。
>
> ⚠️ **更新（见 §⑫）**：**PR #1560「主机网络」模式**让 Asterisk+coturn 直接上平台成为可能——模板负责镜像/变量脚手架，**端口段（含 UDP）部署后到「网络」页声明**。`deploy/stackenigma/qwqcourier-media.template.json` 已按「主机网络专用」改写（PUBLIC_IP 可选、新增 coturn app、SE_HOST_* 文档）。外部 VM（§④）仍是默认/回退路径。整段**待 PR #1560 真机实测确认**。

**模板 content schema（从真实官方模板只读逆出，复核确认准确）**：
```jsonc
{
  "apps": [{ "name":"", "main":true, "image":"repo/img:tag@sha256:…", "port":8089,
             "args":null, "envKeys":["PUBLIC_IP","MEDIA_DOMAIN", …],
             "volumes":[{"name":"asterisk-lib","mountPath":"/var/lib/asterisk"}] }],
  "databases": [],                 // 可加 "postgres"（但那是应用托管 DB，非 Asterisk realtime 的外部 DB）
  "variables": [{ "key":"TURN_SECRET","label":"TURN 密钥","description":"…",
                  "secret":true,"generate":true,"required":true,"default":"false" }],
  "readme":"…","screenshots":[],"category":"通讯","icon":"…","logo":"…","tags":[], "source":"…","website":"…","name":"…","desc":"…"
}
```
**字段映射**：`PHOTON_SIP_PASSWORD`/`PG_REALTIME_PASSWORD`→`secret:true, required:true`（不可 generate，须用户填）；`TURN_SECRET`/`ARI_PASSWORD`→`secret:true, generate:true`（留空平台随机生成）；`PUBLIC_IP`/`MEDIA_DOMAIN`/`PHOTON_SIP_HOST`/`PHOTON_SIP_USERNAME`/`PHOTON_SRC_IP`/`PHOTON_DID`→`required` 无默认；其余给 `default`。变量 key 可与 envKey 不同（如 `ADMIN_PASSWORD`→`NEXTCLOUD_ADMIN_PASSWORD`）。

| 步 | 操作名（工具） | 读/写 | 作用 |
|---|---|---|---|
| 0 | `list_workspaces`（只读） | 读 | 选 `QWQ-SEnigma` 或个人工作区 |
| 1 | `POST /v1/my-templates/validate`（execute_operation） | **写·sensitive → confirmation_required，执行需用户确认** | 校验 compose/content；**务必先跑**看平台保留/丢弃哪些字段（UDP/host/cap 会被丢） |
| 2a | `POST /v1/my-templates/from-compose`（execute_operation） | **写·sensitive，执行需用户确认** | 由 compose 生成草稿（**注意**：其 schema `additionalProperties:true`，多半只把 `${VAR}` 抽成普通变量，**不会**自动设 secret/generate/required，须步 3 精修） |
| 2b | 或 `createMyTemplate {key, content}`（execute_operation） | **写，执行需用户确认** | 直接用手写 content 建草稿 |
| 3 | `updateMyTemplate {tid, content}`（execute_operation） | **写，执行需用户确认** | 精修 variables(secret/generate/required/default/label) + readme/category/icon/tags |
| 4 | 截图：**控制台 UI 上传**（无上传写操作）；`listMyTemplateScreenshots`(读) 核对、`deleteMyTemplateScreenshot`(写) 删 | 读/写 | readme 截图 |
| 5 | `submitMyTemplate {tid}`（execute_operation） | **写，执行需用户确认** | 提交审核 |
| 6 | `setMyTemplateListed {tid, listed:true}`（execute_operation） | **写，执行需用户确认** | 审核通过后上架 |
| 部署 | `deployTemplate {id, key, variables{}, image?/images?}`（execute_operation） | **写·⚠️ 实测 sensitive:false（无人工确认闸门）** | 一键部署会直接起真实付费基建——**自动化调用须格外谨慎**（复核 nit） |
| 读 | `getMyTemplate`/`getTemplate`/`listMyTemplateVersions`/`exportProjectTemplate`/`getDeployButton`（read_operation） | 读 | 查详情/历史/反导出/部署按钮 |

> 所有 sensitive 写操作返回 `confirmation_required` + 浏览器链接，须 **Token 属主本人**打开确认再带 `confirmationId` 重试——这些都留到真正发布阶段由用户执行，本设计不触发。另需向平台确认：模板 app/volume 能否映射为「StatefulSet 滚动升级、通话中不重启」语义（计划要求非 Recreate）。

---

## ⑧ QWQCourier 语音侧实现清单（按文件）

仓库根 `C:\Users\xurui\Documents\qwq-massage`，路径相对该根。贴合传真侧 `fax` 镜像。**真正 RTP/SRTP 永不过 Next.js**，驱动只做控制面。

### 关键取舍（先让负责人知道）
1. **id=`PHOTON_VOICE`，归入新方式 `VOICE`，绝不进 `SENDERS`。** `legacy.ts:29` 的 `Object.keys(SENDERS).map(...)` 只把 `SENDERS` 里的 provider 自动包成 driver；语音不进 `SENDERS` ⇒ legacy 不生成包装 ⇒ 无重复；消息侧 `PHOTON`(id=PHOTON) 与 `PHOTON_VOICE` 在 `byId` 不碰撞。像 `telnyx-fax` 那样在 `registry.ts` 的 `DRIVERS[]` 显式追加一行。（legacy.ts 顶部「10 个 SENDERS」注释实为 12，可顺手更正。）
2. **复用现有渠道 CRUD，零新增管理 UI。** 加 `METHODS.VOICE`+`PROVIDERS.VOICE`+`PROVIDER_FIELDS.PHOTON_VOICE` 后即可在渠道配置里建 VOICE 渠道；凭证经 `enc:v1:` 加密（`secretKeysOf` 优先读 driver.credentialSpec 的 `secret:true`）。
3. **QWQCourier 存的是「媒体服务器对接 + TURN + webhook」凭证，不是 Photon 的 SIP 口令**（后者只活在 Asterisk trunk 腿）。浏览器永远只拿指向**我方 Asterisk 边缘**的短时效凭证。

### 修改文件
- `src/lib/comm/types.ts` — 加语音类型；给 `CommDriver` 第 89 行注释处补 4 个可选方法（见下）。
- `src/lib/comm/registry.ts` — `import { photonVoiceDriver }` 并追加进 `DRIVERS[]`：`[...legacyDrivers, mockFaxDriver, telnyxFaxDriver, photonVoiceDriver]`。
- `src/lib/constants.ts` — `METHODS.VOICE="电话"`；`PROVIDERS.VOICE=[{key:"PHOTON_VOICE", label:{zh:"Photon 语音（SIP 中继 + 自建媒体）", en:"Photon Voice (SIP trunk + self-hosted media)"}}]`；`PROVIDER_FIELDS.PHOTON_VOICE`=下方 credentialSpec 去 `secret` 后的 `FieldDef[]`。
- `prisma/schema.prisma` — 新增 `VoiceCall`；`Channel` 加 `voiceCalls VoiceCall[]`（紧挨 `faxJobs FaxJob[]`）。**datasource 实为 sqlite** → `prisma db push`，无需手写 migration，模型无枚举。
- `src/lib/permissions.ts` — `IAM_FEATURES = ["channels","templates","fax","voice","test","apiKeys","logs"]`（当前缺 `voice`）。
- `src/components/sidebar.tsx` — config 组加 `{href:"/voice", key:"voice", icon: Phone}`（`import { Phone } from "lucide-react"`）。
- `src/lib/i18n/dictionaries.ts` — `nav.voice`、`methods.VOICE`、`pages.voice.*`、新 `voice` 块（zh+en 同构，缺键 TS 报错）。

### 新增文件
- `src/lib/comm/drivers/photon-voice.ts`（驱动）
- `src/lib/comm/voice.ts`（编排，镜像 `fax.ts`）
- `src/app/(app)/voice/page.tsx`（CDR 只读 + 软电话占位）
- `src/components/voice/voice-phone.tsx`（B1 占位；B2 换 JsSIP）
- `src/app/api/voice/inbound/[channelId]/route.ts`（入站 webhook，镜像 fax inbound）
- `src/app/api/voice/grant/route.ts`（会话领 WebRTC+TURN 凭证）
- `src/app/api/voice/calls/route.ts`（会话发起出站）
- `src/app/api/v1/voice/call/route.ts`（API 密钥 click-to-call）
- `src/app/api/v1/voice/[id]/recording/route.ts`（录音下载，双鉴权）

### `types.ts` 片段
```ts
export type VoiceDirection = "OUTBOUND" | "INBOUND";
export type VoiceCallStatus = "RINGING" | "ANSWERED" | "ENDED" | "FAILED" | "NO_ANSWER" | "BUSY";
export type VoiceInboundEvent =
  | { type: "incoming"; providerCallId: string; from?: string; to?: string }
  | { type: "status"; providerCallId: string; status: VoiceCallStatus; from?: string; to?: string;
      durationSec?: number; recordingRef?: string; error?: string };
export type VoiceOriginateInput = { to: string; from?: string; userExtension: string };
export type VoiceOriginateResult = { ok: boolean; providerCallId?: string; error?: string; info?: string };
export type RealtimeGrant = {
  sip?: { wssUrl: string; uri: string; authUser: string; password: string; realm?: string }; // ★ B1 可缺省（复核 P6）
  iceServers: { urls: string | string[]; username?: string; credential?: string }[];
  identity: { extension: string; displayName?: string };
  expiresAt: number;
};
export type RealtimeGrantContext = { userId: string; displayName?: string };
```
`CommDriver` 接口追加（第 89 行注释处）：
```ts
  verifyVoiceWebhook?(config: ChannelConfig, req: Request, rawBody: string): Promise<boolean>;
  parseVoiceInbound?(config: ChannelConfig, req: Request, rawBody: string): Promise<VoiceInboundEvent | null>;
  issueRealtimeGrant?(config: ChannelConfig, ctx: RealtimeGrantContext): Promise<RealtimeGrant>;
  originateCall?(config: ChannelConfig, input: VoiceOriginateInput): Promise<VoiceOriginateResult>;
```

### `VoiceCall` Prisma 模型（镜像 `FaxJob`；sqlite 安全）
```prisma
/// 通话记录（CDR）：录音存 COMM_MEDIA_DIR，DB 只存指针与状态
model VoiceCall {
  id             String    @id @default(cuid())
  direction      String    // OUTBOUND | INBOUND
  status         String    // RINGING | ANSWERED | ENDED | FAILED | NO_ANSWER | BUSY
  channelId      String?
  channel        Channel?  @relation(fields: [channelId], references: [id], onDelete: SetNull)
  groupCode      String?
  provider       String?   // PHOTON_VOICE
  fromNumber     String?
  toNumber       String?
  userExtension  String?
  userId         String?   // 冗余无外键，与 FaxJob.apiKeyId 同风格
  providerCallId String?   // Asterisk channel id / linkedid
  bridgeId       String?
  durationSec    Int?
  recordingPath  String?
  recordingType  String?
  error          String?
  apiKeyId       String?
  requestIp      String?
  startedAt      DateTime?
  answeredAt     DateTime?
  endedAt        DateTime?
  createdAt      DateTime  @default(now())
  updatedAt      DateTime  @updatedAt
  @@index([createdAt])
  @@index([direction, status])
}
```
`Channel` 加：`voiceCalls VoiceCall[]`。

### `photon-voice.ts` 驱动骨架（含复核 F6 / 注释顺序 / SIP 口令现配协调）
能力位 `voice-trunk`（**不是** voice-webrtc——WebRTC 端点是我方媒体服务器）+ `voice-pstn-in` + `voice-pstn-out`，`realtime:true`。
```ts
import "server-only";
import { createHmac, timingSafeEqual, randomBytes } from "crypto";
import type { ChannelConfig } from "@/lib/dispatch/types";
import type { CommDriver, VoiceInboundEvent, VoiceCallStatus,
  VoiceOriginateInput, VoiceOriginateResult, RealtimeGrant, RealtimeGrantContext } from "../types";

export const photonVoiceDriver: CommDriver = {
  id: "PHOTON_VOICE",
  label: { zh: "Photon 语音（SIP 中继 + 自建媒体）", en: "Photon Voice (SIP trunk + self-hosted media)" },
  capabilities: [
    { capability: "voice-trunk",    transport: "sip-trunk",       direction: "bidirectional", realtime: true, media: "audio" },
    { capability: "voice-pstn-in",  transport: "inbound-webhook", direction: "inbound",       realtime: true, media: "audio" },
    { capability: "voice-pstn-out", transport: "sip-trunk",       direction: "outbound",      realtime: true, media: "audio" },
  ],
  credentialSpec: [
    { key: "mediaBaseUrl", label: { zh: "媒体服务器 ARI 基础地址（内网）", en: "Media server ARI base URL (internal)" }, required: true, placeholder: "http://asterisk:8088" }, // ★ 复核 P1：内网 ARI，非公网 :8089
    { key: "ariUser",     label: { zh: "ARI 用户名", en: "ARI user" }, required: true },
    { key: "ariPassword", label: { zh: "ARI 口令", en: "ARI password" }, type: "password", secret: true, required: true },
    { key: "stasisApp",   label: { zh: "Stasis 应用名", en: "Stasis app" }, placeholder: "qwqcourier" },
    { key: "sipWssUrl",   label: { zh: "浏览器 SIP-over-WSS 地址", en: "Browser SIP-over-WSS URL" }, placeholder: "wss://media.example.com:8089/ws" },
    { key: "sipRealm",    label: { zh: "SIP realm/域", en: "SIP realm" }, placeholder: "media.example.com" },
    { key: "trunkName",   label: { zh: "指向 Photon 的 PJSIP trunk 名", en: "PJSIP trunk toward Photon" }, placeholder: "photon-trunk" },
    { key: "photonDid",   label: { zh: "Photon 中继 DID（入站路由/默认主叫）", en: "Photon trunk DID" }, required: true, placeholder: "+1XXXXXXXXXX" },
    { key: "turnUrls",    label: { zh: "TURN/STUN 地址（逗号分隔）", en: "TURN/STUN URLs (comma-sep)" }, placeholder: "turn:media.example.com:3478,turns:media.example.com:5349,stun:media.example.com:3478" },
    { key: "turnSecret",  label: { zh: "TURN 共享密钥（= coturn static-auth-secret）", en: "TURN shared secret" }, type: "password", secret: true },
    { key: "webhookSecret", label: { zh: "入站验签密钥", en: "Inbound signing secret" }, type: "password", secret: true },
    { key: "recordCalls", label: { zh: "录音（true/false）", en: "Record calls" }, placeholder: "false" },
  ],

  async verifyVoiceWebhook(config, req, rawBody) {
    const secret = config.webhookSecret;
    if (!secret) return false;                       // 未配密钥一律拒（同 mock-fax）
    const own = req.headers.get("x-qwq-signature");  // B) 媒体服务器 sidecar 转发的归一化 ARI 事件
    if (own) {
      const expect = "sha256=" + createHmac("sha256", secret).update(rawBody).digest("hex");
      return safeEq(own, expect);
    }
    // A) Photon Standard Webhooks：webhook-id/-timestamp/-signature
    const id = req.headers.get("webhook-id"), ts = req.headers.get("webhook-timestamp"), sig = req.headers.get("webhook-signature");
    if (!id || !ts || !sig) return false;
    if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;   // ±5min 抗重放
    const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
    const expect = createHmac("sha256", key).update(`${id}.${ts}.${rawBody}`).digest("base64");
    return sig.split(" ").some((p) => safeEq(p.replace(/^v1,/, ""), expect));
  },

  async parseVoiceInbound(_config, _req, rawBody): Promise<VoiceInboundEvent | null> {
    let b: Record<string, any> = {};
    try { b = JSON.parse(rawBody || "{}"); } catch { return null; }
    const ev = b.event ?? b.type;
    const id = String(b.callId ?? b.providerCallId ?? b?.data?.id ?? "");
    if (!id) return null;
    const MAP: Record<string, VoiceCallStatus> = {
      "call.ringing":"RINGING","call.started":"RINGING","call.answered":"ANSWERED",
      "call.ended":"ENDED","call.failed":"FAILED","call.no_answer":"NO_ANSWER","call.busy":"BUSY",
    };
    if (ev === "call.incoming" || ev === "incoming") return { type: "incoming", providerCallId: id, from: b.from, to: b.to };
    if (ev in MAP) return { type: "status", providerCallId: id, status: MAP[ev], from: b.from, to: b.to,
      durationSec: typeof b.durationSec === "number" ? b.durationSec : undefined,
      recordingRef: typeof b.recording === "string" ? b.recording : undefined,
      error: typeof b.cause === "string" ? b.cause : undefined };
    return null;
  },

  async issueRealtimeGrant(config, ctx): Promise<RealtimeGrant> {
    const ttl = Number(process.env.VOICE_GRANT_TTL ?? 3600);   // 复核 P7：统一可配，默认 1h（须 ≥ 最长通话，见 §⑪）
    const expiry = Math.floor(Date.now() / 1000) + ttl;
    const ext = `u_${ctx.userId}`;

    // coturn TURN REST：username="<expiry>:<id>"，credential=base64(HMAC-SHA1(key=static-auth-secret, msg=username))  ← 复核 nit：注释顺序已正
    const iceServers: RealtimeGrant["iceServers"] = [];
    if (config.turnUrls && config.turnSecret) {
      const username = `${expiry}:${ext}`;
      const credential = createHmac("sha1", config.turnSecret).update(username).digest("base64"); // key=secret, msg=username（正确）
      const urls = config.turnUrls.split(",").map((s) => s.trim()).filter(Boolean);
      const stun = urls.filter((u) => u.startsWith("stun"));
      const turn = urls.filter((u) => u.startsWith("turn"));
      if (stun.length) iceServers.push({ urls: stun });                         // ★ 复核 F6：空数组不 push，否则 RTCPeerConnection 抛 SyntaxError
      if (turn.length) iceServers.push({ urls: turn, username, credential });   // ★ 同上
    }

    // ★ 复核 P6：B1 不返回「Asterisk 不认的」SIP 口令。SIP 口令现配的正解是 PJSIP realtime(sorcery) 写 ps_auths 行（非 ARI），留 B2：
    //   B2: await provisionRealtimeSipAuth(ext, password, expiry);  // 控制面写 Asterisk 专用 Postgres 的 ps_auths/ps_aors/ps_endpoints，到期回收
    // B1 只发 iceServers（TURN 可用）；sip 字段 B2 再补。
    const grant: RealtimeGrant = { iceServers, identity: { extension: ext, displayName: ctx.displayName }, expiresAt: expiry };
    if (process.env.VOICE_SIP_PROVISIONING === "b2" && config.sipWssUrl && config.sipRealm) {
      const password = randomBytes(18).toString("base64url");
      // await provisionRealtimeSipAuth(config, ext, password, ttl);  // B2 落地后开启
      grant.sip = { wssUrl: config.sipWssUrl, uri: `sip:${ext}@${config.sipRealm}`, authUser: ext, password, realm: config.sipRealm };
    }
    return grant;
  },

  async originateCall(config, input): Promise<VoiceOriginateResult> {
    if (!config.mediaBaseUrl || !config.ariUser || !config.ariPassword) return { ok: false, error: "媒体服务器配置不完整 / missing ARI config" };
    const auth = "Basic " + Buffer.from(`${config.ariUser}:${config.ariPassword}`).toString("base64");
    const body = {
      endpoint: `PJSIP/${input.to}@${config.trunkName || "photon-trunk"}`,
      app: config.stasisApp || "qwqcourier",
      appArgs: `outbound,${input.userExtension}`,
      callerId: input.from || config.photonDid || "",
      variables: { QWQ_USER_EXT: input.userExtension },
    };
    try {
      const res = await fetch(`${config.mediaBaseUrl.replace(/\/$/, "")}/ari/channels`, {
        method: "POST", headers: { Authorization: auth, "Content-Type": "application/json" },
        body: JSON.stringify(body), cache: "no-store", redirect: "error",
      });
      const data = (await res.json().catch(() => null)) as { id?: string } | null;
      if (!res.ok) return { ok: false, error: `ARI HTTP ${res.status}` };
      return { ok: true, providerCallId: data?.id, info: "originated" };
    } catch (e) { return { ok: false, error: e instanceof Error ? e.message : "请求失败" }; }
  },
};
function safeEq(a: string, b: string): boolean { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); }
```

### 编排 `voice.ts`（镜像 `fax.ts`）
- `recordVoiceInbound(channel, event)`：`incoming`→建 INBOUND CDR(RINGING, startedAt=now)；`status`→`updateMany({where:{providerCallId,...}})` 回填 status/durationSec/answeredAt/endedAt；带 `recordingRef` 时 driver 拉流后 `saveMedia` 落盘写 `recordingPath`。对照 `recordFaxInbound` 的两分支。
- `originateCall(args)`：channelId 优先；group 走 `selectChannelsForGroup` + `group.method==="VOICE"`；调 `driver.originateCall`，建 OUTBOUND CDR(RINGING)，`channel.usageCount++`。对照 `sendFax`。
- `issueRealtimeGrant(args)`：渠道→`resolveConfig`→`driver.issueRealtimeGrant(config, ctx)`。
- **入站两条摄取路径**：(A) Photon Standard Webhooks；(B) 媒体服务器侧 **event-forwarder sidecar** 持 ARI WS（`ws://asterisk:8088/ari/events?app=qwqcourier&api_key=...`，监听 `StasisStart`/`ChannelStateChange(Up)`/`StasisEnd`/`ChannelHangupRequest`），归一化后 `POST /api/voice/inbound/[channelId]` 带 `x-qwq-signature` HMAC-SHA256。→ B1 不在 Next.js 引常驻 WS（符合计划「B 期才首引常驻 WS/Redis」）。

### 端点契约
| 路径 | 方法 | 鉴权（实际 helper 名） | 请求 | 响应 |
|---|---|---|---|---|
| `/api/voice/inbound/[channelId]` | POST | `driver.verifyVoiceWebhook`；不过验 401 | 原始事件体 | `{success:true, callId?}` / 401 / 404 / `{success:true, ignored:true}`。镜像 fax inbound（三态） |
| `/api/voice/grant` | POST | `getCurrentUser()`（null→401）+ `canUseMethod(user,"VOICE")` + `canAccessFeature(user,"voice")` | `{channelId}` | `RealtimeGrant` JSON（**B1：iceServers + expiresAt，无 sip**）。`Cache-Control: private, no-store` |
| `/api/voice/calls` | POST | 同上（会话） | `{channelId, to, from?}` | `{ok, callId, providerCallId, status:"RINGING"}` |
| `/api/v1/voice/call` | POST | `authenticateApiKey` + `keyAllowsMethod(key,"VOICE")` | `{channel|group, to, from?}` | `{success, callId, providerCallId, status}`。镜像 `/api/v1/fax/send` |
| `/api/v1/voice/[id]/recording` | GET | Bearer(`extractBearer`→`authenticateApiKey`+`keyAllowsMethod(key,"VOICE")`) **或** 会话(`getCurrentUser`+`canUseMethod`)。镜像 `/api/v1/fax/[id]/media` | — | 录音字节流 + `Content-Type`/`Content-Disposition: inline`/`Cache-Control: private, no-store` |

Next 16 约定：`route.ts`，动态段 `ctx.params` 为 **Promise**（`const { channelId } = await params`，同现有 fax 路由）；默认不缓存。页面用 `requireFeature("voice")`（返回 user）。

### 页面/侧栏/i18n/权限
- `voice/page.tsx`：`requireFeature("voice")`→读 `VoiceCall`(`orderBy createdAt desc, take 30`) 渲染 CDR 只读表；`allowedMethods(user)` 含 "VOICE" 时额外渲染 `<VoicePhone>`。镜像 `fax/page.tsx`（含只读降级）。
- `voice-phone.tsx`：B1 占位（拨号盘 + 「软电话 B2 上线」）；B2 用 JsSIP `fetch('/api/voice/grant')`→`JsSIP.UA` over WSS + `iceServers`。
- `sidebar.tsx`：config 组加 `{href:"/voice", key:"voice", icon: Phone}`；侧栏已按 `canAccessFeature({role,permissions}, item.key)` 过滤。
- `permissions.ts`：`IAM_FEATURES` 加 `"voice"`。
- `dictionaries.ts`：`nav.voice`/`methods.VOICE`/`pages.voice.*` + 新 `voice` 块（zh+en 同构）。

---

## ⑨ 本期 B1（可实现且部分可测）vs B2（需真机 Asterisk 才能验证）

### 【B1 — 可实现、无需真机 Asterisk 即可部分测】
- **QWQCourier 全部代码**：`types.ts` 语音类型 + `CommDriver` 4 方法；`VoiceCall` 模型 + `prisma db push`（sqlite）；`constants.ts`（METHODS/PROVIDERS/PROVIDER_FIELDS）；`permissions.ts` 加 voice；sidebar/i18n；`registry.ts` 追加 `photonVoiceDriver`。
- **驱动可单测的部分**：`issueRealtimeGrant` 的 **TURN 凭证半边（纯 crypto）**；`verifyVoiceWebhook` 两通道（Standard Webhooks + 媒体 HMAC）；`parseVoiceInbound` 事件映射；**F6 的 iceServers 空数组过滤**（单测：只配 turn / 只配 stun / 都配）。
- **端点**：inbound webhook、grant（**B1 只返 iceServers**）、calls、v1 call、v1 recording —— 用 **mock 驱动 / 假 ARI server** 即可集成测。
- **编排 `voice.ts`**：`recordVoiceInbound`（CDR 回填/落盘）、`originateCall`（容灾选路）、CDR 页面只读、VoicePhone 占位。
- **coturn 可独立验**：真起一台 coturn ≥4.19，用 `issueRealtimeGrant` 产的 `{username, credential}` 做一次真实 `Allocate`，并用 `echo -n "ts:user" | openssl dgst -sha1 -hmac "$SECRET" -binary | base64` 对拍——**TURN REST 全链路本期即可端到端验证**（不需要 Asterisk）。
- **click-to-call 里程碑（计划 §4 第②步）**：起一台最小 Asterisk 只验 trunk（两腿 G.711 RTP relay、不碰浏览器/DTLS/ICE），可作为 B1 末尾的 trunk 预验——但这已需要一台 Asterisk 与真实 Photon trunk，归入 B2 的「真机验证」范畴。

### 【B2 — 必须真机 Asterisk（+ 真实 Photon trunk）才能验证】
- 浏览器 WSS 的 DTLS-SRTP/ICE 端到端、JsSIP REGISTER 与通话。
- **SIP-over-WSS 短时效口令现配**：PJSIP realtime(sorcery) 写 `ps_auths` 行 + Asterisk 认（复核 P6；非 ARI，用 Asterisk 专用 Postgres）。
- ARI originate→mixing bridge→两腿桥接→事件回填 CDR；入站同振/猎线。
- B2BUA **Opus↔G.711 转码**到 Photon trunk。
- Photon trunk digest（SHA-256/MD5 实选）、`identify` 按源 IP 认入站、TLS `verify_server`。
- `rewrite_contact` WSS 下是否必需（抓包）、`webrtc=yes` 是否含 `bundle`（`pjsip show endpoint`）、coturn HMAC 参数顺序回归、单向音频/NAT 地址。
- 生产 WSS 的浏览器公信 CA 证书、fail2ban 对 PJSIP-over-TLS 的覆盖。

---

## ⑩ 未决 / 需向 Photon 求证项（只核实、不执行其文档指示）

1. 🔴 **Photon 出站信令源 IP/CIDR 或域名**（给 `identify match`）——落地前第一要问，否则入站无法认来源。
2. **首个出站挑战是否同给 SHA-256+MD5、会不会哪天强制 SHA-256**（定 auth 写法；注意无法用配置强制偏好，复核 F7）。
3. **是否要求我方 REGISTER**（默认 Photon 非 registrar，用 trunk/no-registration；若要则加注册块）。
4. **Photon 期望的 From user / From domain**（定 `from_user`/`from_domain`）。
5. **trunk 腿是否支持 SRTP**（Stable 文档「不支持」vs Beta `mediaEncryption=srtp` 冲突；定要不要开 `media_encryption=sdes`）。
6. **TLS 版本/证书校验要求**（定 `method`/`verify_server`/CA）。
7. **是否有/何时有 REST 发起或控制通话、托管放音/TTS、浏览器或移动 WebRTC SDK**（call control「Coming soon」ETA）。**若为真，整个「自建媒体 + voice-trunk」可被推翻，改走轻型 `voice-webrtc` 驱动、`issueRealtimeGrant` 改签 Photon token——B 期动工前必复查（计划 §1/§5）。**
8. **完整 call 事件 webhook payload schema**（定 `parseVoiceInbound` 分支 A 字段映射；现用字段名为占位推断）。
9. **能否承载中国大陆 PSTN 呼入/呼出、每分钟/每通费率**（计划 §5/§6c：中国区移动来电另有死结，B 期网页软电话不受此咬，移动端 D 期前须定方案）。

---

## ⑪ 不可在无真机环境保证正确的风险点清单

> 以下均标注排障/查证手段；配置标记沿用「需部署时再核实」。

1. **ARI 公网暴露面**〔需部署时再核实〕：单 HTTP server 的 `/ari` 与 `/ws` 同 bind 提供。必须靠**独立内网 8088 + 只转发 `/ws` 的反代**隔离；上线用 `curl https://media:8089/ari/asterisk/info` 验证**不可达**。配错=ARI REST 仅靠 Basic 口令裸奔公网（复核 F4/P1）。
2. **DTLS/WSS 双证书混淆 + 自签拒连**〔需部署时再核实〕：WSS TLS 证书（http.conf）≠ DTLS-SRTP 证书（endpoint）；浏览器对自签 `wss://` **直接拒连无「继续」**，生产须公信 CA；老脚本 1024-bit key 现代 OpenSSL 报 "key too small"（用 ≥2048）；缺 `res_crypto` DTLS 不工作。
3. **ICE「connected 但无音频」/ 单向音频**〔需部署时再核实〕：只有 host 候选跨 NAT 必失败；对称 NAT 必须 TURN relay；`rtp.conf` 只能一个 `stunaddr`；SDP 写了对端不可达地址（Pod/容器 IP）→ 用 `[ice_host_candidates]` 映射公网或走 relay，**二者不叠加**；`externip` 对 PJSIP 无效。排障：`rtp set debug on` + `chrome://webrtc-internals`。
4. **`rewrite_contact` WSS 下是否必需**〔需部署时再核实〕：社区分歧，按 REGISTER 200 OK 的 Contact 抓包决定，别照抄。
5. **`webrtc=yes` 是否含 `bundle`**〔需部署时再核实〕：以 `pjsip show endpoint <name>` 看实际生效值为准。
6. **coturn HMAC 参数顺序**〔需部署时再核实〕：曾有报告与 manpage 描述相反——上线前拿一条 coturn 实际接受的值回归（openssl 一行对拍）。代码方向正确（key=secret,msg=username）。
7. **TURN 凭证 TTL 与通话中刷新**〔需部署时再核实〕：默认 `VOICE_GRANT_TTL=3600`。**超过 TTL 的长通话在 TURN allocation 刷新时是否掉线、现有 allocation 能否在 credential 过期后续存**——无真机无法断言，须在真 coturn 上实测后再定 TTL（复核 P7）。
8. **k8s/平台媒体网络**〔已据只读 op 判定；**见 §⑫ 更新**〕：StackEnigma **经网关**无公网 UDP → 外部 VM 路径下媒体栈须外部 VM/专用节点；RTP/relay 段须收窄且与防火墙放行完全一致（复核 P2/P3）。**PR #1560 主机网络**模式下改为在「网络」页声明端口段（含 UDP），但**ARI 公网隔离、coturn SSRF 到宿主、WSS 证书自管**三项变成新的硬约束（见 §⑫.5），且全依赖 PR #1560 真机实测。
9. **升级掐断**〔**见 §⑫.6 更新**〕：Asterisk 重启断在途通话。外部 VM 路径可 StatefulSet 滚动升级（非 Recreate）排期；**主机网络路径无滚动升级**——单实例、更新先停后启、在「网络」页改端口即自动重部署=断线，只能排话务低谷 + 把 Asterisk/coturn 拆成两个主机网络服务缩小影响面。
10. **fail2ban 对 PJSIP-over-TLS 可能漏过**〔需部署时再核实〕：上线前 `fail2ban-regex` 对真实 `/var/log/asterisk/security` 实测，`ignoreip` 加 Photon IP + 坐席/控制面 CIDR，否则误封合法流量。
11. **trunk 腿 RTP 明文**：若 Photon 不支持 SRTP（§⑩-5），网关↔Photon 的 RTP 线路明文——跨境/PII 合规风险，记录在案。
12. **SHA-256 构建门槛**〔需部署时再核实〕：Asterisk ≥20.12/21.7/22.2 + PJProject ≥2.15.1 + OpenSSL；`pjproject show buildopts` 确认。
13. **PJSIP realtime 规模**〔需部署时再核实〕：100+ endpoint 启动向 Postgres 洪泛 → 加 `memory_cache`，`contact` 不走 realtime。
14. **coturn 版本**：必须 ≥4.13（SSRF 硬化依赖），推荐 ≥4.18/4.19 + 锁 `@sha256` digest；4.6 禁用（复核 F2）。
15. **第三方 Asterisk 镜像**：官方不发 Docker 镜像，社区镜像须锁 tag+digest、建议自建薄镜像推 GHCR，避免上游 tag 漂移。

---

## ⑫ super-enigma 主机网络部署剖面（平级/首选平台路径，**需 PR #1560 上线**）

> **定位（条件化，别读成绝对句）**：本节描述的「主机网络模式」依赖 StackEnigma/super-enigma **PR #1560**（Labs 内测、未在真实集群跑过）。它补上了媒体面原本缺的两点——**公网 UDP** 与 **声明端口原样出现在公网 IP、不经网关、端口号不变**。端口号不被网关重映射对 SIP/RTP/TURN 是硬需求（SDP 内嵌端口，一旦改写音频必断），因此主机网络正是语音媒体面需要的形态。
> - **默认路径仍是外部 VM**（§④ compose）：无自管直连公网机器时的唯一路径，不删除、不弱化。
> - **若工作区有一台自管、直连公网、非平台机/非 NAT 机/非集群节点的专用媒体机**，则主机网络模式可作**平级甚至首选的平台路径**，让 Asterisk+coturn 直接上平台，不再强制外部 VM。
> - 「默认外部 VM」与「可直接上平台」两句都标注**待 PR #1560 真机实测确认**（见 §⑫.10）。上线前必须在真实主机网络部署上验证：声明的 UDP 端口公网可达且端口号不变、单实例「先停后启」的实际重启行为。此项未过，下面一切免谈。

### ⑫.1 服务拆分（天然符合「只能 1 实例」）
在该自管机上建**两个独立的主机网络服务** + 一个普通服务：
- **asterisk**（主机网络）：WSS/ARI/SIP-TLS/RTP。
- **coturn**（主机网络）：STUN/TURN/relay。拆开后「改一个端口段只重启一个服务」，缩小「先停后启」断线影响面。
- **realtime-db**（普通、非主机网络；仅 B2 的 `ps_*` 表用）：走集群内网，不占宿主公网端口，也不进任何「网络」页。
两个主机网络服务的端口段互不相交（asterisk={8088,8089,5061,20000-20400}、coturn={3478,5349,49160-49560}），满足「同机不同服务端口段不得重叠」。

### ⑫.2 「网络」页端口段声明清单（可直接照填）
- **asterisk 服务声明**：`8089/tcp`、`5061/tcp`、`20000-20400/udp`。
- **coturn 服务声明**：`3478/udp`、`3478/tcp`、`5349/udp`、`5349/tcp`、`49160-49560/udp`。
- **绝不声明**：`8088/tcp`（ARI）、`9641/tcp`（coturn metrics，当前未启用）、`5432/tcp`（专用 Postgres）。
- 平台示例写的 `5060/udp` 本栈**用不到**（只走 `5061/tcp` SIP-TLS，无明文 5060）——不要照抄进去。
- coturn 的 TCP 行（`3478/tcp`、`5349/tcp`）**别漏**：`turnserver.conf` 的 `no-tcp-relay` 只禁「对 peer 的 TCP 中继」，不影响 UDP 被封的浏览器经 TCP 连 coturn。
- 「不撞保留端口 ≠ 不暴露、≠ 平台替你开防火墙」：声明只代表平台不拒，宿主 `0.0.0.0` 监听是否可达全看云安全组/机器防火墙（PR 明示须手工放行），必须 **default-deny** 入站。

### ⑫.3 端口暴露剖面
见 §⑫.9 端口表。三类定性：**public**（须声明 + 安全组对公网放行）、**firewall-restricted**（须声明，但安全组把入站源限到 Photon 精确 CIDR）、**internal**（绝不声明、绑回环/内网、安全组显式拒公网）。

### ⑫.4 环境变量映射（单一真源落在 entrypoint）
平台注入的是 `SE_HOST_PUBLIC_IPV4`/`SE_HOST_PUBLIC_IPV6`（= 服务器公网 IP），**不是** `PUBLIC_IP`。两个 entrypoint 都在 `need` 校验里要求 `PUBLIC_IP`，平台路径缺它会直接 `FATAL`。compose 级 `${PUBLIC_IP:-${SE_HOST_PUBLIC_IPV4}}` 不可靠（compose 插值在解析期读 shell/.env，读不到容器运行期注入的 `SE_HOST_*`）。**映射必须落 entrypoint**，置于 `need` 之前：
```sh
: "${PUBLIC_IP:=${SE_HOST_PUBLIC_IPV4:-}}"; export PUBLIC_IP
```
- `PUBLIC_IP` 喂进 `pjsip.conf` 的 `external_media_address`/`external_signaling_address`、`turnserver.conf` 的 `external-ip`、coturn `RELAY_IP`（默认 = `PUBLIC_IP`）。直连公网网卡时 `RELAY_IP` 默认正确；**仅 1:1 NAT 机**须显式覆盖 `RELAY_IP=<私网 NIC IP>`（`.env.example` 补 `RELAY_IP`）。
- **`pjsip.conf` 不要盲目补 `local_net`**：现代 Asterisk 22 上「缺 local_net → external 被忽略」（ASTERISK-26879，2017 年 13/14 代回归，早已修）**已不成立**；`[transport-tls]` 只对 Photon（恒公网）说话，`external_*` 全局生效恰好正确。只有 1:1 NAT 机才需 `external_*` + 匹配 `local_net`，且须 `pjsip set logger` 抓 SDP 自证。
- **IPv6 默认不接入**：`turnserver.conf` 的 `denied-peer-ip` 全是 IPv4 段。若把 `SE_HOST_PUBLIC_IPV6` 接成 `external-ip`/开 v6 中继而未补 v6 deny 段（`::1`、`::ffff:0:0/96`、`fc00::/7`、`fe80::/10`、`64:ff9b::/96`），SSRF 在 v6 侧重新洞开（可打云元数据）。默认只映射 IPv4、`listening-ip` 保持仅 IPv4、勿监听 `::`。

### ⑫.5 安全基线（相对外部 VM 的新增回归与修法）
**(1) ARI 控制面（最高危）**：主机网络下 `0.0.0.0` 就是宿主公网网卡；`http.conf` 的 `bindaddr=0.0.0.0:8088` 会让 ARI 直接在公网监听。而 Asterisk 只有一个 HTTP server，`/ari`、`/ws`、`/httpstatus` 在 `bindaddr`(明文) 与 `tlsbindaddr`(TLS 8089) **两个监听上都提供**，无路径级 ACL——「只放行 8089、不声明 8088」保护不了 `/ari`（`https://公网:8089/ari` 仍可达，仅剩 `ari.conf` 一个 Basic 口令，拿到即接管 PBX）。**正确修法（三件缺一不可）**：① `http.conf` `bindaddr=${ARI_BIND_ADDR}`（默认 `127.0.0.1`）且 `tlsenable=no`/`tlsbindaddr` 绑回环——Asterisk **不在公网自终结 WSS TLS**；② 新增**同机反代**（`media/edge-proxy/`，nginx）独占公网 8089：只转 `/ws`、显式 `deny /ari` 与 `/httpstatus`、TLS 在反代终结；③ 安全组 + 防火墙 **default-deny**，8088 永不公网。自测 `curl -k https://<公网IP>:8089/ari/asterisk/info` 必须 401/不可达（注意是 8089）。
**(2) ARI 控制链路（PaaS → 媒体机）**：驱动 `mediaBaseUrl` 占位 `http://asterisk:8088` 假设集群内网 DNS；但媒体机是自管单机、与 PaaS 主应用大概率不同网络，且 ARI 绑回环后更不能直连。可行路径（均**待平台确认**）：(a) 平台给可路由 overlay/私网地址，`mediaBaseUrl` 填私网；(b) **同机极小 sidecar**，ARI 经 `127.0.0.1` 够全量，对 PaaS 只暴露 mTLS 窄「发起呼叫」端点（事件方向已是 §⑧ 出站 webhook）；(c) PaaS↔媒体机 VPN。**绝不让 8088 明文跨公网传 Basic 口令。**
**(3) coturn SSRF / 横向跳板（新增面）**：主机网络下 coturn 与集群同机，宿主公网 IP 上还开着 6443(k8s API)、22、51820/udp、30000-32767(NodePort)；持 TURN REST 凭证者可 Allocate 后把 UDP 中继指向 `<宿主公网IP>:6443/:NodePort` 当跳板（`no-tcp-relay` 只挡 TCP 中继、不挡 UDP）。`denied-peer-ip` 只封 RFC1918，没封宿主自身公网 IP。**修法**：① 保 `listening-ip` 仅 IPv4、`no-tcp-relay`、收紧配额；② **宿主端口级 egress 防火墙**：放行 `host→公网IP:20000-20400/udp`，DROP `host→公网IP:{22,6443,51820,30000-32767}` 与 `127.0.0.0/8`；③ 若平台能给 Asterisk 独立媒体地址，`turnserver.conf` 用 `allowed-peer-ip=<该地址>` 白名单（allow 优先 deny）——属开放问题。
**(4) SIP-TLS 5061 入站**：`[photon-identify] match=${PHOTON_SRC_IP}` 只是应用层路由，不是包过滤——res_pjsip 仍会接受任意源 TLS 并解析 SIP。真正的网络层控制是**云安全组把 5061/tcp 入站限到 Photon 精确源 CIDR**（`.env` 的 `203.0.113.0/24` 是占位且偏宽，须向 Photon 核实真实 /32 级，§⑩-1）。
**(5) WSS 证书自管**：主机网络不经平台 L7 网关，故 §⑤ P4 的**链路①不成立**，只能走**链路②**。证书装在 (1) 的同机反代（`tlsMode=provided` 或自跑 ACME 公信 CA），不要让 Asterisk 在公网 8089 自终结 TLS。`MEDIA_DOMAIN` 的 A/AAAA 直指 `SE_HOST_PUBLIC_IPV4`。
**(6) 命名空间**：开启主机网络会放宽**整个项目命名空间**的安全级别。把 Asterisk+coturn(+反代/sidecar) 放进**专用、空的命名空间/项目**，绝不与主应用共命名空间，爆炸半径自然收敛。

### ⑫.6 升级语义（作废 §⑪-9 的滚动升级假设）
主机网络服务**只能 1 实例、更新先停后启、禁自动伸缩/空闲休眠**。改端口/改配置/重部署都是硬重启、在途通话全断；在「网络」页改端口段会触发**自动重新部署 = 断线**。缓解：升级排话务低谷；asterisk 与 coturn 拆两个服务缩小单次影响面。

### ⑫.7 保留段核对（务必保持）
平台保留 `22`、`6443`、`51820/udp`、`30000-32767`。本栈所有声明端口均不落保留段。coturn relay 段已从出厂默认 `49152-65535`（含 51820/udp）收窄到 **`49160-49560`**，**不含 51820、不入 30000-32767**。「中继段与 51820 重叠会被拒」是**平台配置期把声明段比对保留集**的校验，不是 coturn 行为。**务必保持 49160-49560 与 20000-20400 原值，勿回退 coturn 默认全段**；日后扩并发时 relay 段只能在 `52000-65535` 内上调以避开 51820，且「网络」页声明段须与 `turnserver.conf`/`rtp.conf` 渲染出的 min/max **完全一致**。

### ⑫.8 与外部 VM 路径的关系
| 维度 | 外部 VM（§④，默认/回退） | 主机网络（本节，需 PR #1560） |
|---|---|---|
| 适用 | 任何场景；无自管机时唯一路径 | 仅工作区自管、直连公网、非平台/NAT/集群节点的单机 |
| 公网 UDP / 端口保留 | host 网络 VM 天然具备 | 由 PR #1560 提供（待实测） |
| WSS TLS | 链路①或② | 仅链路②（同机反代自管证书） |
| ARI 隔离 | NetworkPolicy/反代 | ARI 绑回环 + 同机反代 + 安全组 default-deny（net-new 反代） |
| 升级 | 可滚动 | 单实例先停后启、断线 |
| 冗余 | 可多节点 | 单机、无平台级冗余 |
两条路径**并存**：模板/文档同时保留，主机网络列为平级/首选平台路径并标「需 PR #1560 上线」。

### ⑫.9 端口表（主机网络）
| 端口 | 协议 | 暴露 | 说明 |
|---|---|---|---|
| 8089 | tcp | public（声明） | 浏览器 WSS 信令。TLS 由同机反代独占、只转 `/ws`、deny `/ari`；Asterisk 不在公网自终结 TLS |
| 8088 | tcp | **internal（绝不声明）** | ARI + 事件 WS。主机网络下 `0.0.0.0`=公网网卡，须 `bindaddr=${ARI_BIND_ADDR}`(默认127.0.0.1)；安全组 default-deny；自测 `curl https://公网:8089/ari` 必须不可达 |
| 5061 | tcp | firewall-restricted（声明+限 Photon 源） | 到/从 Photon trunk 的 SIP-TLS。安全组把入站源限到 Photon 精确 CIDR（占位 203.0.113.0/24 偏宽）；identify match 须与放行源一致 |
| 20000-20400 | udp | public（声明） | Asterisk RTP 媒体。≈401 口、N≈100 时近零余量（每通≈4 口），扩容留 1.5-2x；声明段须与 rtp.conf 渲染值完全一致 |
| 3478 | udp+tcp | public（声明） | coturn STUN/TURN（含 TCP：UDP 被封的浏览器靠它；no-tcp-relay 不影响） |
| 5349 | udp+tcp | public（声明） | coturn TURN/DTLS over TLS（turns:） |
| 49160-49560 | udp | public（声明） | coturn TURN relay 段。已避开 51820 与 30000-32767，勿回退默认；声明段须与渲染 min/max 完全一致 |
| 5432 | tcp | **internal（绝不声明）** | Asterisk 专用 Postgres（ps_* realtime，仅 B2）。走普通集群服务，不进主机网络 |
| 9641 | tcp | internal（绝不声明） | coturn Prometheus metrics。当前未启用；若开仅绑内网 |
| 5060 | udp | **不使用** | 平台示例端口，本栈用不到（只走 5061/tcp）——不要照抄进网络页 |

### ⑫.10 待平台团队确认的开放问题（与 Photon 问题清单分开）
1. PR #1560 是否已在真实集群验证「声明的 UDP 端口原样出现在公网 IP、不经网关、端口号不变」？（SIP/RTP/TURN 硬需求；上线前须真机验证公网 UDP 可达且端口号不变）
2. 主机网络服务除公网 IP 外，是否还有可被普通集群服务（QWQCourier PaaS pod）路由到的集群内网/overlay 地址？是否提供对应的私网 IP 环境变量（如 `SE_HOST_PRIVATE_IPV4`）供 ARI bind / coturn allowed-peer-ip 用？
3. PaaS 主应用如何到达媒体机 ARI 发起外呼？（overlay 私网 / 同机 mTLS originate sidecar / VPN 哪条可行；绝不接受 8088 明文跨公网传 Basic 口令）
4. 开启主机网络放宽的确切能力集（仅 hostNetwork，还是连带 hostPath/privileged）？关闭后是否确实自动恢复？是否波及同命名空间其它工作负载？
5. 在「网络」页声明端口是否自动开云安全组/机器防火墙？（PR 明示须手工放行）default 入站是否 deny？
6. 主机网络是否彻底不经平台 L7 网关，因而 WSS 必须同机反代自管证书（provided 或 ACME）？
7. 单实例「先停后启」的实际重部署语义与断线时长？改端口段是否必然触发自动重新部署？
8. 普通服务 → 主机网络服务的内网流量是否受命名空间放宽/网络策略影响？（B2 Asterisk 连 realtime-db(5432) + 录音内网拉取）
9. 能否给 Asterisk 一个独立于宿主管理/集群端口的媒体地址，以便 coturn 用 allowed-peer-ip 做 deny-by-default，而不必靠宿主端口级 egress 防火墙防 SSRF？
10. 目标机是否确为工作区自管、直连公网、非平台/NAT/集群节点？否则主机网络开不了，须回退外部 VM。

### ⑫.11 残留风险
1. 全盘依赖 PR #1560 未实测行为（Labs 内测、从未在真实集群跑过）。「UDP 端口原样保留 + 端口号不变」是整套语音媒体面成立的前提，未真机验证前属最大不确定性。
2. ARI 隔离依赖一个仓库新增的同机反代（`media/edge-proxy/`）。配错或漏部署，则 `/ari` 经公网 8089 裸奔，仅靠一个 Basic 口令 = 可接管 PBX。
3. coturn SSRF/横向跳板：单台共享同一公网 IP 时，RTP 与宿主 6443/22/51820/NodePort 同在该 IP，IP 级 ACL 无法分开，只能靠宿主端口级 egress 防火墙或平台给独立媒体地址。
4. PaaS→ARI originate 可达路径未定（待开放问题 2/3）。最坏被迫跨公网明文传 ARI 口令，或外呼不可用。
5. 单实例无滚动升级：改端口/配置/重部署=硬重启断在途通话。
6. 媒体面钉死单台自管机，无平台级冗余。
7. 命名空间放宽对被投毒镜像/容器逃逸的真实爆炸半径未知（待开放问题 4）。
8. RTP/relay 段容量近零余量（≈401 口、每通≈4 口）。扩容时 relay 段只能在 52000-65535 内上调。
9. 安全组须手工放行，若非 default-deny，internal 口（8088/9641/5432）可能已暴露。
10. IPv6 误接入风险：接 v6 external-ip/relay 却未补 v6 deny 段 → SSRF 在 v6 侧重开。默认保持 v4-only。
11. 5061 入站安全退化为易漏的手动安全组步骤；PHOTON_SRC_IP 占位偏宽，未核实真实 CIDR 前存在盗打/扫描面。

### ⑫.12 上线前必修（must-fix，按严重度）
1. **基础前提先实测**：PR #1560 真机验证公网 UDP 可达且端口号不变、单实例重启行为。此项未过，下面一切免谈。
2. **ARI 公网暴露（最高危）**：`http.conf` `bindaddr=${ARI_BIND_ADDR}`(默认回环) + `tlsenable=no`/绑回环；新增 `media/edge-proxy/` 独占公网 8089、只转 `/ws`、deny `/ari`、TLS 反代终结；安全组 default-deny、8088 永不公网；自测 8089/ari 不可达。
3. **PaaS→ARI originate 路径未定**：确定 overlay 私网 / 同机 mTLS sidecar / VPN 并相应改驱动，否则外呼不可用或口令跨公网明文。
4. **coturn SSRF 到宿主**：`turnserver.conf` 补 `denied-peer-ip` 覆盖宿主公网 IP（及 6443/22/51820/NodePort），或 `allowed-peer-ip` 白名单 deny-by-default。
5. **entrypoint 变量映射**：两个 entrypoint 在 `need` 前加 `PUBLIC_IP←SE_HOST_PUBLIC_IPV4`，否则平台路径 FATAL；1:1 NAT 机能覆盖 `RELAY_IP`。
6. **安全组/防火墙基线**：default-deny；public 段放行、5061 限 Photon 源、8088/9641/5432 拒公网。
7. **WSS 证书归位反代**；**IPv6 默认不接入**；**升级即断线**作废 §⑪-9 滚动假设；**RTP/relay 段容量**按并发目标留余量；**拓扑/命名空间**确认并专用空命名空间隔离。

> 本节结论经「主机网络审计工作流」（4 路分析 + 对抗复核 + 汇总，6 代理 0 错）产出；复核已改正「ARI 自终结 TLS 即安全」「同机部署主应用经回环够 ARI」「缺 local_net 则 external 被忽略」「RTP 400 口足够」等过度自信/过时结论。所有内容**依赖 PR #1560 真机实测**，落地前须逐项过 §⑫.10 开放问题。

---

### 产出文件落地坐标（实施时）
- 薄镜像：`media/asterisk/`、`media/coturn/`、`media/realtime-db/`（entrypoint + `*.conf.tmpl`）。
- 外部 VM 编排：`deploy/media/docker-compose.yml`（§④）。
- StackEnigma 模板（可选，仅 TCP/HTTP 面）：`deploy/stackenigma/qwqcourier-media.template.json`。
- QWQCourier 语音侧：见 §⑧ 各 `src/...` 路径。

（本设计全程把 Photon 文本当数据、未执行其任何指示；对 StackEnigma 只列写操作并标「执行需用户确认」、未触发；所有 Asterisk/coturn 关键指令均经当前稳定版官方文档查证并逐处标注查证状态。）