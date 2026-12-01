# Mio 前端接入看板

按波次串行推进。每波自测通过并完成本地提交后，由人类点击验收。验收通过后开启下一波。

| 波次 | 会话 | 交付范围 | 状态 |
| --- | --- | --- | --- |
| W0 | `mio-fe-w0` | 接入规则、同源代理、旧契约和内置管理后台清理、静态迁移检查 | 待人工点测 |
| W1 | `mio-fe-w1` | Cookie 会话和认证、通用私有 COS 直传、OneLink Key 与模型目录、站点展示和通知 | 代码与离线自测，人工点测待验 |
| W2 | `mio-fe-w2` | OneLink SSO、微信扫码新契约、Seedance 素材组和真人认证 | 微信扫码登录通过，OneLink 已真实授权并回跳到首次账号选择，创建及关联待验，其他范围按原计划 |
| W3 | `mio-fe-w3` | 资产现签、资产中心、存储提醒和浏览器流式 ZIP | 待启动 |
| W4 | `mio-fe-w4` | 创作工作台动态模型能力、媒体生成和历史、配音与音色克隆、多轮 SSE 对话 | 待启动 |
| W5 | `mio-fe-w5` | 自由画布项目、执行与私有媒体、分享克隆、画布文件 | 待启动 |
| W6a | `mio-fe-w6a` | 漫剧 D1–D3，覆盖项目与分集、剧本和主体 | 待启动 |
| W6b | `mio-fe-w6b` | 漫剧 D4–D6，覆盖分镜、剪辑、渲染、剪映 ZIP 导出和旧接口收官 | 待启动 |

## 六条切换原则

1. 常态联调使用 `http://localhost:5173`。Seedance 真人认证按需使用 Cloudflare Quick Tunnel。OneLink 与微信真实登录使用固定 HTTPS 域名。
2. 五处后端品牌标识保留为 `miioo_XXXXXX`、`miioo AI 漫剧助手`、OneLink `clientName="miioo"`、`.miioo.json`、`miioo_admin`。
3. W0 移除 C 端内置管理后台及旧契约文档，管理工作统一使用 `mio-admin-web`。
4. 前端代理仅写前端仓。确证后端缺陷时停在受阻点，交付最小复现和后端源码位置。人类确认后在 `mio` 使用 `mio-wt` 独立修复并回归，再继续前端。
5. 仅 W3 可执行 `npm install client-zip`，依赖变更限于 `package.json` 与 `package-lock.json`。
6. 漫剧按 W6a（D1–D3）和 W6b（D4–D6 与收官）交付，全程共八波。

## 本地回调与 Quick Tunnel

- **常态** 浏览器访问 `http://localhost:5173`，由 Vite 同源转发 `/api/*` 到 Mio `127.0.0.1:4310`。COS CORS 和 `MIO_AUTH_ALLOWED_ORIGINS` 使用固定本地 Origin。
- **Seedance 真人认证** 桌面继续使用 localhost。手机扫码经 Quick Tunnel 进入 `material-auth-proxy.ts`，仅转发 `/launch` 和 `/complete` 到 Mio。
- **OneLink SSO** 复用微信联调的固定 HTTPS 域和独立测试浏览器。页面和 `/onelink/callback` 走本地前端，`/api/auth/callback/onelink` 走本地 Mio 主服务 A。授权地址由 Mio 服务端签发。
- **微信真机扫码** 在独立测试浏览器中访问已登记的 HTTPS 域名。将该域名在测试浏览器中映射到本机 HTTPS 代理，页面和 `/auth/wechat/qr-complete` 走本地前端，`/api/*` 走本地 Mio 主服务 A。浏览器页面 Origin、Mio 固定认证 Origin 和微信登记的回调域名需一致。

## 本地联调启动清单

人工点测按波次启动所需进程，另在本仓的 `frontend/` 下运行 `npm run dev`，从 `http://localhost:5173` 进入用户端。

| 依赖 | 目录 | 启动命令 |
| --- | --- | --- |
| PostgreSQL / Redis / RabbitMQ | `/Volumes/ssd/gs_projects/p-mio/mio` | `pnpm infra:up:dev` |
| Mio 主服务 A，`127.0.0.1:4310` | `/Volumes/ssd/gs_projects/p-mio/mio` | `pnpm start:dev` |
| Mio 计算 Worker B | `/Volumes/ssd/gs_projects/p-mio/mio` | `pnpm compute:start:dev` |
| 独立管理端，`127.0.0.1:4330` | `/Volumes/ssd/gs_projects/p-mio/mio-admin-web` | `pnpm dev` |

| 波次 | 点测所需的后端进程 |
| --- | --- |
| W0 | 中间件、主服务 A |
| W1–W2 | 中间件、主服务 A、独立管理端 |
| W3–W6b | 中间件、主服务 A、Worker B、独立管理端 |

