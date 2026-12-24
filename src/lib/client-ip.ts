// 可信代理感知的客户端 IP 解析。
//
// 背景：X-Forwarded-For 是「客户端, 代理1, 代理2, ...」的链路，每一跳由代理把它
// 收到的对端地址追加到右侧。最左段恰恰是客户端自己能随意伪造的部分——直接取最左
// 段会让「生产密钥 IP 白名单」等安全控制被一行请求头架空（CWE-348）。
//
// 正确做法：按「我们前面有几层可信代理」从右侧数。单层反代（k8s Ingress 等，默认）
// 时真实客户端 IP 就是最右那段。层数由 TRUSTED_PROXY_HOPS 配置（默认 1）。
// 若链长不足预期跳数（说明请求没走预期代理），退回最左段并视为不可信来源。

export function trustedProxyHops(): number {
  const n = Number(process.env.TRUSTED_PROXY_HOPS ?? "1");
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
}

/** 从 XFF / X-Real-IP 解析真实客户端 IP（按可信代理跳数从右侧取） */
export function pickClientIp(xff: string | null, xRealIp: string | null): string | null {
  if (xff) {
    const parts = xff
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      const idx = parts.length - trustedProxyHops();
      return parts[idx >= 0 ? idx : 0];
    }
  }
  return xRealIp;
}

/** 便捷包装：从 Request 取客户端 IP */
export function clientIpFromRequest(req: Request): string | null {
  return pickClientIp(
    req.headers.get("x-forwarded-for"),
    req.headers.get("x-real-ip"),
  );
}

/** 便捷包装：从 Headers 取客户端 IP */
export function clientIpFromHeaders(h: Headers): string | null {
  return pickClientIp(h.get("x-forwarded-for"), h.get("x-real-ip"));
}
