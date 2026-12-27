import "server-only";
import { PROVIDER_FIELDS } from "@/lib/constants";
import type { Capability, CommDriver } from "./types";
import { legacyDrivers } from "./drivers/legacy";
import { mockFaxDriver } from "./drivers/mock-fax";
import { telnyxFaxDriver } from "./drivers/telnyx-fax";
import { asteriskFaxDriver } from "./drivers/asterisk-fax";
import { photonVoiceDriver } from "./drivers/photon-voice";

// 显式注册表：第三方贡献新 adapter 只需在此追加一行（见 docs/comms-hub-design.md §2.5）。
// 注：语音/传真驱动不进 SENDERS → legacy.ts 不会重复包装；byId 以 id 去重，无碰撞。
export const DRIVERS: CommDriver[] = [...legacyDrivers, mockFaxDriver, telnyxFaxDriver, asteriskFaxDriver, photonVoiceDriver];

const byId = new Map<string, CommDriver>(DRIVERS.map((d) => [d.id, d]));

export function getDriver(id: string): CommDriver | null {
  return byId.get(id) ?? null;
}

export function listDrivers(): CommDriver[] {
  return DRIVERS;
}

export function driversWithCapability(cap: Capability): CommDriver[] {
  return DRIVERS.filter((d) => d.capabilities.some((c) => c.capability === cap));
}

/** 某 provider 的机密字段 key 列表（落库前须 AES 加密的那些）。 */
export function secretKeysOf(provider: string): string[] {
  const d = getDriver(provider);
  if (d && d.credentialSpec.length) {
    return d.credentialSpec.filter((f) => f.secret).map((f) => f.key);
  }
  // 回落：未注册驱动时按旧表的 password 字段判定
  const fields = PROVIDER_FIELDS[provider] ?? [];
  return fields.filter((f) => f.type === "password").map((f) => f.key);
}
