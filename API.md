# QWQCourier · 系统对接文档

> 面向**开发者**：如何让你的业务系统通过 API 调用本平台发送通知（短信 / 邮件 / Webhook / 微信 / 飞书 / 钉钉 / 企业微信）。
>
> 版本：**v1.0.0** · 接口版本前缀：`/api/v1`

---

## 目录

1. [快速开始](#1-快速开始)
2. [基本约定](#2-基本约定)
3. [认证与密钥](#3-认证与密钥)
4. [接口一览](#4-接口一览)
5. [发送通知 `POST /api/v1/send`](#5-发送通知-post-apiv1send)
6. [各分发方式怎么传参](#6-各分发方式怎么传参)
7. [查询模板 `GET /api/v1/templates`](#7-查询模板-get-apiv1templates)
8. [响应结构](#8-响应结构)
9. [错误码大全](#9-错误码大全)
10. [限速、IP 白名单与容灾](#10-限速ip-白名单与容灾)
11. [多语言 SDK 示例](#11-多语言-sdk-示例)
12. [常见问题 FAQ](#12-常见问题-faq)
13. [兼容其他推送系统（Server酱 / PushPlus / Bark / 通用）](#13-兼容其他推送系统server酱--pushplus--bark--通用)
14. [IAM 子账号管理 API（外部平台）](#14-iam-子账号管理-api外部平台)
15. [外部平台连接（一键连接 / 发现）](#15-外部平台连接一键连接--发现)
16. [传真（Fax）收发](#16-传真fax收发)
17. [多租户 / 源站模式（租户管理 API）](#17-多租户--源站模式租户管理-api)
18. [附录 A：qwq-sso 单点登录（管理员）](#附录-aqwq-sso-单点登录管理员)

---

## 1. 快速开始

三步即可发出第一条通知：

1. **建渠道**：后台「渠道配置」里，选一种分发方式 → 建分组（会得到一个**分组编号**）→ 在分组下建至少一个渠道并填服务商凭证。
2. **拿密钥**：后台「API 管理」里新建一个密钥，复制 `qwq_test_...` 或 `qwq_live_...`。
3. **发请求**：

```bash
curl -X POST https://qwq-message.zeabur.app/api/v1/send \
  -H "Authorization: Bearer qwq_test_你的密钥" \
  -H "Content-Type: application/json" \
  -d '{ "group": "你的分组编号", "content": "hello from qwq" }'
```

返回 `{"success": true, ...}` 即成功。

---

## 2. 基本约定

| 项 | 值 |
|----|----|
| 接口地址前缀 | `https://<你的部署域名>`，例：`https://qwq-message.zeabur.app` |
| 请求 / 响应格式 | JSON（请求头 `Content-Type: application/json`） |
| 字符编码 | UTF-8 |
| 认证方式 | HTTP 头 `Authorization: Bearer <密钥>` |
| 分发方式（method） | `WEBHOOK` · `SMS` · `EMAIL` · `WECHAT_MP` · `FEISHU` · `DINGTALK` · `WECOM` |

> **术语**：
> - **分组编号（group code）**、**模板编号（template code）**：都是你在后台自己填的短标识，用于在 API 里指定目标，**不是**数据库内部 ID。
> - **服务商模板 ID（templateCode）**：短信/微信服务商侧申请的模板编号，与本平台的"模板编号"是两回事。

---

## 3. 认证与密钥

所有接口都用 **API 密钥**（Bearer Token）认证：

```
Authorization: Bearer qwq_live_xxxxxxxxxxxxxxxx
```

缺失或无效会返回 **401**。密钥在后台「**API 管理**」创建，分两类：

| 类型 | 前缀 | 特点 |
|------|------|------|
| 测试密钥 | `qwq_test_` | 无 IP 限制；有**每分钟调用上限**（防盗刷），超限返回 **429** |
| 生产密钥 | `qwq_live_` | 可绑定**可信 IP 白名单**（非白名单 IP 返回 403）；上限默认不限 |

**权限范围（scope）**：每个密钥可设为

- **全部权限（FULL）**：可调用任意分发方式；
- **指定方式（SCOPED）**：只能调用被授权的 method，调用范围外的方式返回 **403**。

**密钥可见性规则**（后台设计，供你理解）：

- **受限（SCOPED）密钥**：加密存储，可在后台**重复查看**明文，方便找回；权限创建后不可改。
- **全权限（FULL）密钥**：只存哈希，**仅创建时显示一次**，请当场保存；丢失只能重建。

> 妥善保管密钥，泄露后请立即在后台停用并重建。密钥一旦停用，请求立即返回 401。

---

## 4. 接口一览

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/v1/send` | 发送一条通知（文本类） |
| POST | `/api/v1/fax/send` · `/api/fax/inbound/:id` · `GET /api/v1/fax/:id/media` | 传真收发，见 [第 16 节](#16-传真fax收发) |
| GET  | `/api/v1/templates` | 列出当前密钥可见的所有模板 |
| GET  | `/api/v1/templates?code=<编号>` | 查询单个模板及其变量骨架 |
| POST | `/api/compat/*` | 兼容其他推送系统（Server酱/PushPlus/Bark/通用），见 [第 13 节](#13-兼容其他推送系统server酱--pushplus--bark--通用) |
| —    | `/api/v1/iam`, `/api/v1/iam/:id` | IAM 子账号管理（外部平台增删改/停用启用），见 [第 14 节](#14-iam-子账号管理-api外部平台) |
| GET  | `/.well-known/qwq-courier.json` · `/api/v1/groups` · `/api/v1/whoami` | 发现文档与只读接口，见 [第 15 节](#15-外部平台连接一键连接--发现) |
| —    | `/connect/authorize` · `/api/v1/connect/{token,revoke}` | 外部平台一键连接（OAuth2.0+PKCE），见 [第 15 节](#15-外部平台连接一键连接--发现) |

---

## 5. 发送通知 `POST /api/v1/send`

### 5.1 目标：`group` 或 `template` 二选一

请求体里**必须提供** `group` 或 `template` 之一；两者都给时以 **`template` 优先**。

| 参数 | 类型 | 说明 |
|------|------|------|
| `template` | string | **模板编号**。用后台模板的正文/主题，`variables` 代入占位变量。正文由平台维护，改文案不用改代码。 |
| `group` | string | **分组编号**。发到该分组，`content` 由你直接提供，平台按分组策略选渠道并容灾。 |

### 5.2 内容字段

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `to` | string | 视渠道而定 | 接收方：手机号 / 邮箱 / 微信 openid。邮箱可用英文逗号分隔多个（部分服务商支持）。 |
| `content` | string | 用 `group` 时**必填** | 正文。用 `template` 时正文来自模板，可不传。 |
| `subject` | string | 否 | 邮件主题。 |
| `templateCode` | string | 短信/微信必填 | **服务商侧**的模板 ID（如短信服务商审核通过的模板 CODE/ID）。 |
| `variables` | object | 否 | 模板变量键值对，如 `{"code":"8888","name":"张三"}`。键名须与模板占位一致。 |

> 未识别的字段会被忽略；`variables` 必须是对象，否则按空对象处理。

### 5.3 校验顺序（便于定位报错）

1. 认证密钥（401） →
2. 生产密钥 IP 白名单（403）/ 测试密钥限速（429） →
3. 解析 JSON（400） →
4. `template` 分支：模板存在且启用（404）→ 密钥有该 method 权限（403）；
   `group` 分支：分组存在（404）→ 密钥有该 method 权限（403）→ `content` 非空（400） →
5. 进入分发引擎（容灾），全部渠道失败返回 502。

### 5.4 ⚠️ 三个"模板/分组"参数别搞混

这三个字段名字像、含义完全不同，是最容易踩的坑：

| 字段 | 属于谁 | 是什么 | 例子 | 谁来填 |
|------|--------|--------|------|--------|
| `template` | **本平台** | 后台「模板管理」里那条模板的**编号** | `order-paid` | 你（调用方） |
| `group` | **本平台** | 后台「渠道配置」里那个分组的**编号** | `sms-notice` | 你（调用方） |
| `templateCode` | **服务商** | 短信/微信服务商侧的**模板 ID** | 火山 `S1T_xxx` | 你，或由平台模板代填 |

记忆法：
- `template` / `group` 是**平台内部的编号**，是你自己在后台起的短名字。
- `templateCode` 是**服务商那边的模板 ID**，格式由服务商决定（火山是 `S1T_` 开头）。
- 用 **`template`（平台模板）发送时，`templateCode` 会由该模板里存的"服务商模板ID"自动代入，你不用传**。只有用 `group` 直发短信时，才需要自己传 `templateCode`。

---

## 6. 各分发方式怎么传参

| 分发方式 | `to` | 关键字段 | 说明 |
|----------|------|----------|------|
| **Webhook** | 可选 | `content` | 无自定义请求体模板时，默认 POST 一个 JSON（见下）。 |
| **短信** 火山/阿里/腾讯 | 手机号 | `templateCode` + `variables` | 短信内容走**服务商模板**，`content` 被忽略。 |
| **邮箱** SMTP / Zeabur | 邮箱 | `subject` + `content` | Zeabur Email 支持逗号分隔多个收件人；`content` 可为 HTML。 |
| **微信公众号** | openid | `templateCode` + `variables` | 模板消息；`templateCode` 缺省用渠道配置的默认模板 ID。 |
| **飞书 / 钉钉 / 企业微信** | 忽略 | `content` | 群机器人**文本**消息，直接发到群里。 |
| **Telegram**（官方 Bot 直连） | chat_id | `content` | `to` 传 chat_id（缺省用渠道配置的默认 chat_id）；对方须先和该 bot 私聊过。渠道配 `botToken`（@BotFather 获取）、可选 `parseMode`（Markdown/HTML）。 |
| **Photon**（多平台） | 收信人 handle | `content` | 一个渠道按配置的 `platform`（imessage/sms/whatsapp/whatsapp_business/telegram/email）发送。配 `spaceId` 则直接投递到该会话（最稳）；否则按 `to`（handle）发起新会话（Photon 侧：共享线仅能在对方先私信后回复，主动发起需专属线/Business 档）。详见 [docs/photon-integration-plan.md](./docs/photon-integration-plan.md)。 |

**Webhook 默认请求体**（未在渠道里配置"请求体模板"时）：

```json
{ "to": "...", "subject": "...", "content": "...", "<你的variables键>": "..." }
```

- 请求头默认 `Content-Type: application/json`，可在渠道里加自定义头。
- 若渠道配置了**签名密钥**，会额外带一个 `X-Signature` 头，值为 `HMAC-SHA256(body, secret)` 的十六进制。
- 配置了"请求体模板"时，用 `{{变量名}}` 占位（`to`/`subject`/`content` 及 `variables` 均可引用）。

### 6.1 ⚠️ 火山引擎短信：模板 ID 有好几种，只有一种能发

火山一个模板会同时暴露**多个长得很像的 ID**，只有**一级模板 `S1T`** 是 `SendSms` 真正认的发送 ID。用错必报 `RE:0005 模板错误`：

| 你会看到的 ID | 长相 | 能不能用来发送 |
|---------------|------|----------------|
| **一级模板 ID** | `S1T_xxxxxxxxx` | ✅ **就用这个**（填 `templateCode`） |
| 二级模板 ID | `S2T_xxxxxxxxx` | ❌ 子模板，不是发送用 |
| 三级/控制台显示 ID | `S3T_xxxxxxxxx` | ❌ 控制台展示用，不是发送用 |
| 纯数字 ID | `577582103700` | ❌ 旧版遗留，现已不通用 |

另外两条**必须同时满足**，否则同样报 `RE:0005`：

1. **签名要配对**：渠道配置里的"短信签名"，必须和这条模板绑定的签名**一字不差**（含括号、"（上海）"这类后缀）。
2. **变量名要对齐**：`variables` 的键名要和模板里的占位变量完全一致。

> 省心做法：在「渠道配置 → 编辑火山渠道 → 查询我的模板」里，直接看每条模板的 **S1T ID + 签名**，勾选「一键添加为平台模板」——平台会把 S1T、签名、变量、所属分组都自动存好，之后用平台 `template` 编号发送即可，不用再手工核对这些 ID。

### 6.2 各短信服务商的模板 ID 对照

| 服务商 | `templateCode` 填什么 | 相关配置字段 |
|--------|----------------------|--------------|
| 火山引擎 | 一级模板 ID `S1T_...` | 渠道签名 = 模板签名 |
| 阿里云 | 模板 CODE `SMS_1234567` | 渠道 `signName` = 已审核签名 |
| 腾讯云 | 模板 ID（纯数字，如 `1234567`） | 渠道 `signName` + `sdkAppId` |

> 三家的"模板ID"和"签名"字段名不同、格式不同，**不能混用**：火山是 `S1T_` 前缀，阿里是 `SMS_` 前缀，腾讯是纯数字。

---

## 7. 查询模板 `GET /api/v1/templates`

供业务系统获取"某模板需要哪些变量"，避免手工对齐。

**列出全部**（仅返回当前密钥有权限的 method 的模板）：`GET /api/v1/templates`

```json
{
  "success": true,
  "count": 1,
  "templates": [
    {
      "code": "order-paid",
      "name": "订单支付通知",
      "method": "SMS",
      "subject": null,
      "content": "您的订单${orderNo}已支付${amount}元",
      "variables": ["orderNo", "amount"],
      "variablesJson": { "orderNo": "", "amount": "" }
    }
  ]
}
```

**查单个**：`GET /api/v1/templates?code=order-paid`

```json
{ "success": true, "template": { "code": "order-paid", "...": "..." } }
```

不存在或无权限返回 **404**。`variablesJson` 是"填好值即可作为 `variables` 传给发送接口"的骨架。

---

## 8. 响应结构

### 8.1 成功（HTTP 200）

```json
{
  "success": true,
  "channelId": "cmr...",   // 实际发送所用渠道的内部 ID
  "method": "SMS",          // 分发方式
  "detail": "..."           // 服务商返回的原始信息（截断，便于排查）
}
```

### 8.2 失败

```json
{ "success": false, "error": "错误说明（中/英）", "detail": "服务商原始返回（可选）" }
```

`detail` 在容灾全失败（502）时会汇总各渠道的失败原因，便于逐个排查。

---

## 9. 错误码大全

| HTTP | 触发场景 | `error` 文案（示例） |
|------|----------|----------------------|
| 400 | 请求体不是合法 JSON | `请求体不是合法 JSON / invalid JSON body` |
| 400 | 用 `group` 但缺少 `content` | `缺少 content` |
| 400 | 既没给 `group` 也没给 `template` | `必须提供 group（分组编号）或 template（模板编号）` |
| 401 | 未带密钥 | `缺少 API 密钥 / missing API key` |
| 401 | 密钥无效或已停用 | `无效或已停用的密钥 / invalid or disabled key` |
| 403 | 生产密钥 IP 不在白名单 | `IP 不在白名单 / IP not allowed: <ip>` |
| 403 | 密钥无该分发方式权限 | `密钥无 <METHOD> 权限` |
| 404 | 模板不存在或已停用 | `模板不存在或已停用: <code>` |
| 404 | 分组不存在 | `分组不存在: <code>` |
| 403 | 密钥所属租户已暂停（多租户） | `租户已暂停 / tenant suspended` |
| 429 | 超出测试密钥每分钟限速 | `超出测试密钥限速（每分钟 N 次）/ rate limit exceeded (N/min)` |
| 429 | 租户月配额用尽 / 租户限速（多租户，带 `code`） | `本月发送额度已用完 …`（`code:"quota_exceeded"`）/ `超出租户限速 …`（`code:"rate_limited"`） |
| 502 | 分组内**全部**渠道均发送失败 | 视各渠道而定，`detail` 汇总原因 |

> 约定：`2xx` 且 `success:true` 才算受理成功；其余一律读取 `error` 处理。建议客户端对 **429/502** 做指数退避重试，对 **4xx（除 429）** 不重试（属配置/参数问题）。

---

## 10. 限速、IP 白名单与容灾

- **测试密钥限速**：每分钟调用数达上限后返回 **429**。上限在「API 管理」按密钥设置，未设则用系统默认值。
- **生产密钥 IP 白名单**：设置了可信 IP 时，仅这些 IP 的请求被接受，否则 **403**。
  IP 取自 `X-Forwarded-For` 的第一段（回落 `X-Real-IP`），**需部署在可信反向代理之后**才准确。
- **渠道级限速**：单个渠道可设"每分钟条数"，超出后该渠道被**自动跳过**，交给同组其他渠道。
- **容灾（自动换渠道）**：一个分组配多个渠道时，按策略（**轮询 / 调用最少**）排序后**逐个尝试**，
  某渠道失败或已达限速就跳到下一个，直到成功或全部失败。因此单个服务商临时故障不影响送达，
  且**成功即止，绝不重复发**。

---

## 11. 多语言 SDK 示例

> 下列示例统一以"按平台模板发送"为例（最推荐：文案集中在后台维护）。

### 11.1 curl —— 按分组发送（Webhook / 群机器人 / 邮件）

```bash
curl -X POST https://qwq-message.zeabur.app/api/v1/send \
  -H "Authorization: Bearer qwq_live_xxxxxxxx" \
  -H "Content-Type: application/json" \
  -d '{ "group": "ops-alert", "content": "服务器 CPU 超过 90%，请及时处理。" }'
```

### 11.2 curl —— 按分组发短信（服务商模板 + 变量）

```bash
curl -X POST https://qwq-message.zeabur.app/api/v1/send \
  -H "Authorization: Bearer qwq_live_xxxxxxxx" \
  -H "Content-Type: application/json" \
  -d '{
    "group": "sms-marketing",
    "to": "13800000000",
    "templateCode": "SMS_123456",
    "variables": { "code": "8888" }
  }'
```

### 11.3 curl —— 按平台模板发送（推荐）

```bash
curl -X POST https://qwq-message.zeabur.app/api/v1/send \
  -H "Authorization: Bearer qwq_live_xxxxxxxx" \
  -H "Content-Type: application/json" \
  -d '{
    "template": "order-paid",
    "to": "13800000000",
    "variables": { "orderNo": "SO20260101", "amount": "199.00" }
  }'
```

### 11.4 curl —— 发邮件（多个收件人，HTML 正文）

```bash
curl -X POST https://qwq-message.zeabur.app/api/v1/send \
  -H "Authorization: Bearer qwq_live_xxxxxxxx" \
  -H "Content-Type: application/json" \
  -d '{
    "group": "email-notice",
    "to": "a@example.com, b@example.com",
    "subject": "系统维护通知",
    "content": "<h3>今晚 22:00 维护</h3><p>预计 30 分钟。</p>"
  }'
```

### 11.5 Node.js（含错误处理与超时）

```js
async function notify() {
  const res = await fetch("https://qwq-message.zeabur.app/api/v1/send", {
    method: "POST",
    headers: {
      Authorization: "Bearer qwq_live_xxxxxxxx",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      template: "order-paid",
      to: "13800000000",
      variables: { orderNo: "SO20260101", amount: "199.00" },
    }),
    signal: AbortSignal.timeout(10000),
  });
  const data = await res.json();
  if (!res.ok || !data.success) {
    throw new Error(`发送失败[${res.status}]：${data.error}`);
  }
  return data; // { success, channelId, method, detail }
}
```

### 11.6 Python（requests）

```python
import requests

resp = requests.post(
    "https://qwq-message.zeabur.app/api/v1/send",
    headers={"Authorization": "Bearer qwq_live_xxxxxxxx"},
    json={
        "template": "order-paid",
        "to": "13800000000",
        "variables": {"orderNo": "SO20260101", "amount": "199.00"},
    },
    timeout=10,
)
data = resp.json()
if not (resp.ok and data.get("success")):
    raise RuntimeError(f"发送失败[{resp.status_code}]：{data.get('error')}")
```

### 11.7 PHP（cURL）

```php
$ch = curl_init("https://qwq-message.zeabur.app/api/v1/send");
curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_TIMEOUT => 10,
    CURLOPT_HTTPHEADER => [
        "Authorization: Bearer qwq_live_xxxxxxxx",
        "Content-Type: application/json",
    ],
    CURLOPT_POSTFIELDS => json_encode([
        "template" => "order-paid",
        "to" => "13800000000",
        "variables" => ["orderNo" => "SO20260101", "amount" => "199.00"],
    ]),
]);
$data = json_decode(curl_exec($ch), true);
$code = curl_getinfo($ch, CURLINFO_HTTP_CODE);
if ($code !== 200 || empty($data["success"])) {
    error_log("发送失败[$code]：" . ($data["error"] ?? ""));
}
```

### 11.8 Go（net/http）

```go
package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"time"
)

func notify() error {
	payload, _ := json.Marshal(map[string]any{
		"template":  "order-paid",
		"to":        "13800000000",
		"variables": map[string]string{"orderNo": "SO20260101", "amount": "199.00"},
	})
	req, _ := http.NewRequest("POST",
		"https://qwq-message.zeabur.app/api/v1/send", bytes.NewReader(payload))
	req.Header.Set("Authorization", "Bearer qwq_live_xxxxxxxx")
	req.Header.Set("Content-Type", "application/json")

	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	var data struct {
		Success bool   `json:"success"`
		Error   string `json:"error"`
	}
	json.NewDecoder(resp.Body).Decode(&data)
	if resp.StatusCode != 200 || !data.Success {
		return &SendError{Status: resp.StatusCode, Msg: data.Error}
	}
	return nil
}
```

---

## 12. 常见问题 FAQ

**Q：`group` 和 `template` 有什么区别？**
A：`group` 直接指定用哪组渠道、内容你自己传；`template` 用后台建好的模板（含正文和变量清单），
业务系统只传编号和变量，正文由平台统一维护，改文案不用改代码、不用重新发版。

**Q：短信的 `templateCode` 是什么？和平台"模板编号"什么关系？**
A：`templateCode` 是你在**短信服务商**（火山/阿里/腾讯）后台申请、审核通过的模板 ID；
平台"模板编号（template）"是本系统里的标识。二者无关。`variables` 的键要与服务商模板占位一致。

**Q：怎么确认发送结果？**
A：响应 `success:true` 即已受理/送达；失败看 `error`（和 `detail`）。后台「日志 → 最近调用记录」
可逐条查看，支持按分组筛选、导出 Excel。

**Q：一条请求会不会重复发送？**
A：不会。容灾是"前一个失败才试下一个"，成功即停止，绝不向多个渠道重复发。

**Q：能查某模板需要哪些变量吗？**
A：能。`GET /api/v1/templates?code=<编号>`，返回里的 `variables` 是变量名清单、
`variablesJson` 是可直接填值的骨架。

**Q：429 / 502 该怎么处理？**
A：都建议**指数退避重试**（如 1s、2s、4s）。429 是触发了测试密钥限速（可换生产密钥或调高上限）；
502 是该分组所有渠道都失败（检查渠道凭证/服务商状态，看 `detail`）。

**Q：火山短信报 `RE:0005 模板错误` 怎么办？**
A：这是火山返回的错误，按优先级排查三点：① `templateCode` 用的是不是**一级模板 `S1T_...`**（别用 S2T/S3T/数字ID，见上文 6.1 节）；
② 渠道**签名**和该模板绑定的签名是否**一字不差**；③ `variables` 键名是否和模板占位一致。多账号时还要确认模板绑的是**对应账号的分组**，别串号。

**Q：为什么"查询我的模板"返回的 ID 和火山控制台显示的不一样？**
A：火山一个模板有一级(S1T)/二级(S2T)/三级(S3T)/数字等多个 ID，控制台和接口展示的层级不同。**发送只认 S1T**，本平台查询已直接给你 S1T，照它用即可。

---

## 13. 兼容其他推送系统（Server酱 / PushPlus / Bark / 通用）

如果你的业务或告警系统**已经在用** Server酱、PushPlus、Bark 这类推送服务，**不用改代码**，
只要把它们的"推送地址 / token"换成本平台的兼容端点，消息就会进入本平台并按你配置的**分组**分发。

**核心约定**：这些系统通常只让你填一个 token，所以本平台的 token 统一用

```
<你的API密钥>~<分组编号>
```

例如 `qwq_live_abcd1234~sms-notice`。也可以在 URL 后加 `?group=<分组编号>` 覆盖。
消息的 `标题 + 正文` 会拼成 `content` 发到该分组（分组走短信就发短信，走群机器人就发群消息，以此类推）。

### 13.1 各系统怎么填

| 系统 | 地址 / 配置 | 标题字段 | 正文字段 |
|------|-------------|----------|----------|
| **Server酱** | 把 SendKey 设为 `你的密钥~分组编号`，请求地址 `https://<域名>/api/compat/serverchan/<密钥~分组编号>.send` | `title` | `desp` |
| **PushPlus** | 地址 `https://<域名>/api/compat/pushplus/send`，body 里 `token` = `你的密钥~分组编号` | `title` | `content` |
| **Bark** | `https://<域名>/api/compat/bark/<密钥~分组编号>/<标题>/<正文>`，或只填 key 用 JSON `{title,body}` | `title` | `body` |
| **通用** | `https://<域名>/api/compat/generic/<密钥~分组编号>`，JSON/表单/query 皆可 | `title` | `content`/`body`/`text`/`message` |

> 在后台「API 管理」页有一张「兼容接入」卡片，直接给出你专属域名的四个地址模板，复制即用。

### 13.2 示例

```bash
# Server酱 风格
curl "https://qwq-message.zeabur.app/api/compat/serverchan/qwq_live_xxx~ops-alert.send" \
  -d "title=服务器告警" -d "desp=CPU 使用率 92%"

# PushPlus 风格
curl -X POST "https://qwq-message.zeabur.app/api/compat/pushplus/send" \
  -H "Content-Type: application/json" \
  -d '{"token":"qwq_live_xxx~ops-alert","title":"服务器告警","content":"CPU 92%"}'

# Bark 风格（路径式）
curl "https://qwq-message.zeabur.app/api/compat/bark/qwq_live_xxx~ops-alert/服务器告警/CPU%2092%25"

# 通用
curl -X POST "https://qwq-message.zeabur.app/api/compat/generic/qwq_live_xxx~ops-alert" \
  -H "Content-Type: application/json" -d '{"title":"服务器告警","content":"CPU 92%"}'
```

### 13.3 返回格式

各端点**按对应系统的原生格式**返回，方便原客户端识别成功/失败：

- Server酱：成功 `{"code":0,"message":"","data":{...}}`，失败 `{"code":<非0>,"message":"..."}`
- PushPlus：成功 `{"code":200,"msg":"请求成功"}`，失败 `{"code":<非200>,"msg":"..."}`
- Bark：成功 `{"code":200,"message":"success"}`
- 通用：成功 `{"success":true}`，失败 `{"success":false,"error":"..."}`

> 认证、IP 白名单、限速、方式权限、容灾等规则与主接口一致：token 里的密钥无效返回 401、
> 生产密钥非白名单 IP 返回 403、分组不存在返回 404、全部渠道失败返回 502。

---

## 14. IAM 子账号管理 API（外部平台）

让外部平台通过 API **创建 / 删除 / 修改 / 停用 / 启用** IAM 子账号，并可在创建时**预绑 qwq-sso**。

> **身份权威**：子账号始终由本平台（qwq）创建与管理；qwq-sso 只是可选的登录绑定方式，
> **绝不会单方创建或发放账号**。

### 14.1 鉴权（高权限）

这些接口需要一枚**开启了「可管理 IAM」的密钥**：在后台「API 管理 → 新建密钥」里勾选
**「允许用此密钥管理 IAM 子账号」**（仅 OWNER/ADMIN 可勾）。用法同主接口，请求头：

```
Authorization: Bearer <该密钥>
```

通过该密钥创建的子账号，归属于**密钥属主**（即勾选时的那个 OWNER/ADMIN）。无此权限的密钥调用返回 **403**。

### 14.2 接口

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/v1/iam` | 列出本密钥属主下的所有子账号 |
| POST | `/api/v1/iam` | 创建子账号 |
| GET | `/api/v1/iam/:id` | 查看某子账号 |
| PATCH | `/api/v1/iam/:id` | 修改（含**停用/启用**） |
| DELETE | `/api/v1/iam/:id` | 删除子账号 |

### 14.3 创建 `POST /api/v1/iam`

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `username` | string | 是 | 登录名，全局唯一，≥2 字符 |
| `password` | string | 否 | 登录密码，≥6 位。**留空则自动生成**，并在返回里给出一次 |
| `email` | string | 否 | 邮箱，缺省自动生成 `iam_<用户名>@local` |
| `displayName` | string | 否 | 显示名，缺省同用户名 |
| `features` | string[] | 否 | 可访问功能：`channels`/`templates`/`test`/`apiKeys`/`logs` |
| `methods` | string[] | 否 | 可管理的分发方式：`WEBHOOK`/`SMS`/`EMAIL`/`WECHAT_MP`/`FEISHU`/`DINGTALK`/`WECOM` |
| `ssoSubject` | string | 否 | **预绑 qwq-sso**：填该用户的 qwq-sso 身份标识(sub)，建好即可用 qwq-sso 登录 |

成功 **201**：

```json
{
  "success": true,
  "account": {
    "id": "cmv...", "username": "ext_user1", "displayName": "外部用户1",
    "email": "iam_ext_user1@local", "status": "ACTIVE", "enabled": true,
    "features": ["logs","test"], "methods": ["SMS"],
    "ssoBound": true, "ssoSubject": "sso-sub-abc", "createdAt": "2026-..."
  },
  "password": "wf2JfyTgemfB"   // 仅当未传 password、由系统自动生成时返回，请当场保存
}
```

### 14.4 修改 `PATCH /api/v1/iam/:id`

按需传字段（都可选）：`displayName`、`password`（重置）、`features`、`methods`、
`enabled`（`true`=启用 / `false`=停用）、`ssoSubject`（字符串=绑定/换绑；`null` 或空串=解绑）。

```bash
# 停用
curl -X PATCH https://qwq-message.zeabur.app/api/v1/iam/<id> \
  -H "Authorization: Bearer <IAM管理密钥>" -H "Content-Type: application/json" \
  -d '{"enabled": false}'

# 启用 + 调整权限 + 换绑 SSO
curl -X PATCH https://qwq-message.zeabur.app/api/v1/iam/<id> \
  -H "Authorization: Bearer <IAM管理密钥>" -H "Content-Type: application/json" \
  -d '{"enabled": true, "features": ["channels","logs"], "ssoSubject": "new-sub"}'
```

### 14.5 删除 `DELETE /api/v1/iam/:id`

```bash
curl -X DELETE https://qwq-message.zeabur.app/api/v1/iam/<id> \
  -H "Authorization: Bearer <IAM管理密钥>"
# → {"success": true, "deleted": "<id>"}
```

### 14.6 创建示例

```bash
curl -X POST https://qwq-message.zeabur.app/api/v1/iam \
  -H "Authorization: Bearer <IAM管理密钥>" \
  -H "Content-Type: application/json" \
  -d '{
    "username": "ext_user1",
    "displayName": "外部用户1",
    "features": ["logs","test"],
    "methods": ["SMS"],
    "ssoSubject": "sso-sub-abc"
  }'
```

### 14.7 错误码

| HTTP | 场景 |
|------|------|
| 400 | 请求体非法 JSON / 用户名 < 2 / 密码 < 6 |
| 401 | 密钥缺失或无效 |
| 403 | 密钥未开启「可管理 IAM」，或属主不是 OWNER/ADMIN |
| 404 | 子账号不存在（或不属于该密钥属主） |
| 409 | 用户名已存在 / 该 qwq-sso 身份已被别的账号绑定 |

---

## 15. 外部平台连接（一键连接 / 发现）

供部署平台等外部系统「从已有实例导入」qwq-courier 作为通知渠道：用户在外部平台点一下，
到本实例登录批准，外部平台即拿到一枚**受限密钥**，无需手动复制密钥、手填分组/模板编号。

### 15.1 发现文档 `GET /.well-known/qwq-courier.json`（公开、无鉴权）

```json
{
  "product": "qwq-courier",
  "version": "1.0.0",
  "apiBase": "https://<本实例>/api/v1",
  "connect": {
    "authorizeUrl": "https://<本实例>/connect/authorize",
    "tokenUrl": "https://<本实例>/api/v1/connect/token",
    "scopes": ["send", "templates:read", "groups:read"]
  },
  "methods": ["WEBHOOK","SMS","EMAIL","WECHAT_MP","FEISHU","DINGTALK","WECOM"],
  "tenancy": "isolated",
  "tenants": { "apiBase": "https://<本实例>/api/v1/tenants", "auth": "bearer:allowIam-instance-key" }
}
```

不返回任何分组/模板/用户/渠道配置。`Cache-Control: max-age=300`。

**多租户契约（外部平台按工作区开通用）**：

- `tenancy: "isolated"` 表示本实例**已强制执行租户隔离**；**缺少该字段 = 旧版、未隔离**，外部平台不应在其上为多个工作区开通租户
  （例：StackEnigma 只在看到 `"isolated"` 时才按工作区开通）。`tenants.apiBase` 为租户管理 API 根地址。
- 在 `isolated` 实例上，外部平台用**一枚实例级 allowIam 密钥**即可完成全部开通，无需人工进后台（详见 [§17](#17-多租户--源站模式租户管理-api)）：
  1. 建租户：`POST /api/v1/tenants`（`externalRef` 建议 `<平台>:<工作区id>`，重复返回 409 并回带已有租户，可幂等）；
  2. 签发 / 吊销 / 轮换该租户的发送密钥：`POST /api/v1/tenants/:id/keys`、`DELETE …/keys/:keyId`、`POST …/keys/:keyId/rotate`；
  3. 增删改该租户的分组 / 渠道 / 模板：`…/groups`、`…/channels`、`…/templates`；
  4. 读该租户的调用日志、用量与配额：`…/logs`、`…/usage`、`…/quota`；
  5. 工作区用自己的租户密钥调 `POST /api/v1/send`：`group` / `template` **只在该密钥所属租户内解析**，
     别的租户的同名编号互不可见（不存在即 404）。`GET /api/v1/whoami` 返回 `tenant:{id,name,externalRef,status}` 可供自检。

### 15.2 只读接口（Bearer 密钥，同主接口鉴权）

| 接口 | 返回 |
|------|------|
| `GET /api/v1/groups` | 当前密钥**有权限 method** 下、已启用的分组：`{code,name,method,strategy}`（不含渠道凭证） |
| `GET /api/v1/whoami` | 当前密钥信息：`{id,name,type,scopeType,scopes,prefix,createdAt,source,allowIam}` + `tenant:{id,name,externalRef,status}` + `instance.version` |

### 15.3 一键连接（OAuth 2.0 授权码 + PKCE）

**① 授权页** `GET /connect/authorize`，参数：`client_name`、`redirect_uri`、`state`、
`code_challenge`、`code_challenge_method=S256`、`scope`。

- 未登录先走本实例登录（含 qwq-sso），登录后回到授权页。
- 用户看到：申请方、回跳域名、申请权限；**勾选允许的分发方式**、填密钥名称后批准。
  只有 OWNER/ADMIN 或有「API 管理」权限的子账号能批准。
- `redirect_uri` 必须 https（`localhost`/`127.0.0.1` 例外），不带 `#`，换码时须完全一致。
- 批准 → `302 redirect_uri?code=…&state=…`（码随机、只存 sha256、**5 分钟单次有效**）；
  拒绝 → `redirect_uri?error=access_denied&state=…`；参数非法 → 错误页，**绝不回跳**。

**② 换取密钥** `POST /api/v1/connect/token`（JSON 或表单）：

```bash
curl -X POST https://<本实例>/api/v1/connect/token \
  -H "Content-Type: application/json" \
  -d '{"grant_type":"authorization_code","code":"<授权码>","redirect_uri":"https://你的平台/cb","code_verifier":"<PKCE verifier>"}'
# → {"api_key":"qwq_live_…","key_id":"…","scopes":["WEBHOOK"],"api_base":"https://<本实例>/api/v1"}
```

校验失败（码不存在/过期/已用、redirect_uri 不符、PKCE 不符）一律 `400 {"error":"invalid_grant"}`，
且该码立即作废。成功会签发一枚**生产·受限(SCOPED)** 密钥（scopes = 所选方式、`allowIam=false`），
明文只在此返回一次。

**③ 撤销** `POST /api/v1/connect/revoke`（Bearer 该密钥本身）→ `{"success":true}`，停用该密钥。
后台「API 管理」能看到这些密钥并标注来源「外部平台连接：<client_name>」，可随时停用。

> 授权与换取接口均有每 IP 限速。以上接口不改变 `/api/v1/send`、`/templates`、`/compat/*`、`/iam` 的行为。

---

## 16. 传真（Fax）收发

传真是**独立于文本通知**的一类能力：发的是文档（PDF/图片），不是 `content` 文本，所以**不走 `/api/v1/send`**，用专门的 `/api/v1/fax/*`。配置方式与其它渠道一致——在后台「渠道配置」里建一个**「传真」方式**的分组，再加传真渠道（服务商）。

> ⚠️ 别和文本通知搞混：`content`/`template` 那套是给短信/邮件/Webhook 的；传真只认**文档** + **接收号码**。

### 16.1 发传真 `POST /api/v1/fax/send`（Bearer 密钥，需 FAX 权限）

两种提交方式任选其一：

**A. JSON** —— 文档用可公开访问的 URL 或 base64：

```bash
curl -X POST https://<本实例>/api/v1/fax/send \
  -H "Authorization: Bearer qwq_live_xxx" -H "Content-Type: application/json" \
  -d '{"group":"<传真分组编号>","to":"+8610XXXXXXXX","documentUrl":"https://example.com/a.pdf"}'
# 或用 base64：{"group":"...","to":"...","documentBase64":"<base64>","contentType":"application/pdf"}
```

**B. multipart/form-data** —— 直接上传文件：

```bash
curl -X POST https://<本实例>/api/v1/fax/send \
  -H "Authorization: Bearer qwq_live_xxx" \
  -F group=<传真分组编号> -F to=+8610XXXXXXXX -F file=@/path/to/doc.pdf
```

| 参数 | 必填 | 说明 |
|------|------|------|
| `group` | 二选一 | 传真分组编号；或用 `channel` 指定某个具体渠道 id |
| `channel` | 二选一 | 指定渠道 id（优先于 `group`） |
| `to` | 是 | 接收传真号码 |
| `from` | 否 | 主叫号码（不填用渠道配置里的 From） |
| `documentUrl` / `documentBase64` / `file` | 是（三选一） | 要发送的文档 |

成功：`{"success":true,"jobId":"...","providerJobId":"...","status":"QUEUED|DELIVERED","detail":"..."}`。
传真是**异步**的：`status` 初始常是 `QUEUED/SENDING`，最终状态由服务商回调（见下）回填到同一条记录。

### 16.2 接收传真（入站 webhook）`POST /api/fax/inbound/<渠道id>`

在传真服务商后台把入站回调地址填成这个 URL。本平台按**该渠道驱动各自的签名方案验签**（如 HMAC），**验签不过一律拒绝**，不处理未验证的入站。验签通过后：
- **收到新传真** → 落盘媒体 + 建一条 `INBOUND / RECEIVED` 记录；
- **状态回调** → 按 `providerJobId` 回填对应出站任务的状态。

### 16.3 下载传真文档 `GET /api/v1/fax/<jobId>/media`

鉴权：后台会话用户（有 FAX 权限）或带 FAX 权限的 Bearer 密钥。返回文档原始字节（`Content-Type` 按存储类型）。媒体文件存在服务器 `COMM_MEDIA_DIR`（部署时应指向持久卷），不入数据库。

### 16.4 内置传真服务商

| provider | 用途 | 收 | 发 | 备注 |
|----------|------|----|----|------|
| `MOCK_FAX` | 自测 | ✅ | ✅ | 不连真实服务商，发送即「已送达」；入站用 HMAC-SHA256（`x-mock-signature` 头）验签。先拿它跑通流程 |
| `TELNYX_FAX` | 参考适配器 | ⚠️ | ✅ | 发送按 Telnyx `/v2/faxes` 编写（需 `media_url` 可公开访问）；入站 Ed25519 验签尚未内置，默认拒绝。**接入前须对官方 API 文档逐条复核** |

> 想接别的传真服务商？实现 `src/lib/comm/types.ts` 的 `CommDriver`（`sendFax`/`verifyFaxWebhook`/`parseFaxInbound`），在 `src/lib/comm/registry.ts` 注册即可。详见 `docs/comms-hub-design.md`。

---

## 17. 多租户 / 源站模式（租户管理 API）

一个 QWQCourier 实例可以作为**上游「源站」**同时服务多个工作区（例：部署平台为每个工作区开通一个租户，
类似 AI 网关的源站）。每个租户的**分组、渠道、模板、文件夹、API 密钥、调用日志、传真、通话、操作记录**
彼此完全隔离；**分组/模板编号在租户内唯一**（不同租户可以都有 `alerts` 分组）。

- **默认租户**（id = `default`）：实例拥有者所在租户。单租户部署时一切数据都在它里面，行为与旧版完全一致；
  旧库升级后既有数据自动归入默认租户。
- **实例管理员** = 默认租户里的 OWNER/ADMIN：可在后台「租户管理」查看全部租户、切换进任一租户操作、暂停/恢复；
  也只有他们能改「系统设置」、做数据迁移。
- **租户内账号**：租户管理员（role=`ADMIN`）可管理本租户的一切（含本租户的 IAM 子账号与密钥），
  子账号（role=`IAM`）按勾选的功能/方式受限；二者都**只能看到本租户**。
- **租户限制**：`methods`（允许的分发方式）、`features`（后台可见功能）、`monthlySendQuota`（月成功发送上限）、
  `rateLimitPerMin`（租户级每分钟请求数）、`status`（`SUSPENDED` 时该租户所有密钥返回 403、账号无法登录）。
- 业务接口（`/send`、`/templates`、`/groups`、`/whoami`、兼容端点、传真、语音、一键连接签发的密钥）一律**按密钥所属租户**
  解析编号与过滤数据；`/whoami` 额外返回 `tenant:{id,name,externalRef,status}`。

### 17.1 鉴权

使用**实例级高权限密钥**：在**默认租户**里由实例管理员签发、勾选「允许管理 IAM」（`allowIam`）的密钥，
即 §14 的 IAM 管理密钥。**租户内部签发的密钥即使开了 allowIam，也只能管本租户的 IAM，不能调用本节接口（403）。**

```
Authorization: Bearer <实例级 IAM 管理密钥>
```

路径里的 `:id` 可以是租户 id，**也可以是 URL 编码后的 `externalRef`**（如 `stackenigma%3Aws_123`），
外部平台只需记住自己的工作区引用即可。所有响应形如 `{"success":true, ...}` / `{"success":false,"error":"..."}`。

### 17.2 接口一览

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/v1/tenants[?externalRef=&status=&usage=1]` | 列出租户；`usage=1` 时每个租户附 `usage:{usedThisMonth,remaining,exhausted}`（一次拉全部工作区） |
| POST | `/api/v1/tenants` | 创建租户（`externalRef` 重复 → 409，并在 `tenant` 字段回带已存在的租户，便于幂等） |
| GET / PATCH / DELETE | `/api/v1/tenants/:id` | 查看 / 修改（含 `status` 暂停恢复）/ 删除（**连同全部数据**；默认租户不可删、不可暂停） |
| GET | `/api/v1/tenants/:id/quota` | **配额与当期用量（推荐定时拉取）**，见 17.6 |
| GET | `/api/v1/tenants/:id/usage[?from=&to=&source=]` | 用量汇总（计费），见 17.7 |
| GET | `/api/v1/tenants/:id/logs[?from=&to=&method=&status=&source=&group=&template=&apiKeyId=&limit=&cursor=]` | 调用日志（分页） |
| GET / POST | `/api/v1/tenants/:id/keys` | 列出（不含明文）/ 签发密钥（明文只返回一次） |
| GET / PATCH / DELETE | `/api/v1/tenants/:id/keys/:keyId` | 查看 / 修改 / 吊销 |
| POST | `/api/v1/tenants/:id/keys/:keyId/rotate` | 轮换（旧明文立即失效，新明文只返回一次） |
| GET / POST | `/api/v1/tenants/:id/groups[?method=]` | 分组 |
| GET / PATCH / DELETE | `/api/v1/tenants/:id/groups/:groupId` | `:groupId` 可为 id 或编号；删分组会连带删其渠道 |
| GET / POST | `/api/v1/tenants/:id/channels[?group=]` | 渠道（凭证加密存储，**绝不回显明文**） |
| GET / PATCH / DELETE | `/api/v1/tenants/:id/channels/:channelId` | |
| GET / POST | `/api/v1/tenants/:id/templates[?method=]` | 模板 |
| GET / PATCH / DELETE | `/api/v1/tenants/:id/templates/:templateId` | `:templateId` 可为 id 或编号 |
| GET / POST | `/api/v1/tenants/:id/users` | 租户后台账号（`role`: `ADMIN` 租户管理员 / `IAM` 子账号；可预绑 qwq-sso） |
| GET / PATCH / DELETE | `/api/v1/tenants/:id/users/:userId` | 字段同 §14.4，另可改 `role` |

### 17.3 租户字段

| 字段 | 类型 | 说明 |
|------|------|------|
| `name` | string | 必填（创建时），≤120 |
| `externalRef` | string \| null | 外部引用，全局唯一，如 `stackenigma:<workspaceId>` |
| `methods` | string[] | 允许的分发方式；`[]` = 不限 |
| `features` | string[] | 租户内账号可见的后台功能（`channels`/`templates`/`fax`/`voice`/`test`/`apiKeys`/`logs`）；`[]` = 不限 |
| `monthlySendQuota` | int \| null | 每自然月（UTC）**API 来源成功发送**条数上限；`null` = 不限。超出后 `/send` 与兼容端点返回 **429** `code:"quota_exceeded"` |
| `rateLimitPerMin` | int \| null | 租户级每分钟请求数（所有密钥合计）；超出返回 **429** `code:"rate_limited"` |
| `status` | `ACTIVE` \| `SUSPENDED` | 暂停后：该租户密钥一律 403 `租户已暂停 / tenant suspended`，账号无法登录 |
| `note` | string \| null | 备注 |

### 17.4 一次完整开通示例

```bash
BASE=https://<本实例>/api/v1
ADMIN="Authorization: Bearer <实例级IAM管理密钥>"

# ① 创建租户（workspace）
curl -X POST $BASE/tenants -H "$ADMIN" -H "Content-Type: application/json" \
  -d '{"name":"Acme 工作区","externalRef":"stackenigma:ws_123","methods":["WEBHOOK","EMAIL"],"monthlySendQuota":10000}'
# → 201 {"success":true,"tenant":{"id":"cm…","externalRef":"stackenigma:ws_123",…}}

T=stackenigma%3Aws_123   # 之后都可以直接用 externalRef

# ② 分组 + 渠道（机密字段加密入库；响应只给 secrets.{字段}=是否已配置）
curl -X POST $BASE/tenants/$T/groups -H "$ADMIN" -H "Content-Type: application/json" \
  -d '{"method":"WEBHOOK","code":"alerts","name":"告警"}'
curl -X POST $BASE/tenants/$T/channels -H "$ADMIN" -H "Content-Type: application/json" \
  -d '{"group":"alerts","provider":"WEBHOOK","name":"主 Hook","config":{"url":"https://hooks.example.com/x","secret":"s3cr3t"}}'
# → {"channel":{…,"config":{"url":"https://hooks.example.com/x"},"secrets":{"secret":true}}}

# ③ 模板（变量自动从正文 {{x}} / ${x} 解析）
curl -X POST $BASE/tenants/$T/templates -H "$ADMIN" -H "Content-Type: application/json" \
  -d '{"code":"welcome","name":"欢迎","method":"WEBHOOK","group":"alerts","content":"你好 {{name}}"}'

# ④ 签发发送密钥（明文只出现这一次）
curl -X POST $BASE/tenants/$T/keys -H "$ADMIN" -H "Content-Type: application/json" \
  -d '{"name":"workspace send","type":"PRODUCTION","scopes":["WEBHOOK"]}'
# → 201 {"key":{"id":"…","prefix":"qwq_live_ab12…",…},"apiKey":"qwq_live_…"}

# ⑤ 工作区用自己的密钥发送（编号在租户内解析，和别的租户的同名分组互不影响）
curl -X POST $BASE/send -H "Authorization: Bearer qwq_live_…" -H "Content-Type: application/json" \
  -d '{"template":"welcome","variables":{"name":"Alice"}}'
```

### 17.5 各资源字段要点

- **密钥** `POST …/keys`：`name`（必填）、`type`（`TEST`/`PRODUCTION`，默认 PRODUCTION）、`scopes`（分发方式数组；
  省略时：租户限了方式则自动 = 租户方式，否则全权限 FULL；给了则与租户方式取交集）、`allowedIps`、`rateLimitPerMin`（仅 TEST）、
  `allowIam`（允许该密钥用 §14 管理**本租户**子账号）、`source`（来源标注）。`PATCH` 可改以上任一项与 `enabled`。
- **分组**：`method`（须在租户允许范围内）、`code`（`[A-Za-z0-9_.:-]`，≤64，租户内唯一，冲突 409）、`name`、`strategy`（`ROUND_ROBIN`/`LEAST_USED`）、`enabled`。
- **渠道**：`group`（分组编号或 id）、`provider`（须属于分组方式）、`name`、`config`（字段同后台表单，必填项缺失 400）、`weight`、`rateLimitPerMin`、`enabled`。
  `PATCH config` 为**合并更新**：传了的键覆盖、传 `""`/`null` 清除、没传的（含机密）保留。
- **模板**：`code`、`name`、`method`、`group`（可选；须与方式一致）、`content`、`subject`、`signName`、`providerTemplateId`、`enabled`。
- **账号**：同 §14.3，另有 `role`（`ADMIN`/`IAM`，默认 IAM）。**默认租户只允许 `IAM`**——默认租户的 ADMIN 即实例管理员，不能经 API 铸造。
  用户名/邮箱全局唯一（登录不区分租户），建议加工作区前缀。

### 17.6 配额与当期用量 `GET /api/v1/tenants/:id/quota`

为外部平台「拉取配额/状态并展示、预警」设计：一次请求拿到**限制 + 本期已用/剩余 + 按方式拆分 + 暂停状态 + 上游配额**。

```json
{
  "success": true,
  "quota": {
    "tenantId": "cm…",
    "status": "ACTIVE",
    "suspended": false,
    "period": { "start": "2026-12-01T00:00:00.000Z", "end": "2027-01-01T00:00:00.000Z" },
    "limits": { "monthlySendQuota": 10000, "rateLimitPerMin": 600, "methods": ["WEBHOOK","EMAIL"], "features": null },
    "sends": {
      "used": 8123, "remaining": 1877, "exhausted": false, "usedPct": 81.2,
      "byMethod": { "WEBHOOK": { "success": 8000, "failed": 12, "other": 0 }, "EMAIL": { "success": 123, "failed": 0, "other": 0 } }
    },
    "rate": { "lastMinute": 37, "limit": 600 },
    "channels": {
      "total": 3, "enabled": 3,
      "upstreamQuota": [
        { "channelId": "…", "name": "阿里云短信", "provider": "ALIYUN", "groupCode": "sms", "enabled": true, "…上游配额快照字段…": "…" }
      ]
    }
  }
}
```

- `period` 为当前自然月（UTC）；`used` 只计 **API 来源、成功** 的发送（失败与后台测试不计），与配额拦截口径一致。
- `methods`/`features` 为 `null` 表示不限。`remaining`/`usedPct` 在未设配额时为 `null`。
- `channels.upstreamQuota`：**上游服务商自身的配额/余额快照**（渠道侧记录了这类数据时才有条目，没有时为空数组）。
  字段原样透出渠道上名称含 `quota` 的快照字段，便于源站把上游额度情况一起拉下来展示。
- 批量拉取全部工作区：`GET /api/v1/tenants?usage=1`（每个租户附 `usage:{usedThisMonth,remaining,exhausted}`）。

### 17.7 用量汇总 `GET /api/v1/tenants/:id/usage`

区间默认**本月（UTC）至今**，最长 93 天；`source` 可选 `API`/`TEST`。返回：

- `messages.total/success`、`messages.byMethodStatus[{method,status,count}]`、`messages.daily[{date,method,status,count}]`
  （每条调用日志 = 一次渠道尝试；容灾换渠道时一次请求可能产生多条 `FAILED` + 一条 `SUCCESS`，计费建议按 `SUCCESS`）
- `fax[{direction,status,count}]`、`voice.calls[…]` 与 `voice.totalDurationSec`
- `quota`（兼容字段）与 `current`（同 17.6 的完整内容）

### 17.8 调用日志 `GET /api/v1/tenants/:id/logs`

按时间倒序，`limit` ≤ 500（默认 100）；返回 `nextCursor`，下一页带 `cursor=<nextCursor>`。
每条：`id, createdAt, method, status, source, groupCode, templateCode, channelId, apiKeyId, latencyMs, errorMsg, requestIp`。

### 17.9 错误码

| HTTP | 场景 |
|------|------|
| 400 | 字段非法（方式/编号格式/配置字段/缺必填配置）；删除或暂停默认租户 |
| 401 | 密钥缺失或无效 |
| 403 | 密钥未开 allowIam / 不是默认租户的实例级密钥 / 属主非实例管理员；方式不在租户允许范围 |
| 404 | 租户 / 分组 / 渠道 / 模板 / 密钥 / 账号不存在（或不属于该租户） |
| 409 | `externalRef` / 分组编号 / 模板编号 / 用户名已存在 |
| 429 | （业务接口）`quota_exceeded` 月配额用尽 / `rate_limited` 租户限速 |

> 兼容性：§1–§16 的接口与返回格式不变；单租户部署无需任何改动。§14 的 IAM 接口现在按**密钥所属租户**管理：
> 默认租户沿用「属主名下的子账号」语义，其他租户按租户管理（该租户内的子账号都可管）。

---

## 附录 A：qwq-sso 单点登录（管理员）

> 此附录面向**部署本平台的管理员**，与上面的"业务发送 API"无关——它讲的是让团队成员用
> qwq-sso 账号登录本平台后台。终端业务系统对接发送**不需要**读这一节。

本平台后台登录支持 **qwq-sso（OIDC 授权码流程）**。配置在后台「**系统设置**」：

| 字段 | 说明 |
|------|------|
| 应用访问地址 | 你的公开域名（拼回调地址用，须准确，不带末尾斜杠） |
| SSO 服务地址 | qwq-sso 的地址，如 `https://qwqsso.zeabur.app` |
| Client ID / Client Secret | 在 qwq-sso「应用管理」建应用后获得 |

**回调地址**（务必加入 qwq-sso 应用的 `callback_url` 白名单，且完全一致）：

```
https://<你的域名>/api/auth/sso/callback
```

**登录模式：先绑定，再登录。**

- 团队成员**首次**用 qwq-sso 登录时，若该 SSO 身份尚未绑定平台账号，会被**引导到绑定页**，
  用平台账号密码登录一次即完成绑定；之后即可一键 qwq-sso 登录。
- 也可先用平台账号登录，在「用户设置 → qwq-sso」里主动绑定。
- 管理员可在「系统设置 → qwq-sso 绑定管理」查看/解绑所有账号的 SSO 绑定（用于清理错绑）。

**排错**：登录失败会带细分错误码回登录页，常见：

| 错误码 | 含义 | 处理 |
|--------|------|------|
| `sso_token_401` | 换 token 时 qwq-sso 返回 401 | **Client ID / Client Secret 填错**，去系统设置重填 |
| `sso_token_400` | 换 token 返回 400（`invalid_grant`） | 回调地址与注册的 `callback_url` 不一致，或授权码过期 |
| `sso_userinfo_401` | 取用户信息 401 | access_token 失效，重试；持续则检查 qwq-sso 侧配置 |
| `sso_badstate` / `sso_nostate` | 防 CSRF 的 state 校验失败 | 多为跨站 cookie 未回传，检查域名/HTTPS |
| `sso_nocfg` | 未配置 SSO | 系统设置里补全三项配置 |

---

_本文档随代码维护；如与实际行为不一致，以后台「API 管理 / 系统设置」页面提示与实际响应为准。_
