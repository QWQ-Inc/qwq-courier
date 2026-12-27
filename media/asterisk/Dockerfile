# QWQCourier 语音媒体栈 · Asterisk 薄镜像
# 基于社区维护的 Asterisk 22 LTS 镜像（官方不发 Docker 镜像）。务必锁 tag + @sha256 digest 以防上游漂移。
# 验证状态：配置模板按 Asterisk 22 当前稳定版官方文档编写（见 docs/voice-media-design.md §②）；
#          真机联调（DTLS/ICE/ARI 桥接/Photon trunk）属 B2。
FROM andrius/asterisk:22@sha256:REPLACE_WITH_PINNED_DIGEST

# gettext 提供 envsubst（entrypoint 用它把 *.conf.tmpl 里的 ${VAR} 渲染成实际值）
RUN (apk add --no-cache gettext ca-certificates 2>/dev/null) || (apt-get update && apt-get install -y --no-install-recommends gettext-base ca-certificates && rm -rf /var/lib/apt/lists/*)

COPY templates/ /etc/asterisk/templates/
COPY docker-entrypoint.sh /usr/local/bin/qwq-entrypoint.sh
RUN chmod +x /usr/local/bin/qwq-entrypoint.sh

# 8089 WSS(/ws) · 8088 ARI(仅内网) · 5061 SIP-TLS · 20000-20400/udp RTP（与 compose/env 对齐）
EXPOSE 8089/tcp 8088/tcp 5061/tcp

ENTRYPOINT ["/usr/local/bin/qwq-entrypoint.sh"]
CMD ["asterisk", "-f", "-vvvdddn"]
