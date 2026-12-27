# QWQCourier 语音媒体栈 · coturn 薄镜像
# 基于 coturn 官方镜像。必须 ≥4.18/4.19（复核 F2：4.6 早于 SSRF 加固与 CVE 修复）。锁 tag + @sha256 digest。
FROM coturn/coturn:4.19@sha256:REPLACE_WITH_PINNED_DIGEST

USER root
RUN (apk add --no-cache gettext 2>/dev/null) || (apt-get update && apt-get install -y --no-install-recommends gettext-base && rm -rf /var/lib/apt/lists/*)

COPY turnserver.conf.tmpl /etc/coturn/turnserver.conf.tmpl
COPY docker-entrypoint.sh /usr/local/bin/qwq-entrypoint.sh
RUN chmod +x /usr/local/bin/qwq-entrypoint.sh

ENTRYPOINT ["/usr/local/bin/qwq-entrypoint.sh"]
CMD ["turnserver", "-c", "/etc/coturn/turnserver.conf"]
