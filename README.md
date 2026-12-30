# QWQCourier · 消息分发平台

[![Deploy on Zeabur](https://zeabur.com/button.svg)](https://zeabur.com/templates/I0C9U0)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

一个统一的**通知消息分发平台**：你的各个系统只要调用一个接口、带上密钥，就能通过
短信、邮件、微信公众号、飞书、钉钉、Webhook 等渠道把消息发出去。支持多服务商、
分组轮询/负载均衡、模板化发送、测试/生产密钥、IP 白名单、限速、IAM 子账号，界面中英文双语。

> 👆 点上面的「**Deploy on Zeabur**」即可一键部署本平台到 Zeabur
> （模板：<https://zeabur.com/templates/I0C9U0>）。想要带你个人推荐码的官方按钮，
> 或 fork 后换成自己的模板，见下方 [一键部署与上架 Zeabur 市场](#一键部署与上架-zeabur-市场)。

## 技术栈

- **Next.js 16**（App Router）+ React 19 + TypeScript
- **Tailwind CSS v4** + lucide 图标（手写组件，无第三方 UI 库）
- **Prisma 7**（驱动适配器）+ 本地 SQLite / 线上 PostgreSQL
- 自建轻量认证（jose 签名 Cookie）+ qwq-sso 单点登录

## 本地运行

```bash
# 1. 安装依赖
npm install

# 2. 准备环境变量
cp .env.example .env      # 然后按需修改 .env（至少设置 AUTH_SECRET）

# 3. 初始化数据库（生成表结构）
npx prisma db push

# 4. 启动
npm run dev

# 运行单测（自动建临时 SQLite 库）
npm test
```

打开 http://localhost:3000 ，首次访问会引导你**创建管理员（Owner）账号**。

## 主要功能

| 页面 | 说明 |
|------|------|
| 首页 | 今日接口调用量、成功/失败、各渠道分布、最近调用 |
| 渠道配置 | 分发方式(大类) → 分组(二级) → 渠道(三级)；同组多服务商，轮询 / 调用最少（近 24 小时）/ 优先级（主备）；渠道行显示上游额度与送达回执地址 |
| 模板管理 | 带 `{{变量}}` 的消息模板，按模板编号识别并分发 |
| 测试服务 | 选渠道、填内容一键试发，检验通道有效性 |
| API 管理 | 接口地址、测试/生产密钥、IP 白名单、限速、权限范围 |
| 用户设置 | 修改密码、创建带权限的 IAM 子账号 |

### 分发可靠性

- **智能容灾**：失败分「临时」（超时、5xx、限流、渠道凭证问题 → 换下一个渠道）与「永久」（收件人无效、内容/模板被拒、签名未审核、黑名单 → 立即停止，不再浪费其他渠道）。
- **同步 / 异步**：同步模式有整体截止时间；`"async": true` 立即返回 202，后台队列按指数退避自动重试（Postgres 多副本安全）。
- **幂等**：`Idempotency-Key` 请求头，同键 24 小时内只发一次，重放返回同一结果。
- **一次多发**：`targets[]` 一个请求同时发短信 + 邮件 + 飞书等，各目标独立容灾、独立结果。
- **消息记录与送达状态**：每条消息可查（`GET /api/v1/messages/:id`），接收服务商送达回执（阿里云 / 腾讯云 / 火山短信、邮件事件、通用格式），状态变化 HMAC 签名回调到你的系统。默认不存正文、接收方脱敏。
- **上游额度**：定期拉取腾讯云短信套餐包、微信公众号日配额、阿里云账户余额；额度用尽的渠道自动跳过，偏低时告警（`GET /api/v1/channels/status` 可拉取）。
- **并发正确**：渠道限速、轮询指针都是数据库原子计数，不会并发超发。

详见 [API.md 第 5、9、10、17、18 节](./API.md)。

## API 调用

> 📘 **完整对接文档见 [API.md](./API.md)** —— 含所有接口、各渠道参数、错误码、限速、容灾说明与多语言示例。下面是速览。


**接口**：`POST /api/v1/send`
**鉴权**：请求头 `Authorization: Bearer <你的密钥>`

请求体（`group` 与 `template` 二选一定位目标）：

```jsonc
{
  "group": "sms-16",          // 按“分组编号”发送
  // "template": "welcome",   // 或按“模板编号”发送
  "to": "13800000000",        // 接收方（手机号/邮箱/openid，按渠道而定）
  "subject": "标题",          // 邮件用
  "content": "正文内容",       // 直接内容（用 group 时）
  "templateCode": "SMS_123",  // 短信/微信的服务商模板ID
  "variables": { "code": "8888" }  // 模板变量
}
```

示例：

```bash
curl -X POST http://localhost:3000/api/v1/send \
  -H "Authorization: Bearer qwq_live_xxxxxxxx" \
  -H "Content-Type: application/json" \
  -d '{"group":"hook-1","content":"你好，世界"}'
```

返回：`{"success":true,"method":"WEBHOOK","channelId":"...","detail":"..."}`

- **测试密钥**（`qwq_test_`）：无 IP 限制，但有每分钟调用上限（防盗用，管理员可设默认值）
- **生产密钥**（`qwq_live_`）：可设可信 IP 白名单、按分发方式限权

**外部平台一键连接**：部署平台等外部系统可通过 OAuth2.0+PKCE「从已有实例导入」qwq-courier
作为通知渠道，用户登录批准后即拿到受限密钥，无需手动复制。发现文档 `GET /.well-known/qwq-courier.json`，
详见 [API.md 第 15 节](./API.md#15-外部平台连接一键连接--发现)；端到端示例见 [`examples/connect-demo.mjs`](./examples/connect-demo.mjs)。

## 渠道实现状态

**已真机验证**：Webhook、SMTP 邮件、企业微信群机器人、火山引擎短信。
**已按官方规范实现、待真实账号验证**：阿里云/腾讯云短信、Zeabur Email、微信公众号、飞书、钉钉。
各渠道所需参数见「渠道配置」页表单。

### Zeabur Email 接入说明
1. 在 Zeabur 控制台的 Email 页面**验证你的发信域名**，并创建 API Key（`zs_` 开头）。
2. 渠道配置里选「Zeabur Email API」，填 API Key 与发件人（必须是已验证域名下的地址）。
3. 收件人支持逗号分隔的多个地址（总数 ≤ 50）。接口文档：
   https://zeabur.com/docs/en-US/email/rest-api

## 一键部署与上架 Zeabur 市场

本仓库自带 Zeabur 模板文件 [`zeabur.yaml`](./zeabur.yaml)（Git 服务 + `/data` 持久卷 +
自动生成 `AUTH_SECRET` + 绑定域名），可直接发布成「一键部署」模板上架 [Zeabur 模板市场](https://zeabur.com/templates)。

本平台**已发布到 Zeabur 市场**：**<https://zeabur.com/templates/I0C9U0>**（README 顶部的部署按钮即指向它）。

**改了 `zeabur.yaml` 后更新模板：**

```bash
# Windows 若 npx 被执行策略拦截，用 npx.cmd 代替 npx
npx.cmd zeabur@latest template update -c I0C9U0 -f zeabur.yaml
```

**从零发布一个新模板（如 fork 到别的仓库）：**

```bash
# 1.（可选）先本地测试模板能否正常部署
npx.cmd zeabur@latest template deploy -f zeabur.yaml

# 2. 发布，返回一个新的【模板码】
npx.cmd zeabur@latest template create -f zeabur.yaml
```

发布后把新模板码填进 README 顶部按钮链接 `https://zeabur.com/templates/<模板码>`。
想要带你个人推荐码的官方按钮：Zeabur 控制台 → 账户 → **Template** → 选中 → **Share** → 复制按钮代码替换即可。

> 模板里 `repo: 1305044949` 对应 GitHub 仓库 `QWQ-Inc/qwq-courier`、分支 `master`。
> 若 fork 到别的仓库，改成你自己仓库的数字 repo id（`https://api.github.com/repos/<owner>/<repo>` 里的 `id`）。

## 部署到任意平台（Docker / 自建 PaaS）

项目不绑定任何厂商，自带 [`Dockerfile`](./Dockerfile) 与 [`docker-compose.yml`](./docker-compose.yml)，
任何支持 Docker 的平台或自建 PaaS 都能跑。

**只需 3 个环境变量：**

| 变量 | 说明 |
|------|------|
| `AUTH_SECRET` | **选填**。不设时首次启动会自动生成一枚强密钥并持久化（存库/数据卷，重启不变），零配置即可跑。要在多实例间共享或便于迁移再手动设（随机 64 位十六进制：`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`，设了就优先用它） |
| `DATABASE_URL` | 默认 `file:/data/qwq.db`（SQLite，需把 `/data` 挂成持久卷）；或填 Postgres 连接串 |
| `APP_URL` | 你的公开访问地址（SSO 回调靠它拼接） |
| `COMM_MEDIA_DIR` | **选填**。传真/通话媒体落盘目录，默认 `./data/comm-media`。用了传真功能就应指向**持久卷**（可与数据库同卷），否则重启丢文件 |

**容器要点：** 监听端口 `3000`（尊重 `PORT` 环境变量）；SQLite 数据持久化在卷 `/data`。
启动时会自动 `prisma db push` 同步表结构（失败也继续启动）。

```bash
# 本地/自托管快速起（docker compose，自带持久卷）
docker compose up -d        # AUTH_SECRET 不设会自动生成并持久化；首次设置的安装码看容器日志

# 或手动构建运行
docker build -t qwq-courier .
docker run -d -p 3000:3000 \
  -e AUTH_SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))") \
  -e APP_URL=https://你的域名 \
  -v qwq-data:/data \
  qwq-courier
```

> 用 Postgres：把 `prisma/schema.prisma` 的 `provider = "sqlite"` 改成 `"postgresql"`，
> `DATABASE_URL` 填连接串即可（`src/lib/db.ts` 会自动切换适配器，SQLite 卷就不需要了）。
> 多副本部署时建议把建表（`prisma db push`/迁移）从启动脚本挪到单独的一次性步骤，避免并发。

### Kubernetes

清单在 [`k8s/`](./k8s/)：`qwq-courier.yaml`（PVC + Deployment + Service）与 `secret.example.yaml`。

```bash
# 1. 构建并推送镜像，改 k8s/qwq-courier.yaml 里的 image 为你的镜像地址
# 2. 创建 AUTH_SECRET 密钥（随机值，不落盘）
kubectl create secret generic qwq-courier-secrets \
  --from-literal=AUTH_SECRET="$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")"
# 3. 改 qwq-courier.yaml 里的 APP_URL 为你的域名，然后应用
kubectl apply -f k8s/qwq-courier.yaml
```

> SQLite 为单写入：清单已固定 `replicas: 1` + `Recreate` 策略 + `ReadWriteOnce` 卷，避免多 Pod 抢挂。
> 需要水平扩缩/多副本就改用 Postgres。对外暴露按你集群的 Ingress/Gateway 配置（Service 名 `qwq-courier`，端口 80 → 容器 3000）。

## 多租户（作为上游「源站」服务多个工作区）

一个实例可以同时服务多个工作区（例如部署平台为每个工作区开一个租户，类似 AI 网关的源站）：
每个租户的分组、渠道、模板、文件夹、API 密钥、调用/操作日志、传真、通话彼此隔离，**分组/模板编号在租户内唯一**。

- **单租户部署零变化**：旧数据升级后全部归入「默认租户」（id `default`），界面不显示租户条，接口行为不变。
- **实例管理员**（默认租户的 OWNER/ADMIN）在后台「租户管理」查看全部租户、进入某租户操作、暂停/恢复；
  页面顶部的租户条可随时切换当前租户。系统设置、数据迁移仅实例管理员可用。
- **租户内账号**（租户管理员 `ADMIN` / 子账号 `IAM`）只能看到本租户；租户被暂停后其密钥返回 403、账号无法登录。
- **外部平台开通/管理租户**：用默认租户里实例管理员签发、开启「允许管理 IAM」的密钥调用
  `/api/v1/tenants…`（建租户、设方式/配额/限速、签发/轮换密钥、增删改分组/渠道/模板/账号、拉日志、用量与配额）。
  详见 [API.md 第 17 节](./API.md#17-多租户--源站模式租户管理-api)。

**实现要点（给开发者）**：租户自有表都有 `tenantId` 列（无外键，应用层保证一致）。业务代码通过
`tenantDb(tenantId)`（`src/lib/tenancy/db.ts`，Prisma 扩展）访问这些表，**自动注入 `tenantId` 过滤与写入**；
后台用 `requireScope()`、API 用 `keyDb(key)` 拿到作用域客户端。确需跨租户的全局查询（入站 webhook / 送达回执按渠道 id 定位、
后台 worker 认领到期的异步消息与回调、过期清理、实例管理员总览、数据迁移）直接用 `prisma`，并在旁边注释 `tenant: global`。
分发可靠性的新表（消息记录、渠道尝试、幂等键、计数器、状态回调、上游额度快照）同样是租户自有表：
异步 worker 跨租户认领，但**每条消息都按它自己的 `tenantId` 重新解析目标并发送**；幂等键、消息查询、渠道状态都只在密钥所属租户内。

**租户月配额与可靠性的组合**：月配额按「本月 API 来源、已受理且没有最终失败的消息条数」计——
同步发送开始前 / 异步入队时就占额度（排队中的也算，异步积压不会超发），消息最终失败（永久失败或重试耗尽）自动退还；
多目标按目标数计，同一条消息的多次渠道尝试/重试只算一条；额度不足时整个请求 429 `quota_exceeded`（不部分发送）。
租户每分钟限速改用数据库原子计数（与渠道限速同一机制，多副本共享），超出 429 `tenant_rate_limited`。
详见 [API.md 17.6](./API.md#176-配额与当期用量-get-apiv1tenantsidquota) 与第 9 节错误码。

测试：`npm test`（vitest，临时 SQLite；设 `TEST_DATABASE_URL` 可跑 Postgres，见下）。

### PostgreSQL 与多副本

- 切 Postgres：把 `prisma/schema.prisma` 的 `provider` 改为 `"postgresql"`，`DATABASE_URL` 填连接串（`src/lib/db.ts` 自动换适配器）。
  多租户 + 分发可靠性已在 PostgreSQL 16 上验证：空库建表、旧库（有数据）升级、全部测试通过
  （跑法：provider 改为 postgresql → `npx prisma generate` → 建一个空库 → `TEST_DATABASE_URL=postgres://…/空库 npm test`）。
- **旧 Postgres 库升级**：分组/模板编号从「全局唯一」改为「租户内唯一」时，`prisma db push` 会因「新增唯一约束」要求
  `--accept-data-loss`。`npm start` 已先执行幂等的 `prisma/upgrade-tenancy.mjs` 把这一步用等价 SQL 做掉，再 `db push`。
  手动升级：`npm run db:upgrade`。SQLite 无需额外处理。
  该脚本也会把早期「分发可靠性」预览版留下的可空 `tenantId` 回填并改为必填（SQLite / Postgres 都处理）。
- **多副本部署**（Postgres）：建表/升级不要在每个副本启动时并发执行——用一次性任务跑 `npm run db:upgrade`，
  副本用 `npm run start:app`（只 `next start`）。另外请：
  - 显式设置同一个 `AUTH_SECRET`（否则首次启动各副本可能并发自举出不同密钥）；
  - `COMM_MEDIA_DIR` 指向共享存储（传真/录音文件）。
- **仍是「每副本」的部分**（进程内计数，多副本时上限 ≈ N × 设定值）：测试密钥每分钟限速、
  一键连接授权/换码的每 IP 限速。DB 计数、多副本共享的：租户 `rateLimitPerMin`、租户月配额、渠道每分钟发送上限、分组轮询指针（原子推进）。
  租户月配额的「检查 + 受理」在单进程内按租户串行；多副本极端并发下仍可能略超几条。

## 首次设置（安装码 + 恢复码）

部署后第一次打开网站，会进入**首次设置向导**：

1. **拿安装码**：服务首次启动时会在**启动日志**（容器日志 / 控制台 / 平台日志面板）打印一枚
   `安装码 / SETUP CODE: xxxx-xxxx-xxxx`。它用于验明「你是部署者」，防止陌生人抢先创建管理员。
   没看到就重启一次服务，日志会再打印（创建管理员后此码立即失效）。
2. **填安装码 + 建管理员**：在首次设置页填入安装码，创建拥有者（OWNER）账号。
3. **保存恢复码**：创建成功后会显示 **10 枚一次性恢复码**，每个只能用一次，用于忘记密码时登录找回
   （登录页「忘记密码？用恢复码找回」）。**请离线妥善保存，它们不会再完整显示。**

> 这些实例本地安全材料（主密钥 `auth.secret`、恢复码 `auth.recovery`、安装码 `setup.code`）
> **既不随「数据迁移」导出外带，也不会被「清空后导入」删除**；恢复码只存哈希（128 位熵、不可爆破）。
> 因此迁移到新实例后恢复码不会带过去（新实例的 OWNER 仍可用迁移过来的密码登录）。

## 部署到 Zeabur（手动）

推荐 **SQLite + 持久磁盘**：代码零改动，本地与线上完全一致，适合内部工具。

1. **部署**：在 Zeabur 从本 GitHub 仓库创建服务（自动识别 Next.js）。
2. **挂载持久磁盘**（关键，否则重启数据全丢）：
   服务 → **Volumes** → 新增一块盘，**挂载路径填 `/data`**。
3. **配置环境变量**（服务 → **Variables**）：
   - `DATABASE_URL` = `file:/data/prod.db` ← 必须指向磁盘挂载目录
   - `APP_URL` = 你的线上域名
   - （可选）`AUTH_SECRET`：不设会自动生成并持久化到磁盘；要便于迁移可设随机 64 位十六进制串
     （生成：`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`）
   - （可选）`QWQ_SSO_*`：用 SSO 时填；生产用 `sk_live_` 并设 `QWQ_SSO_ALLOWED_EMAILS`
4. **重新部署**。启动时会自动建表（`start` 脚本已包含 `prisma db push`）。
5. 打开线上域名，按**首次设置向导**操作（安装码见启动日志，见上文「首次设置」一节）。

> 线上是全新空库，本地配好的渠道**不会**带过去，需在线上重新配一次。

### 备选：改用 PostgreSQL

数据量大或需要多实例时更合适：

1. Zeabur 加一个 PostgreSQL 服务，复制连接串。
2. 把 `prisma/schema.prisma` 的 `provider = "sqlite"` 改成 `"postgresql"`。
3. `DATABASE_URL` 填 Postgres 连接串（`src/lib/db.ts` 会自动切换适配器，无需改代码）。
4. 重新部署，启动时同样会自动建表。

⚠️ 改成 `postgresql` 后，本地的 SQLite 开发环境将无法使用。

## 数据迁移与备份

后台「**系统设置 → 数据迁移**」(仅 OWNER/ADMIN)可把**整站数据一键导出成单个 JSON**，
到新实例再一键导入——换服务器/平台搬家、日常备份都用它。

- **导出**：下载 JSON，含用户(含 IAM/权限/SSO 绑定)、文件夹、分组、渠道(含凭证)、模板、API 密钥、系统设置；
  勾「包含日志」才带调用/操作日志(量大)。接口 `GET /api/export/data[?logs=1]`。
- **导入**：上传该 JSON。默认**按 id 合并**(已存在则更新)，适合导进全新实例；
  勾「清空后导入」则先删后覆盖(危险，带二次确认)——但会**保留实例本地安全材料**(主密钥/恢复码/安装码)不被清掉。
  完成后按表显示成功/跳过计数。

**搬家步骤（旧实例 → 新实例）：**

1. 旧站「系统设置 → 数据迁移」点**导出**，保存 JSON。
2. 新实例部署好、建好管理员后，在同一页点**导入**，上传该 JSON。
3. 渠道、模板、密钥、用户即全部迁移过去。

> ⚠️ 导出文件含真实凭证与密码哈希，**务必妥善保管、勿外传**。
> API 密钥靠哈希鉴权，与 `AUTH_SECRET` 无关，迁移后照常可用；若新实例沿用**相同的 `AUTH_SECRET`**，
> 受限(SCOPED)密钥的明文也能继续在后台查看。

## 清理演示数据

本地开发可能建了演示数据（测试账号、示例分组/渠道/模板/密钥）。线上是全新库，
不会带过去。想清空本地重来：删掉 `dev.db` 再 `npx prisma db push`。

## 安全提示

- **`AUTH_SECRET`**：生产不设会自动生成强密钥并持久化（零配置、重启不变）；开发环境未设时用固定开发默认值。要在多实例共享或便于迁移再手动设。
- **首次设置**靠启动日志里的**安装码**验明部署者身份，并给出一次性**恢复码**——妥善保存恢复码。
- qwq-sso 生产用 `sk_live_` 密钥，并用 `QWQ_SSO_ALLOWED_EMAILS` 限定可登录邮箱。
- 生产密钥务必设置可信 IP 白名单。

## 开源协议 / License

本项目基于 **[MIT 协议](./LICENSE)** 开源，可自由使用、修改、分发与商用，保留版权与许可声明即可。
