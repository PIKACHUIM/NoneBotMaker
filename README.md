<div align="center">
  <img src="./assets/branding/nonebotmaker-logo.svg" width="112" height="112" alt="NoneBotMaker" />

  <h1>NoneBotMaker</h1>

  <p><em>跨平台聊天机器人 Serverless 管理台与 AI 对话服务</em></p>

  <p>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-3DA639" alt="License" /></a>
    <img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflare&logoColor=white" alt="Cloudflare Workers" />
    <img src="https://img.shields.io/badge/EdgeOne-ready-0052D9" alt="EdgeOne" />
    <img src="https://img.shields.io/badge/ESA-ready-FF6A00" alt="阿里云 ESA" />
  </p>

  <p>
    <a href="https://cfnbot.opkg.cn/">在线文档</a> ·
    <a href="./README.en.md">English</a> ·
    <a href="https://github.com/PIKACHUIM/NoneBotMaker">GitHub</a>
  </p>

  <p>
    <a href="#项目简介">项目简介</a> ·
    <a href="#功能一览">功能</a> ·
    <a href="#支持的聊天平台">平台</a> ·
    <a href="#工作流">工作流</a> ·
    <a href="#快速开始">快速开始</a> ·
    <a href="#配置项">配置</a> ·
    <a href="#目录结构">目录</a> ·
    <a href="#注意事项">注意事项</a> ·
    <a href="#开源许可">许可</a>
  </p>
</div>

## 项目简介

NoneBotMaker 是一个用 TypeScript 编写的聊天机器人控制面：在一个管理台里配置平台账号、群聊/私聊策略、AI 供应商与工具权限，然后把同一套服务部署到 Cloudflare Workers、EdgeOne 或阿里云 ESA。

管理台按四组组织能力：

- **运行平台**：平台账号、接入模式、群聊管理、会话管理、定时任务、命令管理、对话日志；
- **接口管理**：模型接口、模型价格、费用策略；
- **策略管理**：身份策略、对话策略、语音策略、记忆策略；
- **能力管理**：可用技能、MCP（模型协议）、约束规则、调用工具、扩展插件。

前端使用 React 与 Ant Design，服务端共用 Hono 应用；持久化交由各平台存储适配器（D1/KV、EdgeOne Blob/KV、ESA KV）完成。所有聊天记录、账号凭据与配置都保存在你部署的账号下。

> 本项目是 Serverless 上的 TypeScript 服务，不是 Python NoneBot、Koishi 或 NapCat 的运行时。它通过各平台官方 Webhook/API 接入，不能直接加载任意 Python/Node 插件、driver/adapter 或本地 shell、文件系统工具。

## 功能一览

| 模块 | 能力 |
| --- | --- |
| **运行总览** | 服务状态、账号与会话概况、平台接入状态 |
| **平台账号** | 20+ 平台的凭据与回调配置、协议参数、启停状态 |
| **会话策略** | 群聊/私聊分别绑定模型、工具、人设、预算与上下文；白名单与预留模式 |
| **AI 对话** | 兼容 OpenAI 的 API、流式响应、多轮工具调用、上下文与记忆 |
| **人设与提示词** | 身份策略、对话策略、角色卡、系统规则、记忆与 Skills/Rules 分层组装 |
| **工具与审批** | 消息、媒体、图片/视频生成、TTS、搜索等内置工具；MCP 工具受 allowlist 与 owner 审批控制，待审批调用可先改参数再批准 |
| **运行管理** | 定时任务、计划唤醒、命令管理、对话日志、日志保留、素材与语音库 |
| **成本控制** | 模型单价预置与费用策略；未登记单价的文本模型按默认 $3 输入 / $15 输出每百万 token 计费 |
| **多平台存储** | Cloudflare D1/KV/DO、EdgeOne Blob/KV 与 ESA KV；缺少 binding 时明确报错 |

<details>
<summary><strong>对话运行时要点</strong>（点击展开）</summary>

- 平台入口先把 Webhook 或长连接消息归一化为统一消息，再解析账号、群聊/私聊策略与权限。
- 上下文按身份策略、系统规则、角色卡、记忆、Skills/Rules 分层装配，最后才调用模型。
- 模型返回的工具调用会经过 allowlist、会话范围与 owner 审批；审批前可修改参数。
- 消息通道默认使用 Durable Object，可在后台切换到 Queue；Cron 每分钟领取到期的消息与视频轮询任务作为保底。
- 持久化必须由平台 binding 提供；缺失时直接报错，不用进程内状态冒充存储。

