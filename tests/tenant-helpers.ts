// 测试辅助：建租户/用户/密钥，直接调用 Next 路由处理器
import { prisma } from "@/lib/db";
import { generateApiKey } from "@/lib/hash";
import { ensureDefaultTenant } from "@/lib/tenancy/tenants";
import { DEFAULT_TENANT_ID } from "@/lib/tenancy/shared";

export const BASE = "http://test.local";

let seq = 0;
export const uniq = (p: string) => `${p}_${Date.now().toString(36)}_${++seq}`;

export async function seedOwner() {
  await ensureDefaultTenant();
  const username = uniq("owner");
  return prisma.user.create({
    data: { email: `${username}@x.test`, username, role: "OWNER", tenantId: DEFAULT_TENANT_ID },
  });
}

export async function makeKey(opts: {
  userId: string;
  tenantId: string;
  allowIam?: boolean;
  scopes?: string[];
  type?: "TEST" | "PRODUCTION";
}) {
  const gen = generateApiKey(opts.type ?? "PRODUCTION");
  const k = await prisma.apiKey.create({
    data: {
      userId: opts.userId,
      tenantId: opts.tenantId,
      name: uniq("key"),
      type: opts.type ?? "PRODUCTION",
      keyPrefix: gen.prefix,
      keyHash: gen.hash,
      scopeType: opts.scopes ? "SCOPED" : "FULL",
      scopes: JSON.stringify(opts.scopes ?? []),
      allowIam: !!opts.allowIam,
    },
  });
  return { raw: gen.raw, id: k.id };
}

/** 构造请求并调用路由处理器 */
export async function call(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 各路由的 params 类型不同
  handler: (req: Request, ctx: any) => Promise<Response>,
  opts: {
    method?: string;
    path?: string;
    key?: string;
    body?: unknown;
    params?: Record<string, string>;
    headers?: Record<string, string>;
  } = {},
) {
  const headers: Record<string, string> = { "content-type": "application/json", ...(opts.headers ?? {}) };
  if (opts.key) headers.authorization = `Bearer ${opts.key}`;
  const req = new Request(BASE + (opts.path ?? "/"), {
    method: opts.method ?? "GET",
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const res = await handler(req, { params: Promise.resolve(opts.params ?? {}) });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, headers: res.headers, json: json as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** 拦截 fetch：记录 Webhook 渠道实际请求的地址，回 200 */
export function stubFetch() {
  const calls: string[] = [];
  const orig = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input instanceof Request ? input.url : input));
    return new Response("ok", { status: 200 });
  }) as typeof fetch;
  return { calls, restore: () => (globalThis.fetch = orig) };
}
