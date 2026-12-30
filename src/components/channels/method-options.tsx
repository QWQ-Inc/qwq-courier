import type { Dictionary } from "@/lib/i18n/dictionaries";
import { PROVIDERS, pick, type MethodKey } from "@/lib/constants";
import type { Locale } from "@/lib/i18n/config";
import type { PickOption } from "../ui/pick-card";
import { MethodMark, ProviderMark } from "../method-mark";

// 两步弹窗第一步的选项：分发方式按「短信与邮件 / Webhook 与机器人 / 传真与电话」分区。

const SECTION_OF: Record<MethodKey, keyof Dictionary["methodSections"]> = {
  SMS: "messaging",
  EMAIL: "messaging",
  WECHAT_MP: "messaging",
  WEBHOOK: "bots",
  FEISHU: "bots",
  DINGTALK: "bots",
  WECOM: "bots",
  TELEGRAM: "bots",
  PHOTON: "bots",
  FAX: "comms",
  VOICE: "comms",
};
const SECTION_ORDER = ["messaging", "bots", "comms"] as const;

export function methodPickOptions(methodKeys: MethodKey[], dict: Dictionary): PickOption[] {
  return SECTION_ORDER.flatMap((sec) =>
    methodKeys
      .filter((m) => SECTION_OF[m] === sec)
      .map((m) => ({
        key: m,
        name: dict.methods[m],
        desc: dict.methodDesc[m],
        section: dict.methodSections[sec],
        icon: <MethodMark method={m} size={20} />,
        keywords: PROVIDERS[m].map((p) => `${p.label.zh} ${p.label.en}`).join(" "),
      })),
  );
}

export function providerPickOptions(method: MethodKey, dict: Dictionary, locale: Locale): PickOption[] {
  return (PROVIDERS[method] ?? []).map((p) => ({
    key: p.key,
    name: pick(p.label, locale),
    desc: dict.providerDesc[p.key as keyof Dictionary["providerDesc"]],
    icon: <ProviderMark provider={p.key} method={method} size={20} />,
  }));
}
