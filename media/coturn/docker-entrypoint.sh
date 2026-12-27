#!/bin/sh
# 渲染 turnserver.conf.tmpl → /etc/coturn/turnserver.conf，然后启动 coturn。
set -eu

# ---- 主机网络路径（super-enigma PR #1560）：平台只注入 SE_HOST_PUBLIC_IPV4，在此派生 PUBLIC_IP（置于 need 之前）----
: "${PUBLIC_IP:=${SE_HOST_PUBLIC_IPV4:-}}"; export PUBLIC_IP

need() { eval v="\${$1:-}"; if [ -z "$v" ]; then echo "[FATAL] 缺少必填环境变量: $1（主机网络路径应由平台注入 SE_HOST_PUBLIC_IPV4）" >&2; exit 1; fi; }
for k in PUBLIC_IP TURN_SECRET; do need "$k"; done

export TURN_REALM="${TURN_REALM:-${MEDIA_DOMAIN:-$PUBLIC_IP}}"
export TURN_PORT="${TURN_PORT:-3478}"
export TURN_TLS_PORT="${TURN_TLS_PORT:-5349}"
export TURN_MIN_PORT="${TURN_MIN_PORT:-49160}"
export TURN_MAX_PORT="${TURN_MAX_PORT:-49560}"
export RELAY_IP="${RELAY_IP:-$PUBLIC_IP}"

ALLOW='${PUBLIC_IP} ${RELAY_IP} ${TURN_REALM} ${TURN_SECRET} ${TURN_PORT} ${TURN_TLS_PORT} ${TURN_MIN_PORT} ${TURN_MAX_PORT}'
envsubst "$ALLOW" < /etc/coturn/turnserver.conf.tmpl > /etc/coturn/turnserver.conf
echo "[entrypoint] rendered /etc/coturn/turnserver.conf"

if [ ! -f /etc/coturn/certs/tls.crt ]; then
  echo "[warn] /etc/coturn/certs/tls.crt 不存在：turns:(5349) 需要 TLS 证书。纯 turn:(3478) 可先用，但生产建议上 TLS。" >&2
fi

exec "$@"
