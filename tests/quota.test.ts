import { describe, it, expect, vi, afterEach } from "vitest";
import { prisma } from "@/lib/db";
import { serializeConfig } from "@/lib/comm/credentials";
import { quotaStatusOf, syncChannelQuota, blockedByQuota, quotaConfig } from "@/lib/dispatch/quota";
import { dispatchResolved, resolveTarget } from "@/lib/dispatch/engine";
import { GET as statusGET } from "@/app/api/v1/channels/status/route";
import { fakeProvider, makeGroup, makeKey } from "./helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.QUOTA_ALERT_WEBHOOK_URL;
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function channelOf(provider: string, cfg: Record<string, string>, method = "SMS") {
  const { group, channels } = await makeGroup({ method, channels: [{ provider }] });
  await prisma.channel.update({ where: { id: channels[0].id }, data: { config: serializeConfig(provider, cfg) } });
  return { group, channel: channels[0] };
}

describe("额度状态计算", () => {
  it("用尽 / 偏低 / 正常 / 余额类不判用尽", () => {
    expect(quotaStatusOf({ remaining: 0, limit: 1000, unit: "条", label: "", exhaustible: true })).toBe("exhausted");
    expect(quotaStatusOf({ remaining: 50, limit: 1000, unit: "条", label: "", exhaustible: true })).toBe("low");
    expect(quotaStatusOf({ remaining: 500, limit: 1000, unit: "条", label: "", exhaustible: true })).toBe("ok");
    expect(quotaStatusOf({ remaining: 0, unit: "CNY", label: "", exhaustible: false, money: true })).toBe("low");
    expect(quotaStatusOf({ remaining: 99, unit: "CNY", label: "", exhaustible: false, money: true })).toBe("ok");
    expect(quotaStatusOf({ remaining: 5, unit: "条", label: "", exhaustible: true, status: "paused" })).toBe("paused");
    expect(quotaStatusOf({ remaining: null, unit: "条", label: "", exhaustible: true })).toBe("ok");
  });
});

