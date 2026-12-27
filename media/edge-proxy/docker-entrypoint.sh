#!/bin/sh
# 渲染 nginx.conf.tmpl → /etc/nginx/nginx.conf，然后启动 nginx。
set -eu

export EDGE_WSS_PORT="${EDGE_WSS_PORT:-8089}"
export ASTERISK_HTTP="${ASTERISK_HTTP:-127.0.0.1:8088}"   # 后端 Asterisk HTTP(明文)。主机网络同机走回环
export MEDIA_DOMAIN="${MEDIA_DOMAIN:-_}"

ALLOW='${EDGE_WSS_PORT} ${ASTERISK_HTTP} ${MEDIA_DOMAIN}'
envsubst "$ALLOW" < /etc/nginx/templates-qwq/nginx.conf.tmpl > /etc/nginx/nginx.conf
echo "[edge-proxy] rendered /etc/nginx/nginx.conf (public ${EDGE_WSS_PORT} → ${ASTERISK_HTTP} /ws only, deny /ari)"

if [ ! -f /etc/edge/certs/fullchain.pem ]; then
  echo "[FATAL] /etc/edge/certs/fullchain.pem 不存在：公网 WSS 需浏览器公信证书（provided 或自跑 ACME）。" >&2
  exit 1
fi

exec "$@"
