import { prisma } from "@/lib/db";
import { SENDERS, type Sender } from "@/lib/dispatch/senders";

let seq = 0;
export function uid(p = "t") {
  seq++;
  return `${p}${Date.now().toString(36)}${seq}${Math.random().toString(36).slice(2, 6)}`;
}

/** 注册一个假的渠道类型，返回它的 provider key */
export function fakeProvider(fn: Sender): string {
  const key = uid("FAKE_").toUpperCase();
  SENDERS[key] = fn;
  return key;
}

export async function makeGroup(opts: {
  strategy?: string;
  method?: string;
  channels: { provider: string; name?: string; priority?: number; weight?: number; rateLimitPerMin?: number | null; createdAt?: Date }[];
}) {
  const code = uid("g");
  const group = await prisma.channelGroup.create({
    data: { code, name: code, method: opts.method ?? "WEBHOOK", strategy: opts.strategy ?? "ROUND_ROBIN" },
  });
  const channels = [];
  for (let i = 0; i < opts.channels.length; i++) {
    const c = opts.channels[i];
    channels.push(
      await prisma.channel.create({
        data: {
          groupId: group.id,
          provider: c.provider,
          name: c.name ?? `ch${i}`,
          priority: c.priority ?? 0,
          weight: c.weight ?? 1,
          rateLimitPerMin: c.rateLimitPerMin ?? null,
          createdAt: c.createdAt ?? new Date(Date.now() + i),
        },
      }),
    );
  }
  return { group, channels };
}

export async function makeKey() {
  const user = await prisma.user.create({
    data: { email: `${uid()}@example.com`, username: uid("u"), role: "OWNER" },
  });
  const raw = uid("qwq_test_");
  const { hashApiKey } = await import("@/lib/hash");
  const key = await prisma.apiKey.create({
    data: { userId: user.id, name: "k", type: "PRODUCTION", keyPrefix: "qwq_live_", keyHash: hashApiKey(raw) },
  });
  return { key, raw };
}

export const ok = (extra: Record<string, unknown> = {}) => ({ ok: true, info: "ok", ...extra });