主服务 A 可用 `/readyz` 确认就绪。W1 建立的 Cookie 会话和 `uploadAssetToCos` 供后续波次复用。现有生成页面各自在所属波次切换到 Mio 目录的 `modelId`、`modelRef` 和用途能力字段，模型目录设置在 W1 点测。

## W1 验收

### 本地自测

- 使用模拟请求运行 W1 单测，覆盖纯 Cookie 与跨标签会话、401、精确载荷、私有 COS 上传和 GIF 处理顺序、配置冲突、临时头像地址及创作通知游标与计数。
- 执行架构检查、迁移检查、定向 ESLint、生产构建、隔离前端冷启动和差异检查。

### 人工点测待验

1. 确认主服务 A 和独立管理端已就绪，COS CORS 允许 `http://localhost:5173`、PUT 和服务端签发的上传请求头。由有权限的测试操作者在独立管理端设置 `smsMode=bypass`。
2. 使用管理端配置的六位码验证手机登录与页面刷新。检查会话 Cookie 为 HttpOnly、浏览器存储没有旧登录凭证。用两个同源标签验证退出及切换账号时，旧资料和配置稿不会提交到新账号。分别保存两账号的创作草稿，确认刷新恢复和退出清理都按账号隔离。微信和 OneLink 登录见下方独立点测。
3. 修改昵称，上传 JPEG/PNG/WebP 头像和 GIF 头像。检查脱敏手机、展示 ID、GIF 首帧、过期头像重新读取。用测试账号检查首次绑定、换绑、会话过期后的重新登录提示和永久注销，分别覆盖有号和无号。
4. 保存测试 OneLink Key，测试连接并发现模型。核对零模型结果、目录可见性、待适配提示、对话默认模型和修订冲突确认。保存水印设置并回读。
5. 在独立管理端配置 Banner、社群码及公告。确认匿名展示、登录后公告弹窗标为已读、通知未读数、创作日志追加分页、全部已读和删除单条。提交后立即退出抽屉，验证成功后的首页未读数并重新打开抽屉。

## W2 微信登录验收

### 本地自测

- 运行 `node --test scripts/mio-wechat-login.test.mjs`，覆盖二维码创建排序、长时间等待时仅轮询二维码、同一码复核 401、消费二维码前后核对同一会话、完成页触发其它标签复核、三个候选确认分支载荷、不同标签页的候选归属、异源回调及已过期二维码。
- 使用构建后的用户端和本地网络替身验证首页实际微信登录入口、官方二维码容器、首次扫码的候选选择及个人中心。

### 人工结果

2026-12-01 用户亲自验证真实微信扫码登录通过。

### 人工点测待验

1. 在上述同源测试浏览器打开首页，选择微信登录，用已关联账号的微信扫码。授权后弹窗关闭，首页显示原账号，刷新后仍保持登录。
2. 使用未关联微信扫码，确认出现账号选择。分别用测试账号点测创建新账号、通过手机号验证码关联已有账号、在另一标签页登录目标账号后回到候选页确认关联。确认前首页仍显示登录入口，个人中心没有修改密码入口。
3. 让二维码过期后重新获取，或在扫码后暂遇会话未到达时继续检查本次扫码。切回手机号登录或关闭弹窗时，旧轮询停止。

个人中心的微信绑定和解绑、Seedance 按后续 W2 范围处理。

## W2 OneLink 登录验收

### 本地自测

- `node --test scripts/mio-onelink-sso.test.mjs` 核对原样授权跳转、已绑定会话复核、首次候选、专属验证码、显式完成、取消、显式重新发起及旧候选隔离。
- 构建后通过浏览器替身检查正式页面入口和账号选择流程。运行契约和联调路径见 [OneLink 登录接入](../onelink-login-integration.md)。

### 真实联调记录

2026-12-01 从本地固定 HTTPS 发起万联授权，Mio `start` 返回 200。正式授权入口 `onelinkai.cloud/authorize` 返回 302，跳转到 `www.onelinkai.cloud/authorize` 后返回 404，两跳保留同一个 `enc` 参数。

使用当天 20:55:02 的最终前端构建在 Chrome 点击万联登录。用户端发出一次 `/api/auth/onelink/start` 并收到 200，浏览器复现相同的两跳，最终显示标题为 OneLinkAI 的 404 HTML。页面未出现可用的登录或授权控件，本机未收到登录回调。

同日后续由用户确认，已完成真实万联授权并回跳到前端的首次账号选择页。该页已按 `562401ed` 恢复原有的标题、提示、布局与两个账号动作。

### 人工点测待验

1. 确认首次账号选择页的界面，并分别验证创建新账号、手机号关联和关联已登录账号。
2. 验证已绑定账号登录、Cookie 会话恢复，以及取消授权后重新发起。
