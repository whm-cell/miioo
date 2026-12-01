# Mio 前端接入看板

按波次串行推进。每波自测通过并完成本地提交后，由人类点击验收。验收通过后开启下一波。

| 波次 | 会话 | 交付范围 | 状态 |
| --- | --- | --- | --- |
| W0 | `mio-fe-w0` | 接入规则、同源代理、旧契约和内置管理后台清理、静态迁移检查 | 待人工点测 |
| W1 | `mio-fe-w1` | Cookie 会话和认证、通用私有 COS 直传、OneLink Key 与模型目录、站点展示和通知 | 待启动 |
| W2 | `mio-fe-w2` | OneLink SSO、微信扫码新契约、Seedance 素材组和真人认证 | 待启动 |
| W3 | `mio-fe-w3` | 资产现签、资产中心、存储提醒和浏览器流式 ZIP | 待启动 |
| W4 | `mio-fe-w4` | 创作工作台动态模型能力、媒体生成和历史、配音与音色克隆、多轮 SSE 对话 | 待启动 |
| W5 | `mio-fe-w5` | 自由画布项目、执行与私有媒体、分享克隆、画布文件 | 待启动 |
| W6a | `mio-fe-w6a` | 漫剧 D1–D3，覆盖项目与分集、剧本和主体 | 待启动 |
| W6b | `mio-fe-w6b` | 漫剧 D4–D6，覆盖分镜、剪辑、渲染、剪映 ZIP 导出和旧接口收官 | 待启动 |

## 六条切换原则

1. 常态联调使用 `http://localhost:5173`。两项公网回调按需使用 Cloudflare Quick Tunnel，微信真机扫码留到固定域名环境。
2. 五处后端品牌标识保留为 `miioo_XXXXXX`、`miioo AI 漫剧助手`、OneLink `clientName="miioo"`、`.miioo.json`、`miioo_admin`。
3. W0 移除 C 端内置管理后台及旧契约文档，管理工作统一使用 `mio-admin-web`。
4. 前端代理仅写前端仓。确证后端缺陷时停在受阻点，交付最小复现和后端源码位置。人类确认后在 `mio` 使用 `mio-wt` 独立修复并回归，再继续前端。
5. 仅 W3 可执行 `npm install client-zip`，依赖变更限于 `package.json` 与 `package-lock.json`。
6. 漫剧按 W6a（D1–D3）和 W6b（D4–D6 与收官）交付，全程共八波。

## Quick Tunnel 分流

- **常态** 浏览器访问 `http://localhost:5173`，由 Vite 同源转发 `/api/*` 到 Mio `127.0.0.1:4310`。COS CORS 和 `MIO_AUTH_ALLOWED_ORIGINS` 使用固定本地 Origin。
- **Seedance 真人认证** 桌面继续使用 localhost。手机扫码经 Quick Tunnel 进入 `material-auth-proxy.ts`，仅转发 `/launch` 和 `/complete` 到 Mio。
- **OneLink SSO** 临时 Quick Tunnel 进入 Vite 5173，通过 `allowedHosts` 放行并同源转发到 Mio。仅在验证窗口把 `MIO_AUTH_BASE_URL` 指向该 HTTPS 隧道域，结束后恢复 localhost。
- **微信真机扫码** 固定域名环境验收。本地先验证新契约、UI 与错误反馈。