</details>

## 支持的聊天平台

| 平台 | 接入方式 | 回调地址 | 说明 |
| --- | --- | --- | --- |
| QQ 官方机器人 | Webhook / Cloudflare WebSocket Gateway | `/webhook/qq` | 使用 QQ 开放平台 AppID 与 AppSecret |
| OneBot v11 | HTTP 上报 + HTTP API | `/webhook/onebot` | 可接 NapCat、go-cqhttp、Koishi、Red、Mirai OneBot 插件；可选 HMAC-SHA1 上报签名 |
| Telegram | Bot API Webhook | `/webhook/telegram` | 使用 `setWebhook` 的 `secret_token` 校验回调 |
| 飞书 / Lark | 事件订阅 v2 | `/webhook/feishu` | 支持明文或 Encrypt Key 加密事件；回复文本、图片与文件 |
| 钉钉机器人 | 企业内部机器人回调 | `/webhook/dingtalk` | 使用 timestamp/sign 校验，通过 sessionWebhook 回复；主动消息需 RobotCode |
| 微信公众号 | 服务器配置（明文模式） | `/webhook/wechat` | SHA1 签名校验，通过客服消息接口回复文本、图片、语音与视频 |
| Slack | Events API | `/webhook/slack` | Signing Secret 校验，文本与文件上传；频道内需 @ 机器人 |
| LINE | Messaging API Webhook | `/webhook/line` | Channel Secret 校验，push API 回复文本；群聊需 @ 机器人 |
| WhatsApp Cloud API | Meta Webhook | `/webhook/whatsapp` | X-Hub-Signature-256 校验，一对一聊天；受 24 小时窗口限制 |
| Mattermost | 传出 Webhook + REST API | `/webhook/mattermost` | Token 校验，按触发词接收消息，支持文件上传 |
| Discord | Gateway WebSocket（Cloudflare Durable Object） | 自动连接，无回调地址 | 需开启 Message Content Intent；频道内 @ 机器人；支持媒体 |
| Satori | Satori WebSocket（Cloudflare Durable Object） | 自动连接，无回调地址 | 通过 Koishi 等 SDK 接入多平台；仅文本 |
| KOOK | Gateway WebSocket（Cloudflare Durable Object） | 自动连接，无回调地址 | 频道/私聊文本、图片与文件；需 Cloudflare |
| 企业微信 | 自建应用回调（加密模式） | `/webhook/wecom` | 仅一对一；支持文本与媒体；需配置可信 IP |
| Facebook Messenger | Meta Webhook | `/webhook/messenger` | 主页一对一；文本与附件 |
| Instagram Messaging | Meta Webhook | `/webhook/instagram` | 专业账号一对一文本 |
| Viber | 机器人 Webhook | `/webhook/viber` | 一对一文本；HMAC 签名校验 |
| VK | Callback API | `/webhook/vk` | 社区私聊与群聊文本 |
| Zulip | 传出 Webhook + REST | `/webhook/zulip` | 频道主题与私聊；文件按链接发送 |
| Rocket.Chat | 传出 Webhook + REST | `/webhook/rocketchat` | 频道/私聊文本与文件 |
| DoDo | Gateway WebSocket（Cloudflare Durable Object） | 自动连接，无回调地址 | 频道/私聊文本与图片；需 Cloudflare |
| Matrix | `/sync` 长轮询（Cloudflare Durable Object） | 自动连接，无回调地址 | 仅未加密房间；文本与媒体 |
| Revolt | Bonfire WebSocket（Cloudflare Durable Object） | 自动连接，无回调地址 | 频道/私聊文本与附件 |
| Mastodon | 用户流 WebSocket（Cloudflare Durable Object） | 自动连接，无回调地址 | @ 提及与私信；文本与媒体 |
| Misskey | 流式 API WebSocket（Cloudflare Durable Object） | 自动连接，无回调地址 | 频道、@ 提及与私信；文本与媒体 |

各平台的凭据、回调配置和限制见[聊天平台接入](docs/guide/chat-platforms.md)。钉钉回调不支持主动媒体消息，微信公众号不支持客服消息文件类型，也不支持安全模式（加密）回调。OneBot 需要同时配置 HTTP 上报地址与 API 地址；Telegram 需要设置 `secret_token`；Slack 需要 `chat:write`（发文件还需 `files:write`）；WhatsApp 受 24 小时客服窗口限制；Discord、Satori、KOOK、DoDo、Matrix、Revolt、Mastodon 与 Misskey 只在 Cloudflare 上通过 Durable Objects 建立长连接，EdgeOne/ESA 不支持；企业微信需要把服务出口 IP 加入可信 IP。

