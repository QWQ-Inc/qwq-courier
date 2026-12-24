// Next.js 启动钩子：服务实例初始化时运行一次，先于处理任何请求。
// 用它做 AUTH_SECRET 强度的启动期 fail-fast：生产环境密钥缺失/过弱则拒绝启动。
export async function register() {
  // 只在 Node 运行时校验（Edge 运行时无需、也拿不到同一套 env 语义）
  if (process.env.NEXT_RUNTIME === "edge") return;
  const { assertStrongAuthSecret } = await import("@/lib/secret");
  assertStrongAuthSecret();
}
