import "server-only";
import { randomBytes } from "crypto";
import { prisma } from "@/lib/db";
import { hashPassword } from "@/lib/hash";
import { IAM_FEATURES } from "@/lib/permissions";
import { METHOD_KEYS, type MethodKey } from "@/lib/constants";
import { DEFAULT_TENANT_ID } from "@/lib/tenancy/shared";

// IAM 子账号的核心增删改查（纯逻辑，不做鉴权——调用方负责鉴权）。
// 平台(qwq)是账号唯一权威；qwq-sso 仅作为可选的登录绑定(预绑 ssoSubject)。

/**
 * 子账号的管理范围：
 *  - 默认租户：沿用旧语义，只管 parentId=自己 的 IAM 子账号（零行为变化）。
 *  - 其他租户：按租户管理 —— 该租户内的子账号（不论谁创建）都可管。
 * roles 缺省只含 IAM；租户管理 API 可同时管理 ADMIN（租户管理员）。
 */
export type IamScope = { tenantId: string; parentId: string; roles?: string[] };

/** 按当前用户构造管理范围（后台设置页/动作用） */
export function iamScopeForUser(user: { id: string; activeTenantId: string }): IamScope {
  return { tenantId: user.activeTenantId, parentId: user.id };
}

function scopeWhere(scope: IamScope) {
  return {
    tenantId: scope.tenantId,
    role: { in: scope.roles ?? ["IAM"] },
    ...(scope.tenantId === DEFAULT_TENANT_ID ? { parentId: scope.parentId } : {}),
  };
}

export type IamView = {
  id: string;
  tenantId: string;
  role: string;
  username: string;
  displayName: string | null;
  email: string;
  status: string;
  enabled: boolean;
  features: string[];
  methods: string[];
  ssoBound: boolean;
  ssoSubject: string | null;
  createdAt: string;
};

export type IamResult =
  | { ok: true; user: IamView; generatedPassword?: string }
  | { ok: false; status: number; error: string };

type UserRow = NonNullable<Awaited<ReturnType<typeof prisma.user.findUnique>>>;

function view(u: UserRow): IamView {
  let features: string[] = [];
  let methods: string[] = [];
  try {
    const p = JSON.parse(u.permissions || "{}");
    features = Array.isArray(p.features) ? p.features.map(String) : [];
    methods = Array.isArray(p.methods) ? p.methods.map(String) : [];
  } catch {
    /* ignore */
  }
  return {
    id: u.id,
    tenantId: u.tenantId,
    role: u.role,
    username: u.username,
    displayName: u.displayName,
    email: u.email,
    status: u.status,
    enabled: u.status === "ACTIVE",
    features,
    methods,
    ssoBound: !!u.ssoSubject,
    ssoSubject: u.ssoSubject ?? null,
    createdAt: u.createdAt.toISOString(),
  };
}

function cleanFeatures(arr: unknown): string[] {
  const list = IAM_FEATURES as readonly string[];
  return Array.isArray(arr) ? arr.map(String).filter((f) => list.includes(f)) : [];
}
function cleanMethods(arr: unknown): string[] {
  return Array.isArray(arr)
    ? arr.map(String).filter((m) => METHOD_KEYS.includes(m as MethodKey))
    : [];
}

/** 校验/占用某个 qwq-sso 身份：返回错误信息或 null */
async function ssoConflict(ssoSubject: string, exceptUserId?: string): Promise<string | null> {
  const existing = await prisma.user.findFirst({
    where: { ssoProvider: "qwq-sso", ssoSubject },
  });
  if (existing && existing.id !== exceptUserId) {
    return "该 qwq-sso 身份已被其他账号绑定 / qwq-sso identity already bound";
  }
  return null;
}

export type CreateIamInput = {
  username: string;
  password?: string; // 留空则自动生成并在返回里给出一次
  email?: string;
  displayName?: string;
  features?: unknown;
  methods?: unknown;
  ssoSubject?: string; // 预绑 qwq-sso 身份标识(sub)
  role?: string; // IAM（默认）| ADMIN（仅租户管理 API 可用，且须在 scope.roles 内）
};

