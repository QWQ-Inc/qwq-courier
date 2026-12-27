import "server-only";
import { SENDERS } from "@/lib/dispatch/senders";
import { PROVIDER_FIELDS, PROVIDERS, METHOD_KEYS, methodOfProvider, type Bi } from "@/lib/constants";
import type { Capability, CommDriver } from "../types";

// 把现有 10 个 SENDERS 条目原样包装成统一驱动（capability = *-send/notify 的特例）。
// send 直接复用现有实现 —— 零行为改动，低风险桥接（见 docs §2.6）。

const METHOD_CAP: Record<string, Capability> = {
  SMS: "sms-send",
  EMAIL: "email-send",
  WEBHOOK: "webhook-notify",
  WECHAT_MP: "im-notify",
  FEISHU: "im-notify",
  DINGTALK: "im-notify",
  WECOM: "im-notify",
  TELEGRAM: "im-notify",
  PHOTON: "im-notify",
};

function labelOf(provider: string): Bi {
  for (const m of METHOD_KEYS) {
    const f = PROVIDERS[m].find((p) => p.key === provider);
    if (f) return f.label;
  }
  return { zh: provider, en: provider };
}

export const legacyDrivers: CommDriver[] = Object.keys(SENDERS).map((provider) => {
  const method = methodOfProvider(provider) ?? "WEBHOOK";
  const cap = METHOD_CAP[method] ?? "webhook-notify";
  const credentialSpec = (PROVIDER_FIELDS[provider] ?? []).map((f) => ({
    ...f,
    secret: f.type === "password",
  }));
  return {
    id: provider,
    label: labelOf(provider),
    capabilities: [
      {
        capability: cap,
        transport: "rest-outbound" as const,
        direction: "outbound" as const,
        realtime: false,
        media: "none" as const,
      },
    ],
    credentialSpec,
    send: SENDERS[provider],
  };
});
