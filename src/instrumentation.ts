// Next.js 启动钩子：服务实例初始化时运行一次，先于处理任何请求。
// 1) 自举 AUTH_SECRET：env 优先，否则从库读取/自动生成并持久化（零配置部署）。
// 2) 若系统还没有任何用户（首次部署），确保有一枚「安装码」并打印到启动日志，
//    用于首次设置页验明部署者身份、防止陌生人抢先创建管理员。
export async function register() {
  // 只在 Node 运行时执行（Edge 运行时拿不到数据库适配器）
  if (process.env.NEXT_RUNTIME === "edge") return;

  const { bootstrapAuthSecret } = await import("@/lib/secret");
  await bootstrapAuthSecret();

  // 3) 多租户：确保默认租户存在（旧库升级后全部数据的 tenantId 都是 "default"）
  try {
    const { ensureDefaultTenant } = await import("@/lib/tenancy/tenants");
    await ensureDefaultTenant();
  } catch (e) {
    console.warn("[QWQCourier] 默认租户初始化跳过（首次使用时会自动补建）：", (e as Error).message);
  }

  // 4) 异步发送队列 / 状态回调 / 过期数据清理的后台 worker（构建阶段不启动）
  //    worker 跨租户认领到期任务，但每条任务都按其自身 tenantId 执行（见 dispatch/queue.ts）
  if (process.env.NEXT_PHASE !== "phase-production-build") {
    try {
      const { startDispatchWorker } = await import("@/lib/dispatch/queue");
      startDispatchWorker();
    } catch (e) {
      console.warn("[QWQCourier] 分发 worker 启动失败：", (e as Error).message);
    }
  }

  try {
    const { ensureSetupCode } = await import("@/lib/setup-state");
    const code = await ensureSetupCode();
    if (code) {
      console.warn(
        "\n========================================================================\n" +
          "[QWQCourier] 首次设置 / FIRST-RUN SETUP\n" +
          "  系统还没有管理员。请打开网站的「首次设置」页面，输入下面这枚安装码\n" +
          "  来创建管理员账号（防止陌生人抢先注册）。\n" +
          "  Open the site's setup page and enter this SETUP CODE to create the admin.\n\n" +
          "      安装码 / SETUP CODE:  " +
          code +
          "\n\n" +
          "  创建管理员后此码立即失效；重启本服务可再次看到它。\n" +
          "========================================================================\n",
      );
    }
  } catch (e) {
    // 安装码只是首次设置的便利/防抢注措施，失败不应拖垮启动
    console.warn("[QWQCourier] 安装码初始化跳过：", (e as Error).message);
  }
}