export async function createIamUser(scope: IamScope, input: CreateIamInput): Promise<IamResult> {
  const role = input.role ?? "IAM";
  if (!(scope.roles ?? ["IAM"]).includes(role)) {
    return { ok: false, status: 400, error: "不支持的角色 / unsupported role" };
  }
  const username = (input.username || "").trim();
  if (username.length < 2) return { ok: false, status: 400, error: "用户名至少 2 个字符 / username too short" };

  let generatedPassword: string | undefined;
  let password = input.password ?? "";
  if (!password) {
    generatedPassword = randomBytes(9).toString("base64url"); // 12 位随机密码
    password = generatedPassword;
  }
  if (password.length < 6) return { ok: false, status: 400, error: "密码至少 6 位 / password too short" };

  if (await prisma.user.findUnique({ where: { username } })) {
    return { ok: false, status: 409, error: "用户名已存在 / username exists" };
  }

  let email = (input.email || "").trim() || `iam_${username}@local`;
  if (await prisma.user.findUnique({ where: { email } })) {
    email = `iam_${username}_${randomBytes(3).toString("hex")}@local`;
  }

  const ssoSubject = (input.ssoSubject || "").trim();
  if (ssoSubject) {
    const conflict = await ssoConflict(ssoSubject);
    if (conflict) return { ok: false, status: 409, error: conflict };
  }

  const u = await prisma.user.create({
    data: {
      email,
      username,
      displayName: (input.displayName || "").trim() || username,
      passwordHash: hashPassword(password),
      role,
      parentId: scope.parentId,
      tenantId: scope.tenantId,
      permissions: JSON.stringify({ features: cleanFeatures(input.features), methods: cleanMethods(input.methods) }),
      ...(ssoSubject ? { ssoProvider: "qwq-sso", ssoSubject } : {}),
    },
  });
  return { ok: true, user: view(u), generatedPassword };
}

/** 确认目标在管理范围内（导出供后台动作复用） */
export async function findSubAccount(scope: IamScope, id: string): Promise<UserRow | null> {
  return ownSub(scope, id);
}

async function ownSub(scope: IamScope, id: string): Promise<UserRow | null> {
  return prisma.user.findFirst({ where: { id, ...scopeWhere(scope) } });
}

export type UpdateIamPatch = {
  displayName?: string;
  password?: string;
  features?: unknown;
  methods?: unknown;
  enabled?: boolean;
  ssoSubject?: string | null; // "" 或 null 解绑；字符串则(重新)绑定
  role?: string; // 仅租户管理 API：IAM ⇄ ADMIN
};

export async function updateIamUser(
  scope: IamScope,
  id: string,
  patch: UpdateIamPatch,
): Promise<IamResult> {
  const target = await ownSub(scope, id);
  if (!target) return { ok: false, status: 404, error: "子账号不存在 / sub-account not found" };

  const data: Record<string, unknown> = {};
  if (typeof patch.role === "string" && patch.role !== target.role) {
    if (!(scope.roles ?? ["IAM"]).includes(patch.role)) {
      return { ok: false, status: 400, error: "不支持的角色 / unsupported role" };
    }
    data.role = patch.role;
  }
  if (typeof patch.displayName === "string" && patch.displayName.trim()) {
    data.displayName = patch.displayName.trim();
  }
  if (typeof patch.password === "string" && patch.password) {
    if (patch.password.length < 6) return { ok: false, status: 400, error: "密码至少 6 位 / password too short" };
    data.passwordHash = hashPassword(patch.password);
  }
  if (patch.features !== undefined || patch.methods !== undefined) {
    data.permissions = JSON.stringify({
      features: cleanFeatures(patch.features),
      methods: cleanMethods(patch.methods),
    });
  }
  if (typeof patch.enabled === "boolean") {
    data.status = patch.enabled ? "ACTIVE" : "DISABLED";
  }
  if (patch.ssoSubject !== undefined) {
    const sub = (patch.ssoSubject || "").trim();
    if (sub) {
      const conflict = await ssoConflict(sub, target.id);
      if (conflict) return { ok: false, status: 409, error: conflict };
      data.ssoProvider = "qwq-sso";
      data.ssoSubject = sub;
    } else {
      data.ssoProvider = null;
      data.ssoSubject = null;
    }
  }

  const u = await prisma.user.update({ where: { id }, data });
  return { ok: true, user: view(u) };
}

export async function deleteIamUser(scope: IamScope, id: string): Promise<IamResult> {
  const target = await ownSub(scope, id);
  if (!target) return { ok: false, status: 404, error: "子账号不存在 / sub-account not found" };
  await prisma.user.delete({ where: { id } });
  return { ok: true, user: view(target) };
}

export async function getIamUser(scope: IamScope, id: string): Promise<IamResult> {
  const target = await ownSub(scope, id);
  if (!target) return { ok: false, status: 404, error: "子账号不存在 / sub-account not found" };
  return { ok: true, user: view(target) };
}

export async function listIamUsers(scope: IamScope): Promise<IamView[]> {
  const rows = await prisma.user.findMany({
    where: scopeWhere(scope),
    orderBy: { createdAt: "desc" },
  });
  return rows.map(view);
}