describe("上游额度同步（模拟服务商响应）", () => {
  it("腾讯云套餐包：只计未过期套餐，剩余=总量-已用；不把凭证写进快照", async () => {
    const { channel } = await channelOf("TENCENT", { secretId: "AKIDsecret", secretKey: "sk-should-not-leak", sdkAppId: "1400000000", signName: "x" });
    const future = Math.floor(Date.now() / 1000) + 86400;
    const fetchMock = vi.fn(async (_u: string, init: RequestInit) => {
      expect((init.headers as Record<string, string>)["X-TC-Action"]).toBe("DescribeSmsPackageStatistics");
      return json({
        Response: {
          SmsPackagesStatisticsSet: [
            { PackageId: 1, AmountOfPackage: 1000, CurrentUsage: 950, PackageExpiredUnixTime: future },
            { PackageId: 2, AmountOfPackage: 500, CurrentUsage: 0, PackageExpiredUnixTime: 1 }, // 已过期
          ],
        },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const q = (await syncChannelQuota(channel.id))!;
    expect(q.supported).toBe(true);
    expect(q.limitValue).toBe(1000);
    expect(q.remaining).toBe(50);
    expect(q.status).toBe("low");
    expect(JSON.stringify(q)).not.toContain("sk-should-not-leak");
  });

  it("微信公众号日配额用尽 → exhausted → 路由跳过该渠道并记录原因", async () => {
    const calls: string[] = [];
    const wx = fakeProvider(async () => {
      calls.push("wx");
      return { ok: true };
    });
    const backup = fakeProvider(async () => {
      calls.push("backup");
      return { ok: true };
    });
    const { group, channels } = await makeGroup({
      method: "WECHAT_MP",
      strategy: "PRIORITY",
      channels: [{ provider: "WECHAT_MP", priority: 1 }, { provider: backup, priority: 2 }],
    });
    await prisma.channel.update({ where: { id: channels[0].id }, data: { config: serializeConfig("WECHAT_MP", { appId: "wx1", appSecret: "s" }) } });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: string) =>
        String(u).includes("/cgi-bin/token")
          ? json({ access_token: "TOKEN123", expires_in: 7200 })
          : json({ errcode: 0, errmsg: "ok", quota: { daily_limit: 100000, used: 100000, remain: 0 } }),
      ),
    );
    const q = (await syncChannelQuota(channels[0].id))!;
    expect(q.status).toBe("exhausted");
    vi.unstubAllGlobals();

    // 让第一个渠道的 provider 换成假的，证明它是被额度快照跳过而不是发送失败
    await prisma.channel.update({ where: { id: channels[0].id }, data: { provider: wx } });
    const r = await resolveTarget({ group: group.code }, { content: "x" }, "default");
    if (!r.ok) throw new Error();
    const o = await dispatchResolved(r.target);
    expect(o.ok).toBe(true);
    expect(calls).toEqual(["backup"]);
    expect(o.attempts[0].skipped).toBe("quota_exhausted");
    expect(o.attempts[0].error).toContain("上游额度已用尽");
  });

  it("快照过期后不再据此跳过；全部渠道都被额度挡住 → 503 channels_quota_exhausted", async () => {
    const p = fakeProvider(async () => ({ ok: true }));
    const { group, channels } = await makeGroup({ channels: [{ provider: p }] });
    await prisma.channelQuota.create({ data: { channelId: channels[0].id, supported: true, status: "exhausted", remaining: 0 } });
    expect((await blockedByQuota([channels[0].id])).size).toBe(1);
    expect((await blockedByQuota([channels[0].id], Date.now() + quotaConfig.staleMs + 1000)).size).toBe(0);
    const r = await resolveTarget({ group: group.code }, { content: "x" }, "default");
    if (!r.ok) throw new Error();
    const o = await dispatchResolved(r.target);
    expect(o.status).toBe(503);
    expect(o.code).toBe("channels_quota_exhausted");
  });

  it("阿里云余额偏低 → 发一次 channel.quota_low 告警；恢复后可再次告警；查询失败保留上次读数", async () => {
    process.env.QUOTA_ALERT_WEBHOOK_URL = "http://127.0.0.1:9/ops";
    const { channel } = await channelOf("ALIYUN", { accessKeyId: "ak", accessKeySecret: "secret", signName: "s" });
    let balance = "3.50";
    let fail = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: string) => {
        expect(String(u)).toContain("business.aliyuncs.com");
        expect(String(u)).toContain("Action=QueryAccountBalance");
        if (fail) return json({ Success: false, Code: "NotAuthorized", Message: "no permission" });
        return json({ Success: true, Data: { AvailableAmount: balance, Currency: "CNY" } });
      }),
    );
    const alerts = () => prisma.webhookDelivery.count({ where: { event: "channel.quota_low", payload: { contains: channel.id } } });
    expect((await syncChannelQuota(channel.id))!.status).toBe("low");
    expect(await alerts()).toBe(1);
    await syncChannelQuota(channel.id);
    expect(await alerts()).toBe(1); // 仍偏低，不重复告警
    fail = true;
    const err = (await syncChannelQuota(channel.id))!;
    expect(err.status).toBe("error");
    expect(err.remaining).toBe(3.5); // 保留上次读数
    fail = false;
    balance = "1,234.00";
    expect((await syncChannelQuota(channel.id))!.status).toBe("ok");
    balance = "1.00";
    await syncChannelQuota(channel.id);
    expect(await alerts()).toBe(2);
  });

  it("不支持的服务商标为 unsupported，不发请求", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { channel } = await channelOf("SMTP", { host: "h" }, "EMAIL");
    expect((await syncChannelQuota(channel.id))!.status).toBe("unsupported");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("GET /api/v1/channels/status 返回渠道额度快照", async () => {
    const { raw } = await makeKey();
    const p = fakeProvider(async () => ({ ok: true }));
    const { group, channels } = await makeGroup({ channels: [{ provider: p, name: "主" }] });
    await prisma.channelQuota.create({
      data: { channelId: channels[0].id, supported: true, status: "low", remaining: 7, limitValue: 100, unit: "条", label: "套餐" },
    });
    const res = await statusGET(
      new Request(`http://localhost/api/v1/channels/status?group=${group.code}`, { headers: { Authorization: `Bearer ${raw}` } }),
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.groups[0].channels[0]).toMatchObject({ name: "主", quota: { status: "low", remaining: 7, limit: 100 } });
    expect(JSON.stringify(body)).not.toContain("config");
  });
});