<div align="center">
  <img src="docs/index.png" alt="NoneBotMaker 管理台运行总览" width="100%">
</div>

## 工作流

1. **部署与初始化**：准备存储资源与 `SYS_PASSWD`、`SYS_SECRET`，部署后访问 `/setup` 或执行迁移初始化 schema。
2. **接口管理**：添加兼容 OpenAI 的供应商与模型，核对模型单价和费用策略。
3. **平台账号**：在管理台填写各平台 AppID/AppSecret、Token 等凭据，并在平台后台设置回调地址。
4. **会话策略**：为群聊或私聊填写外部 ID，选择模型、人设、工具、预算与上下文策略。
5. **能力配置**（可选）：导入 Skills/Rules、注册 MCP、调整内置工具与审批方式。
6. **联调与观察**：用真实测试账号发消息，检查对话日志、费用与定时任务；确认后再开放给正式群。

## 快速开始

### 一键部署

<div align="center">

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https%3A%2F%2Fgithub.com%2FPIKACHUIM%2FNoneBotMaker)
[![Deploy with EdgeOne](https://cdnstatic.tencentcs.com/edgeone/pages/deploy.svg)](https://edgeone.ai/pages/new?repository-url=https%3A%2F%2Fgithub.com%2FPIKACHUIM%2FNoneBotMaker&repository-name=NoneBotMaker&project-name=NoneBotMaker&install-command=npm%20install&build-command=npm%20run%20build%3Aedgeone&output-directory=dist)

</div>

- **Cloudflare / EdgeOne**：按钮会带你进入对应平台的仓库导入或部署流程。部署前按平台要求配置自己的资源和变量。
- **阿里云 ESA**：[打开 ESA 控制台](https://esa.console.aliyun.com/)后导入 GitHub 仓库；ESA 当前没有本项目可用的一键部署按钮。
- 一键部署不会代替 QQ 开放平台、飞书开放平台、钉钉开放平台或微信公众号后台的配置。上线前仍需配置存储、`SYS_PASSWD`、`SYS_SECRET`，初始化数据库，并在对应平台设置回调地址（如 `https://<你的域名>/webhook/qq`）。
- Cloudflare 首次部署请检查 `wrangler.jsonc` 中的资源 ID 和域名，替换为自己的配置；不要直接使用其他账户的资源。

详细步骤见[快速部署指南](docs/guide/quick-start.md)。

### 手动部署（Cloudflare）

```sh
npm ci
npm run build
npx wrangler d1 migrations apply <database-name> --remote --config wrangler.jsonc
npx wrangler secret put SYS_PASSWD
npx wrangler secret put SYS_SECRET
npx wrangler deploy --config wrangler.jsonc
```

也可以先部署，再访问 `https://<worker-domain>/setup` 输入 `SYS_SECRET` 初始化。两种迁移路径不要同时手工执行 DDL。

### 源码构建

需要 Node.js `>=20`（文档站建议 22；VitePress 2 alpha 要求 `^20.19.0` 或 `>=22.12.0`）：

```sh
git clone https://github.com/PIKACHUIM/NoneBotMaker.git
cd NoneBotMaker
npm ci

npm run dev            # 本地 API + Vite 管理台
npm run typecheck
npm test
npm run build

npm run build:worker   # Cloudflare dry-run
npm run build:edgeone  # EdgeOne 函数包
npm run build:esa      # 阿里云 ESA 函数包
```

`npm run dev` 同时启动 `127.0.0.1:8787` 的 Hono API 与 `5173` 的 Vite 管理台，`/api` 自动代理。本地 Node 入口读取进程环境变量，不会自动加载 `.dev.vars`，也不创建 D1/KV。

文档站：`npm run docs:dev` 本地预览，`npm run docs:build` 输出到 `docs/.vitepress/dist/`；`docs/` 变更推送到 `main` 后由 GitHub Actions 发布到[在线文档站](https://cfnbot.opkg.cn/)。

### 首次部署建议

1. 用 `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"` 生成独立密钥，`SYS_PASSWD` 与 `SYS_SECRET` 不要复用。
2. 先确认 `/api/health` 与 `/api/setup/status` 正常，再配置平台回调。
3. 用测试群/测试账号完成一次真实收发，确认签名校验、媒体与工具审批符合预期。
4. 需要计费保护时，同时设置模型费用策略与 Durable Objects 消费上限。

## 配置项

| 变量 | 说明 |
| --- | --- |
| `SYS_PASSWD` | 管理台登录密码，通过平台 Secret 设置 |
| `SYS_SECRET` | session 签名、敏感凭据加密与受保护维护接口；必须是独立高熵值 |
| `API_METHOD` | `webhook`（默认）或 `websocket`；WebSocket Gateway 仅 Cloudflare 支持 |
| `LOG_RECORD` | 是否记录对话日志，默认关闭 |
| `PORT` | 本地 Node 入口监听端口，默认 `8787` |

| 运行平台 | 持久化 binding | 入口 |
| --- | --- | --- |
| Cloudflare Workers | `DB`（D1）、`KV`、Durable Objects | `src/platform/cloudflare/worker.ts` |
| EdgeOne | `EDGEONE_BLOB` 或 `EDGEONE_KV`（可再提供 `KV`） | `dist/edge-functions/api/[[default]].js` |
| 阿里云 ESA | `ESA_KV` 或 `KV` | `dist/edge-routine/index.js` |

平台 AppID/AppSecret、Token 与 AI Provider Key 在管理台内配置，不要写进公开的环境变量模板或部署命令。

## 目录结构

```text
src/
├─ client/             React 管理台、国际化、主题与样式
├─ server/
│  ├─ app.ts           共享 Hono 应用与路由挂载
│  ├─ protocols/       各平台 Webhook / 长连接适配
│  ├─ routes/          管理接口、安装初始化、日志、预算与计划任务
│  ├─ plugins/chatbot/ 对话运行时、工具、审批、媒体与知识
│  ├─ storage/         D1/KV/Blob 存储适配与日志保留
│  ├─ automation/      自动化扩展与计划唤醒
│  └─ local.ts         本地 Node 入口
├─ platform/
│  ├─ cloudflare/      Worker 入口、Queue 与 Durable Objects
│  ├─ edgeone/         EdgeOne 入口
│  └─ esa/             ESA 入口
└─ shared/             跨端类型、命令、模型价格与调度工具
migrations/            D1 schema 迁移
docs/                  VitePress 文档站与需求/设计文档
assets/branding/       品牌图标（SVG）
public/                favicon
edge-functions/        EdgeOne 函数入口
edge-routine/          ESA 函数入口
```

## 注意事项

<details>
<summary>点击展开</summary>

- **Secret 安全**：`SYS_SECRET` 同时用于 session、凭据加密与维护接口，泄露等同于接管部署；不要写入 `vars`、源码或命令历史。
- **Durable Objects 计费**：出站 WebSocket 不能休眠，单个常驻实例按 730 小时/月约为 336,000 GB-s。付费计划包含 400,000 GB-s，建议把 DO 消费上限设为 350,000 GB-s；`API_METHOD=webhook` 只在处理消息时短暂计费。
- **平台差异**：EdgeOne 与 ESA 仅支持 Webhook；Discord、Satori、KOOK、DoDo、Matrix、Revolt、Mastodon 与 Misskey 的长连接只在 Cloudflare 可用。
- **本地限制**：本地 Node 入口不能替代真实平台运行时，没有 D1/KV binding 时持久化功能不可用。
- **回调校验**：平台回调必须保留签名请求头与原始请求体；改动代理或网关时先验证签名。
- **数据与迁移**：生产环境不要手工删表重建；升级前备份 D1/KV，按 `migrations/` 顺序应用。
- **不保证开箱即用**：平台权限、模型能力与媒体支持差异很大，请用真实账号联调后再对外开放。

</details>

## 参考项目

- [NoneBot2](https://github.com/nonebot/nonebot2)、[Koishi](https://koishi.chat/)、[NapCat](https://github.com/NapNeko/NapCatQQ)：事件、matcher、session 与多平台适配概念的参考；本项目不运行其运行时或插件。
- [Hono](https://hono.dev/)、[React](https://react.dev/)、[Ant Design](https://ant.design/)：服务端路由、管理台与组件库。
- [VitePress](https://vitepress.dev/)：项目文档站生成器。
- [Cloudflare Workers](https://developers.cloudflare.com/workers/)、[EdgeOne](https://edgeone.ai/document)、[阿里云 ESA](https://help.aliyun.com/product/58613.html)：平台运行与存储文档。

## 开源许可

本项目采用 [GNU Affero General Public License v3.0](LICENSE)（AGPL-3.0）。你可以自由使用、修改和再分发，但必须保留原始版权与许可声明，并以相同许可证提供修改后的源代码。
