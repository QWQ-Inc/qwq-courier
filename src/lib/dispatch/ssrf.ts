import "server-only";
import { lookup } from "node:dns/promises";
import net from "node:net";

// Webhook 类渠道的目标 URL 由用户在渠道配置里自由填写。若不校验，受限子账号即可
// 把它指向内网/本机/云元数据端点（169.254.169.254 等）发起可回显 SSRF，读回临时凭证
// 或探测内网。这里在发请求前解析目标主机，拒绝私网/环回/链路本地/保留地址。
//
// 残留风险：DNS 重绑定（校验后、连接前记录变化）仍有理论窗口；对「半可信子账号」
// 的威胁模型，拦截字面私网 IP + 解析结果私网 IP 已是相称的防护。调用方同时使用
// redirect:"error"（见 senders），避免经 3xx 跳转到内网。

function isPrivateIpv4(addr: string): boolean {
  const p = addr.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 私网
  if (a === 127) return true; // 环回
  if (a === 169 && b === 254) return true; // 链路本地 / 云元数据
  if (a === 172 && b >= 16 && b <= 31) return true; // 私网
  if (a === 192 && b === 168) return true; // 私网
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a === 192 && b === 0 && p[2] === 0) return true; // 192.0.0.0/24
  if (a >= 224) return true; // 组播/保留
  return false;
}

function isPrivateIp(ipRaw: string): boolean {
  const ip = ipRaw.split("%")[0]; // 去掉 IPv6 zone id
  if (net.isIPv4(ip)) return isPrivateIpv4(ip);
  if (net.isIPv6(ip)) {
    const a = ip.toLowerCase();
    if (a === "::1" || a === "::") return true;
    if (a.startsWith("fe80")) return true; // 链路本地
    if (a.startsWith("fc") || a.startsWith("fd")) return true; // 唯一本地地址 ULA
    const m = a.match(/(?:::ffff:)(\d+\.\d+\.\d+\.\d+)$/);
    if (m) return isPrivateIpv4(m[1]); // IPv4 映射
    if (a.startsWith("::ffff:")) return true;
    return false;
  }
  return true; // 无法识别的地址，保守拒绝
}

/**
 * 校验一个 http(s) URL 是否可安全外联（非内网/本机/元数据）。
 * 合法返回 null；不合法返回一段中英错误文案。
 */
export async function assertPublicHttpUrl(raw: string): Promise<string | null> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return "无效的 URL / invalid URL";
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    return "仅支持 http/https / only http(s) allowed";
  }
  // 仅本地开发联调用：非生产环境且显式开启时放行内网目标（生产环境永远无效）
  if (process.env.NODE_ENV !== "production" && process.env.DEV_ALLOW_PRIVATE_WEBHOOKS === "1") return null;
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host) return "缺少主机名 / missing host";
  if (host === "localhost" || host.endsWith(".localhost") || host === "metadata.google.internal") {
    return "禁止访问内网/本机地址 / internal address blocked";
  }
  if (net.isIP(host)) {
    return isPrivateIp(host) ? "禁止访问内网/本机地址 / internal address blocked" : null;
  }
  // 域名：解析所有地址，任一落在私网即拒绝
  try {
    const addrs = await lookup(host, { all: true });
    if (addrs.length === 0) return "无法解析主机 / DNS lookup failed";
    for (const a of addrs) {
      if (isPrivateIp(a.address)) return "禁止访问内网/本机地址 / internal address blocked";
    }
  } catch {
    return "无法解析主机 / DNS lookup failed";
  }
  return null;
}
