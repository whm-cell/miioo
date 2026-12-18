# 会话视频编辑（2026-12-18）

三处入口使用[创作会话二次编辑](./conversation-edit-integration.md)的来源与查询规则。只提交编辑参数，不传媒体地址或另选结果归属。

| 操作 | parameters | 结果 |
| --- | --- | --- |
| `video.frame_extract` | 单个 `timestamp`，非负秒数，小于源时长且不超过 3600 秒 | 单张 JPEG，宽为源显示宽和 1920 的较小值 |
| `video.trim` | `startSeconds`、`endSeconds`，有效区间最长 600 秒，终点不超过 3600 秒 | 视频片段 |
| `video.upscale` | `resolution` 选 `1080p` 或 `4k` | 使用现有智能超清场景 |
| `video.subtitle_remove` | 可选 `region`，以画面宽高归一化的 x、y、width、height | 优先处理框选区域，框外字幕可能一并清除 |

选帧在浏览器预览，确认后由计算服务导出。剪辑和选帧按计算任务读取，超清和去字幕按视频任务读取。去字幕需管理员在动态场景中绑定支持视频编辑和保留原声的模型。真实去字幕与超清画质待人工验收。
