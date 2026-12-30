import { describe, it, expect } from "vitest";
import { orderChannels, dispatchResolved, resolveTarget, selectChannelsForGroup } from "@/lib/dispatch/engine";
import { tryConsumeChannelRate, nextRoundRobinCursor, bumpChannelUsage, recentChannelUsage } from "@/lib/dispatch/counters";
import { fakeProvider, makeGroup, uid } from "./helpers";

const ch = (id: string, priority: number, weight = 1, t = 0) => ({ id, priority, weight, createdAt: new Date(1000 + t) });

describe("调度策略", () => {
  it("PRIORITY：按 priority 升序，同级按创建时间", () => {
    const list = [ch("a", 5, 1, 0), ch("b", 1, 1, 1), ch("c", 1, 1, 0), ch("d", 3, 1, 0)];
    expect(orderChannels("PRIORITY", list).map((c) => c.id)).toEqual(["c", "b", "d", "a"]);
  });

  it("LEAST_USED：按近期用量升序（不是累计 usageCount）", () => {
    const usage = new Map([["a", 9], ["b", 0], ["c", 3]]);
    expect(orderChannels("LEAST_USED", [ch("a", 0), ch("b", 0), ch("c", 0)], { usage }).map((c) => c.id)).toEqual(["b", "c", "a"]);
  });

  it("ROUND_ROBIN：按权重展开后从 cursor 起，不重复", () => {
    const list = [ch("a", 0, 2, 0), ch("b", 0, 1, 1)];
    expect(orderChannels("ROUND_ROBIN", list, { cursor: 0 }).map((c) => c.id)).toEqual(["a", "b"]);
    expect(orderChannels("ROUND_ROBIN", list, { cursor: 2 }).map((c) => c.id)).toEqual(["b", "a"]);
  });

  it("PRIORITY 分组按顺序尝试，前一个临时失败才换下一个", async () => {
    const calls: string[] = [];
    const mk = (name: string, ok: boolean) =>
      fakeProvider(async () => {
        calls.push(name);
        return ok ? { ok: true } : { ok: false, error: "temp" };
      });
    const { group } = await makeGroup({
      strategy: "PRIORITY",
      channels: [
        { provider: mk("third", true), priority: 30 },
        { provider: mk("first", false), priority: 10 },
        { provider: mk("second", true), priority: 20 },
      ],
    });
    const r = await resolveTarget({ group: group.code }, { content: "x" }, "default");
    if (!r.ok) throw new Error();
    const o = await dispatchResolved(r.target);
    expect(o.ok).toBe(true);
    expect(calls).toEqual(["first", "second"]);
  });

  it("LEAST_USED 用近 24 小时用量排序", async () => {
    const p = fakeProvider(async () => ({ ok: true }));
    const { group, channels } = await makeGroup({ strategy: "LEAST_USED", channels: [{ provider: p }, { provider: p }] });
    // 第一个渠道 25 小时前用过很多次（窗口外），近 1 小时用过 2 次；第二个近期用过 1 次
    const old = Date.now() - 25 * 3_600_000;
    for (let i = 0; i < 5; i++) await bumpChannelUsage(channels[0].id, old);
    await bumpChannelUsage(channels[0].id);
    await bumpChannelUsage(channels[0].id);
    await bumpChannelUsage(channels[1].id);
    const usage = await recentChannelUsage(channels.map((c) => c.id));
    expect(usage.get(channels[0].id)).toBe(2);
    expect(usage.get(channels[1].id)).toBe(1);
    const ordered = await selectChannelsForGroup(group.id, "default");
    expect(ordered!.map((c) => c.id)).toEqual([channels[1].id, channels[0].id]);
  });
});

describe("并发正确性", () => {
  it("渠道限速原子占名额：并发 30 次、上限 5 → 恰好 5 次放行", async () => {
    const id = uid("chan");
    const res = await Promise.all(Array.from({ length: 30 }, () => tryConsumeChannelRate(id, 5)));
    expect(res.filter(Boolean)).toHaveLength(5);
    // 新的一分钟窗口重新计数
    expect(await tryConsumeChannelRate(id, 5, Date.now() + 60_000)).toBe(true);
  });

  it("分组内全部渠道限速满 → 503 channels_rate_limited", async () => {
    const p = fakeProvider(async () => ({ ok: true }));
    const { group } = await makeGroup({ channels: [{ provider: p, rateLimitPerMin: 2 }] });
    const r = await resolveTarget({ group: group.code }, { content: "x" }, "default");
    if (!r.ok) throw new Error();
    const outs = await Promise.all(Array.from({ length: 5 }, () => dispatchResolved(r.target)));
    expect(outs.filter((o) => o.ok)).toHaveLength(2);
    const limited = outs.filter((o) => !o.ok);
    expect(limited).toHaveLength(3);
    expect(limited.every((o) => o.code === "channels_rate_limited" && o.status === 503)).toBe(true);
  });

  it("轮询指针原子推进：并发取 20 次得到 20 个不同起点", async () => {
    const p = fakeProvider(async () => ({ ok: true }));
    const { group } = await makeGroup({ channels: [{ provider: p }] });
    const vals = await Promise.all(Array.from({ length: 20 }, () => nextRoundRobinCursor(group.id)));
    expect(new Set(vals).size).toBe(20);
  });
});
