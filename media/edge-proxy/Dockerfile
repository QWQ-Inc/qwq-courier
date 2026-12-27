# QWQCourier 语音媒体栈 · edge-proxy（nginx）
# 作用：独占公网 8089，终结 WSS TLS，**只转发 /ws，显式 deny /ari 与 /httpstatus**——这是隔离 Asterisk ARI 的落地件
# （Asterisk 单 HTTP server 无路径级 ACL，/ari 与 /ws 同监听，必须靠外层反代按路径过滤）。见 docs/voice-media-design.md §⑫.5(1)。
# 验证状态：配置按 nginx WebSocket 反代标准写法；真机 WSS/DTLS 端到端属 B2。
FROM nginx:1.27-alpine

RUN apk add --no-cache gettext ca-certificates   # envsubst 渲染后端地址/证书路径

COPY nginx.conf.tmpl /etc/nginx/templates-qwq/nginx.conf.tmpl
COPY docker-entrypoint.sh /usr/local/bin/qwq-entrypoint.sh
RUN chmod +x /usr/local/bin/qwq-entrypoint.sh

EXPOSE 8089/tcp
ENTRYPOINT ["/usr/local/bin/qwq-entrypoint.sh"]
CMD ["nginx", "-g", "daemon off;"]
