# OneLink 网页登录接入

2026-12-01 更新。认证契约由 Mio 的 `docs/apis/auth.md` 和 `docs/integrations/onelink-sso.md` 定义。

## 同源授权链路

- 登录弹窗原入口调用 `POST /api/auth/onelink/start`，提交 `intent` 和本站 `returnPath`，浏览器携带 Cookie。页面直接打开 Mio 返回的 `url`。授权平台地址和加密配置由 Mio 服务端管理。
- 第三方认证回到 `GET /api/auth/callback/onelink`。Mio 处理凭据后重定向，并以 `onelink_result` 提示前端下一步。前端结果页 `/onelink/callback` 在加载后保留非凭证流程编号和结果状态供刷新，移除其余回调参数。
- 已绑定账号回跳后，前端通过 Mio 核对实际 Cookie 会话。首次回跳只读 `GET /api/auth/onelink/pending`，候选保留在页面内存。用户明确选择创建、手机号关联、近期会话关联或确认原账号绑定后，才调用 `POST /api/auth/onelink/complete`。
- 手机号关联使用 `POST /api/auth/onelink/existing/send-otp` 建立本次候选专属挑战。取消使用 `POST /api/auth/onelink/cancel`，清理本次待处理状态。迟到回调若提示 `invalid_state`，仍可在原标签读回服务端保留的候选。若发起标签已关闭，可以在当前标签明确选择重新开始并使旧流程失效。

## 联调与验证

使用与微信联调相同的固定 HTTPS 测试域。浏览器映射只在独立测试配置启用，页面和结果页走本地前端，`/api/*` 走 Mio，测试域与 Mio 固定认证 Origin 一致。正式万联授权地址由当前 Mio 环境签发。

离线测试覆盖已绑定回跳、首次账号选择、严格载荷、发码、取消以及候选在同源标签间的隔离。真实环境的人工点测状态见 [Mio 前端接入看板](mio-integration/PLAN.md#w2-onelink-登录验收)。
