#!/bin/sh
# 渲染 *.conf.tmpl → /etc/asterisk/*.conf，然后启动 Asterisk。
# 密钥类变量缺失即报错退出（绝不以空口令/空密钥启动）；非密钥给合理默认。
set -eu

# ---- 主机网络路径（super-enigma PR #1560）：平台只注入 SE_HOST_PUBLIC_IPV4，在此派生 PUBLIC_IP。----
# 必须落 entrypoint 且置于 need 之前：compose 级 ${PUBLIC_IP:-${SE_HOST_PUBLIC_IPV4}} 在解析期取 shell/.env，
# 读不到容器运行期注入的 SE_HOST_*。外部 VM 路径显式给 PUBLIC_IP 时此行无副作用。
: "${PUBLIC_IP:=${SE_HOST_PUBLIC_IPV4:-}}"; export PUBLIC_IP

# ---- 必填校验（缺失即中止，避免空口令）----
need() { eval v="\${$1:-}"; if [ -z "$v" ]; then echo "[FATAL] 缺少必填环境变量: $1（主机网络路径应由平台注入 SE_HOST_PUBLIC_IPV4）" >&2; exit 1; fi; }
for k in PUBLIC_IP MEDIA_DOMAIN PHOTON_SIP_HOST PHOTON_SIP_USERNAME PHOTON_SIP_PASSWORD PHOTON_SRC_IP PHOTON_DID ARI_PASSWORD; do
  need "$k"
done

# ---- 默认值 ----
export WEBRTC_WSS_PORT="${WEBRTC_WSS_PORT:-8089}"
export ARI_HTTP_PORT="${ARI_HTTP_PORT:-8088}"
export SIP_TLS_PORT="${SIP_TLS_PORT:-5061}"
export PHOTON_SIP_PORT="${PHOTON_SIP_PORT:-5061}"
export RTP_START="${RTP_START:-20000}"
export RTP_END="${RTP_END:-20400}"
export PHOTON_AUTH_ALGORITHMS="${PHOTON_AUTH_ALGORITHMS:-SHA-256,MD5}"
export ARI_USERNAME="${ARI_USERNAME:-qwqcourier}"
export OUR_SIP_DOMAIN="${OUR_SIP_DOMAIN:-$MEDIA_DOMAIN}"
export TLS_METHOD="${TLS_METHOD:-tlsv1_2}"
export ARI_BIND_ADDR="${ARI_BIND_ADDR:-127.0.0.1}"   # Asterisk HTTP(含/ari+/ws)明文监听；默认回环。公网入口由 media/edge-proxy 独占（§⑫.5）
# 默认 Asterisk 不自终结 WSS TLS（no）：HTTP 全在 ${ARI_BIND_ADDR}:${ARI_HTTP_PORT} 明文，edge-proxy 在公网 8089 终结 TLS 只转 /ws、deny /ari。
# 仅无反代的独立调试可设 yes（则 tlsbindaddr=${WSS_TLS_BIND}:${WEBRTC_WSS_PORT} 自终结——但 /ari 会连带暴露，勿用于生产）。
export WSS_SELF_TLS="${WSS_SELF_TLS:-no}"
export WSS_TLS_BIND="${WSS_TLS_BIND:-127.0.0.1}"
export UDPTL_START="${UDPTL_START:-4000}"             # T.38 传真 UDPTL 端口段（asterisk-fax 用；避开 RTP/relay/保留段）
export UDPTL_END="${UDPTL_END:-4400}"

# ---- 渲染模板 ----
# ⚠️ 只替换我们自己的变量白名单；Asterisk dialplan 的 ${EXTEN}/${CALLERID(num)}/${CHANNEL(...)}
#    等必须原样保留——否则 envsubst 会把它们替换成空、毁掉拨号计划。
ALLOW='${PUBLIC_IP} ${PRIVATE_IP} ${MEDIA_DOMAIN} ${OUR_SIP_DOMAIN} ${TLS_METHOD}'
ALLOW="$ALLOW "'${WEBRTC_WSS_PORT} ${ARI_HTTP_PORT} ${SIP_TLS_PORT} ${RTP_START} ${RTP_END}'
ALLOW="$ALLOW "'${PHOTON_SIP_HOST} ${PHOTON_SIP_PORT} ${PHOTON_SIP_USERNAME} ${PHOTON_SIP_PASSWORD} ${PHOTON_SRC_IP} ${PHOTON_DID} ${PHOTON_AUTH_ALGORITHMS}'
ALLOW="$ALLOW "'${ARI_USERNAME} ${ARI_PASSWORD} ${ARI_BIND_ADDR} ${WSS_SELF_TLS} ${WSS_TLS_BIND} ${UDPTL_START} ${UDPTL_END}'
mkdir -p /etc/asterisk /etc/asterisk/keys
for f in /etc/asterisk/templates/*.tmpl; do
  [ -e "$f" ] || continue
  out="/etc/asterisk/$(basename "$f" .tmpl)"
  envsubst "$ALLOW" < "$f" > "$out"
  echo "[entrypoint] rendered $out"
done

# ---- 证书提示（见 docs/voice-media-design.md §⑤ P4：WSS 受信证书两种链路）----
if [ ! -f /etc/asterisk/keys/fullchain.pem ]; then
  echo "[warn] /etc/asterisk/keys/fullchain.pem 不存在：WSS/SIP-TLS 需浏览器公信证书（Let's Encrypt）。" >&2
  echo "[warn] 自托管请把证书挂到 /etc/asterisk/keys/（fullchain.pem + privkey.pem）；或由平台 L7 网关终结 TLS、内网走明文。" >&2
fi

exec "$@"
