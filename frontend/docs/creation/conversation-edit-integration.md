# 创作会话二次编辑（2026-12-18）

创作结果、生成历史和我的资产共用 `POST /api/v1/creation/turns`。请求使用 `kind: "media.edit"`，带独立 `requestId`，`input` 只含 `operation`、`source`、`parameters`。以服务端 202 回执中的会话和轮次为准。创作页保留当前会话选择，三处详情均不自动跳转。

| 入口 | 来源类型 | 除资产编号 assetId 外的来源身份 | 会话 |
| --- | --- | --- | --- |
| 创作结果 | `creation_turn` | `turnId`、`cardIndex` | 顶层传原 `sessionId` |
| 生成历史 | `generation_history` | `historyId` | 由服务端归入当日编辑会话 |
| 我的资产 | `library_item` | `itemId` | 由服务端归入当日编辑会话 |

两类资产列表不传会话编号。服务端按上海时间确定营业日，改名、跨日查回均不改变归属。已删会话的旧请求返回 409 `SESSION_DELETED`，终止待确认。新编辑由服务端判断能否建立当天新会话。

## 提交与回显

- `CreationMediaEdit.js` 按操作挑选参数。裁剪、翻转和蒙版先申请 `/api/v1/assets/uploads`，PUT 直传，再确认 `/api/v1/assets/{assetId}/complete`。只有已就绪的 PNG 可以进入对应编辑请求。
- `CreationMediaEditAction.js` 在同账号、同来源、同操作下合并在途调用。标签页会话存储仅记录查回所需身份。响应丢失时，用户重新操作先按原编号 GET `/api/v1/creation/turns/by-request/{requestId}`。查无结果或状态未知时保留原编号，不补发。
- 回执核对会话、轮次、来源、任务与输出类型。进行中按轮次读取，受理和终态同步会话与历史。关闭子弹窗不会取消已受理任务。刷新或换设备后从服务端会话和历史列表读取结果。
- 普通生图、生视频及局部重绘需要非空提示词。扩图可留空。六项图片操作分别为超清、扩图、局部重绘、消除、裁剪和翻转。重绘与消除使用原图显示尺寸的透明选区蒙版，裁剪和翻转只传结果编号。
- 视频四项见[视频编辑](./video-edit-contract.md)。音频两项见[截取](./audio-trim-contract.md)和[变速](./audio-speed-contract.md)。

## 配音

工作台按 `GET /api/v1/audio/models?operation=tts` 的型号能力展示整段情绪、声音调整、音效、停顿与语气词。情绪写入 `parameters.emotion`。正文保留支持的停顿与语气词，禁止行内情绪。新建音色按克隆目录选择支持 WAV 的型号，录音经用户授权并完成直传后，提交 `POST /api/v1/audio/voices/clone`，按任务与音色目录刷新状态。

自动化覆盖请求、回执、轮询与输入校验。三入口真实交互、跨设备、供应商效果及麦克风录音克隆待人工验收。
