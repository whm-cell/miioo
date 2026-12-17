/**
 * @structure-index 2026-12-17 页面入口 L268，镜头保存 L605，候选读取 L715，媒体任务 L945，视频编辑 L985，图片编辑 L1021，配音生成 L1056，逐镜生成 L1068，批量参考音频 L1089，任务恢复 L1328，重做与返工 L1565，分镜头部 L2066。
 * 正式分集版本与导演任务通过独立 API 和任务工具编排。页面集中管理分集、表单、候选与现有媒体操作。下方日期条目为历史定位。
 * 工作簿手动补词 L1565，批量分镜 L1632，进入分镜页与任务恢复 L1742，头部补词入口 L2086。
 * 2026-10-30 分集剪辑进度以服务器 editing/edited 为准；页面保留会话、请求及跳转编排。
 * 视频及图片编辑场景目录 L477，批量生成 L1369，按当前分集进入剪辑 L1533。
 * @file StoryboardPage.jsx
 * 2026-10-29 单个视频下载按项目、分集、分镜编号及候选视频展示顺序命名。
 * 历史定位（2026-10-29）：单个媒体下载、候选展示合并、详情读取实时候选。页面级加载与生成流程保留。
 *   2026-10-21：本地图片读取与候选合并均按账号隔离。
 *   2026-10-20：beginMediaTask 协调任务标记；归属切换重置；严格确认生成候选保存；视频和图片恢复持久候选；批量和单独入口校验访问归属并保留未确认任务。页面保留 API、缓存及持久化编排，不为行数移动副作用。
 *   2026-10-12：排序请求移出状态更新函数，串行提交并校验分集归属；失败提示刷新核对。
 *   2026-10-14：recoverStoryboardTask 回读后检查恢复会话；任务未知状态保留在恢复 Hook。
 * ─── 全局常量与工具函数 ───────────────────────────────────── L156–L266
 *   normalizeStoryboard / normalizeStoryboardList / toBackendStoryboard  utils/storyboardDataAdapter.js
 *   buildStoryboardPrompt                      utils/buildStoryboardPrompt.js
 *   enrichMainRefs / buildStoryboardRefFromAsset         适配工具：主体参考图补全与资产映射
 *   PARAM_OPTIONS / PARAM_LABELS               镜头参数枚举
 *   dramaStoryboard.js                         候选写入与预览地址回读
 *   useStoryboardTaskRecovery                   原任务查询和已登记候选恢复
 *   storyboardShotUtils.js                     镜头数组插入、删除、排序与重编号
 *
 * ─── 页面内稳定组件 ───────────────────────────────────────── 外置于 components/storyboard/
 *   EpisodeSelector / ModalCloseBtn             components/storyboard/StoryboardControls.jsx
 *   ParamSelect / ParamTrigger / DescriptionCol  components/storyboard/DescriptionCol.jsx
 *   CharTag / AddSlotBtn                       components/storyboard/NarrationAtoms.jsx
 *   VoiceDubModal                             components/storyboard/VoiceDubModal.jsx
 *   NarrationItem                              components/storyboard/NarrationItems.jsx
 *   NarrationAddButton                         components/storyboard/NarrationAddButton.jsx
 *   NarrationColWrapper                         components/storyboard/NarrationCol.jsx
 *   ShotRow                                      页面业务桥接（已迁移至 StoryboardShotRowContent）
 *   ShotNumberColumn                            components/storyboard/ShotNumberColumn.jsx
 *   StoryboardHeader / StoryboardEditMenu        components/storyboard/ L2066 头部编排
 *   makeStoryboardShot                           utils/storyboardDataAdapter.js
 *   PanelSelect / ModalSelectItem 已迁移至 components/storyboard/PanelSelect.jsx
 *
 * ─── 外部业务域组件 ────────────────────────────────────────
 *   BatchImageModal / BatchVideoModal          components/storyboard/BatchGenerateModals.jsx
 *   StoryboardBatchToolbar                     components/storyboard/StoryboardBatchToolbar.jsx
 *   StoryboardEmptyState                       components/storyboard/StoryboardEmptyState.jsx
 *   StoryboardLoadingState                     components/storyboard/StoryboardLoadingState.jsx
 *   StoryboardShotList                         components/storyboard/StoryboardShotList.jsx
 *   StoryboardShotRowContent                   components/storyboard/StoryboardShotRowContent.jsx
 *   StoryboardShotRow                          components/storyboard/StoryboardShotRow.jsx
 *   MediaCol / MainRefCol / TextEditCol        components/storyboard/
 *   ShotNumberColumn                            components/storyboard/ShotNumberColumn.jsx
 *   GenerateImagePanel                         components/storyboard/GenerateImagePanel.jsx
 *   GenerateVideoPanel / ReferenceMediaEditor  components/storyboard/
 *
 * ─── 主页面入口 ──────────────────────────────────────────── L268–L2446
 *   [状态与副作用] 分镜数据、API、任务轮询、缓存和持久化，L1351 任务恢复
 *   [持久化动作] L651 镜头表单保存，L789 候选保存，L1668 按集任务编排
 *   [候选定稿] L1817 handleFinalizeToggle 确保真实候选 UUID 后提交定稿状态
 *   [加载与错误态] 2026-12-17 批量生成汇总同一失败原因的镜号 L1403–L1451，汇总终态及本地失败，待确认仅附 503 公开说明，沿用原提示位。
 *   [镜头 CRUD] L1905 上传、编辑、复制、删除、排序。2026-12-12 自定义批量视频按逐镜保存的版本和表单选择模式，保留分页与原任务恢复。
 *   [渲染] 状态结果、内容区（列表/时间轴）和生成面板；Toast 展示由 GlobalToast 承接
 *   [边界] 页面保留 API、轮询循环、状态写回、缓存、持久化和页面编排；任务恢复由 useStoryboardTaskRecovery 负责流程，页面通过显式回调接收结果
 *   [外部上传] ReferenceMediaEditor 直接引入 StoryboardUploadSlots，页面不转发上传槽位
 * ─── 更新记录 ───────────────────────────────────────────────
 *   2026-12-17  批量生图沿用五路回执池，按最新整集快照、可见行和保存版本提交，恢复时只处理原任务。候选省略时保留原定稿。
 *   2026-12-15  回显与增量合签 L884，上传与编辑 L806。页面保留分集访问、写头和读回顺序编排，API 负责差异与签名。验证多镜合并、跨版本迟到和原图链路。
 *   2026-12-12  批量视频按已保存的引用顺序组合回读和本次上传的音频，提交前共用时长校验。页面保留表单与批次编排，验证逐镜拒绝、继续提交和请求次数。
 *   2026-10-20  共用任务存储读写异常显式提示；提交前门禁，编号写失败保留会话记录，清理失败保留占位；批量中断不报全部完成。页面超规模因 API、缓存及持久化集中编排暂不拆；验证提交/恢复/收尾，视频恢复只入候选。
 *   2026-10-23  在线剪辑跳转保留分集参数。
 *   2026-09-18  下载入口接入全局下载 Toast/进度反馈
 *   2026-09-18  删除已无运行时引用的旧分镜页 Toast 展示；反馈统一由 GlobalToast 承接
 *   2026-09-07  修复兼容分镜媒体覆盖后端候选 UUID：后端候选合并优先，并在定稿前确保候选已持久化
 *   2026-09-04  台词分配移除语速/音量，新增角色与旁白音色选择；普通角色复用主体音色接口，旁白使用项目级音色设置，
 *               台词保存同步写入 dialogues_json 与 narration_segments
 *   2026-08-28  分镜视频模型筛选改由可展示参考模式判断；不再读取已废弃的 reference_modes，
 *               已下线多帧模式不进入新建分镜视频请求
 *   2026-08-21  分镜视频创作复用创作页模型能力路由：按 UI 参考模式分流首尾帧素材，
 *               请求同步传递生成模式、参考模式与模型能力上下文
 *   2026-08-17  Seedance 虚拟人像参考主体刷新后按 asset_id 鉴权重取高清预览，运行时转为 Blob URL；
 *               不持久化短时下载地址或 Blob URL，避免过期 401 后参考主体丢失
 *   2026-08-17  分镜视频生成前以镜头已保存主体补全 Seedance 素材身份：真人走 live_material，虚拟人像走 asset_ref_url；
 *               全能参考模式不再携带遗留首尾帧，避免普通真人图片混入请求
 *   2026-10-15  开始剪辑下拉提供剪映导出/在线剪辑；在线剪辑先查草稿，无草稿新建并直达工作台，有草稿进入列表
 *   2026-08-12  分镜任务轮询超时由 450 秒调整为 3000 秒（MAX_POLLS 150→1000，间隔 3000ms）
 *   2026-08-26  分镜视频创作任务轮询超时由 3000 秒延长至 3600 秒（MAX_POLLS 1000→1200，间隔 3000ms）
 *   2026-08-11  手动新增空白分镜打 isManualBlank 标记，图片/视频创作面板打开时不再代入后端返回的默认提示词
 *   2026-08-11  分镜视频首尾帧请求补传 asset_id 和 generate_mode，并确保素材 URL 为完整地址
 *   2026-08-11  新建/复制分镜时初始化候选媒体状态，避免新分镜误显“生成中”占位；复制同步已落盘候选媒体
 *   2026-08-11  候选媒体后台刷新不再覆盖已有卡片为加载态，避免其他镜头误显生成中动画
 *   2026-08-24  兼容仅返回 preview_video_url 的分镜视频，纳入创作面板和分镜候选列表
 *   2026-08-11  光影、环境音编辑复用镜头最新快照队列，空值显式保存，避免旧请求或省略字段使刷新后恢复旧内容
 *   2026-08-11  台词新增、编辑、删除显式提交 dialogues_json 与结构化兼容快照；刷新时有效结构化值优先，空默认值不覆盖兼容台词
 *   2026-08-10  图片创作面板联合去重主体/普通参考图，删除重复项后不再被旧表单快照恢复
 *   2026-08-10  视频首尾帧新增上一分镜视频尾帧快捷入口，抽帧上传后复用首帧提交和表单恢复链路
 *   2026-08-12  关闭/切换创作面板时把最新表单快照同步回页面状态，修复提示词等普通字段重开面板丢失；
 *               首尾帧提示词独立存 frame_prompt（video_frame_prompt），不再覆盖全能参考 video_prompt
 *   2026-08-10  视频首帧增加当前分镜图片选择弹窗，合并历史/候选/定稿图片并按媒体身份去重
 *   2026-08-06  主体参考列增删时同步创作表单主体集合，处理关闭/卸载旧快照、刷新多来源和版本滞后覆盖
 *   2026-08-05  修复创作面板异步恢复期间的空表单覆盖：打开面板优先使用镜头快照，待参考图表单恢复完成后才允许持久化
 *   2026-08-05  创作面板参考主体变更时同步写回当前镜头 mainRefs，保持创作面板与主体参考列一致
 *   2026-08-05  视频创作面板表单仅在内容变化时回写，避免提示词删除标签触发父子状态循环
 *   2026-08-06  分镜读取绕过旧分页缓存，提示词绑定自动修复不再携带普通参考图快照
 *   2026-08-06  画面描述列与创作面板时长按后端默认值、用户修改值分层处理并双向同步；收敛表单回写范围，修复时长切换循环闪烁
 *   2026-08-06  画面描述列时长选项复用视频模型能力，并与创作面板时长双向同步
 *   2026-08-07  分镜视频结果按多字段 ID/地址交叉去重，统一候选展示和视频历史写入口，修复异步刷新重复卡片
 *   2026-08-04  空分镜直接标记无候选媒体，跳过 media-candidates 请求并保留生成/上传后的刷新路径
 *   2026-08-03  主体删除兼容类型退化的旧引用，并在缓存/接口刷新期间持续过滤已删除主体，避免问号占位框复现
 *   2026-08-04  候选媒体按分镜缓存轻量封面与状态；无封面时恢复图片原图/视频首帧兜底
 *   2026-08-03  分镜参考主体、参考图、参考视频和参考音频按类型归一化，并串行保存创作表单最新快照
 *   2026-08-03  完成 P0–P3 拆分并修复当前 React ESLint 规则问题：候选媒体适配、加载态、镜头纯函数与跨刷新任务恢复迁移至独立模块；
 *              页面保留 API、轮询、缓存、持久化、状态写回、Toast 和页面编排，当前 2133 行规模提醒不构成阻断。
 *   2026-07-30  完成任务响应适配、重新分镜任务恢复和时间轴候选媒体兼容修复。
 *   2026-07-15  完成主要稳定 UI 区块迁移：镜头行、媒体列、主体参考列、生成面板、批量工具栏和弹窗。
 *   2026-07-01  建立页面结构索引；详细迁移历史见 docs/refactor/component-inventory.md 与 OpenSpec 任务清单。
 *   2026-12-04  读取平台视频目录展示时长与错误，批量提交继承弹窗所选模型的能力。
 *   2026-12-07  批量视频回执落盘后放行下一镜，最多跟踪五路，迟到快照按镜头回填候选并保留最新修订与已恢复版本。视频生成和编辑每 2.5 秒查询，最多跟踪 30 分钟。
 *   2026-12-07  集中同步当前分镜快照，迟到且无候选编号的结果按当前分镜集补读一次，图像和视频沿同一批量循环调度。
 *   2026-12-07  补读落后时核对当前镜头是否已有相同结果，已覆盖则清理回执并保留当前快照。
 *   2026-12-09  恢复任务时读取现存候选与预览。
 * 2026-10-23：模型目录仅采用服务器可用项，失败/空目录暂停提交并保留草稿。
 *   2026-12-09  蒙版编辑使用平台局部重绘场景，镜头仍以原请求编号恢复。
 *   2026-12-09  智能超清使用平台场景及原图比例，复用现有目录把档位传给详情。
 *   2026-12-10  新配音任务优先采用同一次 TTS 目录读取给出的有效默认引用。
 *   2026-12-11  沿聚合目录将图片编辑场景传给分镜媒体详情 L2327。
 *   2026-12-12  两类模型按保存的逐镜素材选择模式 L1368，单镜面板复用角色与旁白音色 L2380。
 *   2026-12-13  导入分镜进入时保留原镜头。头部手动补词与多集补词复用分集任务及结果读回。
 *   2026-12-16  移除视频封面定时补读。无封面时视口加载原片首帧，后续通过候选读取 L715 更新预览。
 * 2026-12-16 保留页面内的表单写入顺序和逐镜调度，格式规则交给公共工具。验证单镜及批量提交、主参考列和草稿恢复。
 */
import { useState, useRef, useEffect, useEffectEvent, useLayoutEffect, useCallback, useMemo } from 'react';
import useStoryboardGenerationScope from '../hooks/useStoryboardGenerationScope';
import useDramaShotMedia from '../hooks/useDramaShotMedia.js';
import { finishApplicableEpisodeStoryboards, finishDramaStoryboardTask, pendingDramaStoryboardTask, requireDirectorVersion, storyboardTaskErrorMessage } from '../utils/DramaStoryboardTasks.js';
import { shotInputReferences, describeDramaShotImageEdit, dramaShotImageInput, dramaShotVideoInput, getDramaShotMediaTasks, chooseBatchStoryboardVideoMode } from '../utils/DramaShotMediaTasks.js';
import { SMART_UPSCALE_OPERATION } from '../utils/MediaEditPolicy.js';
import { apiCreateDramaShot, apiCopyDramaShot, apiDeleteDramaShot, apiOrderDramaShots, apiCreateDramaShotCandidate, apiDeleteDramaShotCandidate, apiPatchDramaShot, apiGetDramaStoryboard, apiResolveDramaStoryboardChanges, apiListDramaShotCandidatesBatch, apiReadDramaStoryboard, apiRestoreDramaStoryboardVersion, apiSaveDramaShotImageEdit, apiSetDramaShotFinal, apiListDramaShotCandidates as apiListStoryboardMediaCandidates } from '../api/dramaStoryboard.js';
import StoryboardEpisodeBatchDialog from '../components/storyboard/StoryboardEpisodeBatchDialog.jsx';
import StoryboardVersionHistory from '../components/storyboard/StoryboardVersionHistory.jsx';
import { ModalCloseBtn } from '../components/storyboard/StoryboardControls';
import { showGlobalToast } from '../stores/toastStore';
import StoryboardHeader from '../components/storyboard/StoryboardHeader';
import { getEpisodeId } from '../components/storyboard/storyboardControlUtils';
import { apiGetEpisodes, apiGetScriptTask, apiUpdateSubject } from '../api/subject';
import { apiDownloadDramaAsset, apiGetProjectVoiceSettings, apiUpdateProjectVoiceSettings } from '../api/project';
import { apiListWorkbenchAudioModels, apiUploadCreationImage, apiUploadCreationVideo } from '../api/creation';
import { useAvailableModels } from '../hooks/useAvailableModels';
import { apiGetModels, resolveEffectiveDefaultModel } from '../api/config';
import { subscribeModelConfig } from '../api/ModelConfigEvents';
import { prepareImageEditCommand, resolveImageEditSelection } from '../api/ImageEdit';
import { apiGetLiveMaterialPreview } from '../api/liveMaterials';
import DotsLoading from '../components/DotsLoading';
import ModelReadStatus from '../components/feedback/ModelReadStatus';
import { normalizeImageUrl } from '../utils/imageUrl';
import { mainReferenceFormats, normalizeStoryboardModelList, normalizeStoryboardDurationOptions } from '../utils/storyboardModelAdapter';
import {
  VIDEO_REFERENCE_MODES,
} from '../utils/videoModelCapabilities';
import { getAuthRequestSignal, getAuthSessionGeneration } from '../api/request.js';
import { assetRefId, buildDramaSubjectMap, dramaCreationChanges, dramaShotFieldChanges, showDramaPrompt, syncShotSubjectMainRefs, writeDramaPrompt } from '../utils/DramaShotFields.js';

function areStoryboardValuesEqual(previous, next) {
  if (previous === next) return true;
  if (!previous || !next) return false;
  return JSON.stringify(previous) === JSON.stringify(next);
}



function needsLiveMaterialPreview(ref) {
  const isLiveMaterial = ref?.isLiveMaterial === true || ref?.is_live_material === true;
  const isAigcMaterial = ref?.isAigcMaterial === true || ref?.is_aigc_material === true;
  const hasAssetRefUrl = Boolean(ref?.assetRefUrl || ref?.asset_ref_url);
  const assetId = ref?.assetId || ref?.asset_id;
  return isLiveMaterial && !isAigcMaterial && !hasAssetRefUrl && Boolean(assetId);
}

function applySeedancePreviewToShot(shot, assetId, previewUrl, detail = {}) {
  const currentRefs = shot?.mainRefs || [];
  const nextRefs = currentRefs.map((ref) => {
    const refAssetId = ref.assetId || ref.asset_id || ref.id;
    if (String(refAssetId) !== String(assetId)) return ref;
    return {
      ...ref,
      url: previewUrl,
      previewUrl,
      assetRefUrl: detail.asset_ref_url || detail.assetRefUrl || ref.assetRefUrl,
      groupId: detail.group_id || detail.groupId || ref.groupId,
      groupType: detail.group_type || detail.groupType || ref.groupType,
      isSeedanceMaterial: true,
    };
  });
  if (nextRefs.every((ref, index) => ref === currentRefs[index])) return shot;
  const video = shot.creationForm?.video;
  return {
    ...shot,
    mainRefs: nextRefs,
    creationForm: video
      ? { ...shot.creationForm, video: { ...video, refSubjects: nextRefs } }
      : shot.creationForm,
  };
}

import { invalidate } from '../utils/cache';
import { K } from '../utils/cacheKeys';
import { buildStoryboardRefFromAsset, getUploadedImageId, getUploadedImageUrl } from '../utils/storyboardReferenceAdapter';
import { applyStoryboardFinalization, dramaFinalizedCandidates } from '../utils/StoryboardFinalization';
import { areStoryboardMediaSame, mergeStoryboardMediaItems } from '../utils/storyboardMediaDedup';
import { mergeStoryboardMediaItems as mergeDisplayCandidates } from '../components/storyboard/StoryboardMediaItems';
import { insertStoryboardShot, moveStoryboardShot } from '../utils/storyboardShotUtils';
import useStoryboardTaskRecovery from '../hooks/useStoryboardTaskRecovery';
import { loadLocalImages, useLocalImageEditStore } from '../stores/LocalImageEdits';
import { accountImageEditScope } from '../utils/CreationEditScope';
import { enrichMainRefs, isBackendStoryboardId, makeStoryboardShot } from '../utils/storyboardDataAdapter';
import buildStoryboardPrompt from '../utils/buildStoryboardPrompt';
import { createStoryboardGenerationTracker } from '../utils/StoryboardGenerationTracker';
import { downloadBlob } from '../utils/downloadBlob';
import { prepareAssetDownload } from '../api/AssetDownloads.js';
import { createAssetDownloadStage, releaseAssetDownload, saveAssetDownload } from '../utils/AssetDownloadOutput.js';
import { storyboardVideoDownloadName } from '../utils/StoryboardDownloadName';
import { storyboardMediaType } from '../utils/storyboardMediaDedup';
import { startDownloadFeedback, triggerAnchorDownload } from '../utils/downloadFeedback';
import {
  BatchImageModal,
  BatchVideoModal,
  GenerateImagePanel,
  GenerateVideoPanel,
  PanelPromptInput,
  StoryboardContentArea,
  StoryboardEmptyState,
  StoryboardLoadingState,
  StoryboardShotList,
  StoryboardShotRowContent,
  StoryboardFinalizedTimeline,
  StoryboardCreationPanel,
  StoryboardMediaDetailModal,
  AIRegenerateStoryboardModal,
} from '../components/storyboard';

// ─── 后端/前端数据模型双向映射 ───────────────────────────────────────────────


// ─── 集数选择器（面包屑下拉）─────────────────────────────────────────────────

// ─── 生成分镜图面板 ────────────────────────────────────────────────────────────

// ─── 删除确认弹窗 ─────────────────────────────────────────────────────────────
// DeleteConfirmModal 已迁移至 ConfirmDialog 共享组件（接受 description 参数渲染镜头编号）

// 资产 category → 主体参考 _type：仅角色/场景/道具为真实主体类型，其余（分镜图/参考图/创作资产/本地上传）统一为 other
// ─── 角色 Tag（旁白列展示用）───────────────────────────────────────────────────

// ─── 旁白配音弹窗 ─────────────────────────────────────────────────────────────

// ─── 旁白配音列 ───────────────────────────────────────────────────────────────

// ─── (旧版内联编辑已废弃，保留以备参考) ─────────────────────────────────────

// ─── 主体参考列 ───────────────────────────────────────────────────────────────

// ─── 媒体列（分镜图 / 分镜视频）已迁移至 components/storyboard/MediaCol.jsx ─────────

// ─── 镜头编号列已迁移至 components/storyboard/ShotNumberColumn.jsx ───────────

// ─── 旁白配音列容器 ───────────────────────────────────────────────────────────

// ─── 主体参考列容器 ───────────────────────────────────────────────────────────

// 新增分镜默认数据由纯适配工具提供，页面只负责调用和提交。

const EMPTY_EPISODES = [];
const STORYBOARD_PAGE_SIZE = 10;

export default function StoryboardPage({ ownerId, projectId, projectName = '两只老虎的奇遇', projectRatio, chars = [], scenes = [], props = [], episodes = EMPTY_EPISODES, initialEpisodeIndex = null, onUnlockStep, onStartEdit,
  generationEntry, onGenerationEntryHandled, onEpisodesChange, archived = false }) {
  const localImageScopes = useLocalImageEditStore((state) => state.byScope);

  // 分镜主体参考可能同时包含角色、场景和道具；旁白列仍只使用 chars。
  const storyboardSubjects = useMemo(() => {
    const seen = new Set();
    return [...chars, ...scenes, ...props].filter((subject) => {
      const key = subject?.id;
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [chars, scenes, props]);

  // 页面级绑定修复需要知道主体类型；统一归一为前端闭合三值 char / scene / prop。
  const storyboardBindingSubjects = useMemo(() => [
    ...chars.map((subject) => ({ ...subject, type: 'char' })),
    ...scenes.map((subject) => ({ ...subject, type: 'scene' })),
    ...props.map((subject) => ({ ...subject, type: 'prop' })),
  ], [chars, scenes, props]);
  const storyboardSubjectsById = useMemo(
    () => buildDramaSubjectMap(storyboardBindingSubjects),
    [storyboardBindingSubjects],
  );
  const buildShotPrompt = useCallback(
    (shot) => buildStoryboardPrompt(shot, storyboardSubjectsById),
    [storyboardSubjectsById],
  );

  const [freshEpisodes, setFreshEpisodes] = useState(null);
  const activeEpisodes = freshEpisodes ?? episodes;
  const [shots, setShots] = useState([]);
  const [narratorVoice, setNarratorVoice] = useState(null);
  useEffect(() => {
    shots.forEach((shot) => { loadLocalImages(accountImageEditScope(`storyboard:${projectId}:${shot.id}`, ownerId)).catch(console.error); });
  }, [ownerId, projectId, shots]);
  const [voiceOverrides, setVoiceOverrides] = useState({});

  const globalVoiceParams = useMemo(() => {
    const subjectVoices = {};
    chars.forEach((character) => {
      if (character?.name && character?.voice_id) {
        const voice = {
          voice_id: character.voice_id,
          voice_name: character.voice_name || character.voiceName || character.voice_id,
          voice_preview_url: character.voice_preview_url || character.voicePreviewUrl || null,
        };
        subjectVoices[character.name] = voice;
        subjectVoices[character.id] = voice;
      }
    });
    return { ...subjectVoices, ...(narratorVoice ? { 旁白: narratorVoice } : {}), ...voiceOverrides };
  }, [chars, narratorVoice, voiceOverrides]);

  useEffect(() => {
    if (!projectId) {
      return undefined;
    }
    let cancelled = false;
    apiGetProjectVoiceSettings(projectId)
      .then((settings) => {
        if (cancelled) return;
        const narrator = settings?.narrator_voice || settings?.narratorVoice;
        const narratorId = settings?.narrator_voice_id || settings?.narratorVoiceId || narrator?.voice_id || narrator?.voiceId;
        if (narratorId) {
          setNarratorVoice({
            voice_id: narratorId,
            voice_name: settings?.narrator_voice_name || settings?.narratorVoiceName || narrator?.voice_name || narrator?.voiceName || narratorId,
            voice_preview_url: settings?.narrator_voice_preview_url || settings?.narratorVoicePreviewUrl || narrator?.voice_preview_url || narrator?.voicePreviewUrl || null,
          });
        } else {
          setNarratorVoice(null);
        }
      })
      .catch((error) => {
        console.warn('[StoryboardPage] 获取旁白全局音色失败:', error);
      });
    return () => { cancelled = true; };
  }, [projectId]);
  const [episode, setEpisode] = useState(() => {
    const idx = (initialEpisodeIndex != null && initialEpisodeIndex >= 0 && initialEpisodeIndex < activeEpisodes.length)
      ? initialEpisodeIndex : 0;
    return activeEpisodes[idx] ?? null;
  });
  const [dragId, setDragId] = useState(null);
  const generationEpisodeId = getEpisodeId(episode);
  const captureGenerationScope = useStoryboardGenerationScope(ownerId, projectId, generationEpisodeId);
  const [overId, setOverId] = useState(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [batchEpisodesOpen, setBatchEpisodesOpen] = useState(false);
  const [batchEpisodesBusy, setBatchEpisodesBusy] = useState(false);
  const [batchEpisodesProgress, setBatchEpisodesProgress] = useState({});
  const batchEpisodesRun = useRef(null);
  const [episodeGenerationError, setEpisodeGenerationError] = useState(false);
  const [isLoadingEpisode, setIsLoadingEpisode] = useState(() => shots.length === 0);
  const [hasLoadedEpisodeData, setHasLoadedEpisodeData] = useState(false);
  const [loadedEpisodeDataKey, setLoadedEpisodeDataKey] = useState(null);
  const [storyboardLoadError, setStoryboardLoadError] = useState(false);
  const appliedInitialEpisodeIndexRef = useRef(null);
  const deletedSubjectIdsRef = useRef(new Set());
  const deletedAssetIdsRef = useRef(new Set());
  const [episodeSnapshot, setEpisodeSnapshot] = useState(null);
  const episodeSnapshotRef = useRef(null);
  const publishEpisodeSnapshot = useCallback(snapshot => {
    episodeSnapshotRef.current = snapshot;
    setEpisodeSnapshot(snapshot);
  }, []);
  const episodeReadVersion = useRef(0);
  const mediaReadOrder = useRef({ started: 0, applied: 0, pending: new Map() });
  const generatingEpisodeRef = useRef(null);

  const shotListRef = useRef(null);
  const removeDeletedSubjectRefs = useCallback((shot) => {
    const deletedIds = deletedSubjectIdsRef.current;
    if (!shot?.mainRefs || deletedIds.size === 0) return shot;
    const nextRefs = shot.mainRefs.filter((ref) => {
      const subjectId = ref?.subjectId || ref?.subject_id;
      const refId = ref?.id;
      const assetId = ref?.assetId || ref?.asset_id;
      return !deletedIds.has(String(subjectId))
        && !deletedIds.has(String(refId))
        && !deletedAssetIdsRef.current.has(String(assetId));
    });
    return nextRefs.length === shot.mainRefs.length ? shot : { ...shot, mainRefs: nextRefs };
  }, []);

  const storyboardPageRef = useRef(null);
  const [activeShotId, setActiveShotId] = useState(null);

  useEffect(() => {
    function handleOutsideStoryboardClick(event) {
      if (storyboardPageRef.current?.contains(event.target)) return;
      if (event.target.closest('[role="dialog"], [data-storyboard-overlay="true"]')) return;
      setActiveShotId(null);
    }

    document.addEventListener('mousedown', handleOutsideStoryboardClick);
    return () => document.removeEventListener('mousedown', handleOutsideStoryboardClick);
  }, []);

  // 用户是否手动操作过（添加/删除分镜），如果操作过就不再展示智能分镜失败的错误态
  const [hasManuallyInteracted, setHasManuallyInteracted] = useState(false);

  const [loadingTextIndex, setLoadingTextIndex] = useState(0);
  const loadingTexts = ['正在智能分镜中', '请稍等', '等待时间大约5分钟', '请耐心等待'];

  useEffect(() => {
    if (!isGenerating) return;
    const timer = setInterval(() => {
      setLoadingTextIndex(prev => (prev + 1) % loadingTexts.length);
    }, 3000);
    return () => clearInterval(timer);
  }, [isGenerating, loadingTexts.length]);

  const [generatingImages, setGeneratingImages] = useState(false);
  const [generatingVideos, setGeneratingVideos] = useState(false);
  const [generatingImageShotIds, setGeneratingImageShotIds] = useState(new Set());
  const [generatingVideoShotIds, setGeneratingVideoShotIds] = useState(new Set());
  const beginMediaTask = useMemo(() => {
    let isCurrent;
    const guardSetter = (setter) => (update) => setter((prev) => isCurrent?.() ? update(prev) : prev);
    const begin = createStoryboardGenerationTracker({
      image: guardSetter(setGeneratingImageShotIds),
      video: guardSetter(setGeneratingVideoShotIds),
    });
    return (...args) => {
      isCurrent ??= captureGenerationScope();
      return begin(...args);
    };
  }, [captureGenerationScope]);
  const [showImageModal, setShowImageModal] = useState(false);
  const [showVideoModal, setShowVideoModal] = useState(false);
  const [downloadMode, setDownloadMode] = useState(false);
  const [selectedShotIds, setSelectedShotIds] = useState(new Set());
  // 单镜头生成面板
  const [imagePanel, setImagePanel] = useState(null); // { shot }
  const [videoPanel, setVideoPanel] = useState(null); // { shot, nextShot }
  const [genImageHistoryMap, setGenImageHistoryMap] = useState({}); // { [shotId]: generatedImages[] }
  const [genVideoHistoryMap, setGenVideoHistoryMap] = useState({}); // { [shotId]: generatedVideos[] }
  const [imageFormStateMap, setImageFormStateMap] = useState({}); // { [shotId]: image creation form state }
  const [videoFormStateMap, setVideoFormStateMap] = useState({}); // { [shotId]: video creation form state }
  const [videoCatalog, setVideoCatalog] = useState(null);
  const [videoCatalogAttempt, setVideoCatalogAttempt] = useState(0);
  const retryVideoCatalog = useCallback(() => setVideoCatalogAttempt(value => value + 1), []);
  const imageFormStateRef = useRef({});
  const videoFormStateRef = useRef({});
  const creationFormSaveTimersRef = useRef(new Map());
  const shotWriteHeadsRef = useRef(new Map());
  const storyboardSaveQueuesRef = useRef(new Map());
  const shotsRef = useRef(shots);
  const liveMaterialPreviewUrlsRef = useRef(new Map());
  const liveMaterialPreviewPendingIdsRef = useRef(new Set());
  useEffect(() => {
    shotsRef.current = shots;
  }, [shots]);

  useEffect(() => () => {
    liveMaterialPreviewUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    liveMaterialPreviewUrlsRef.current.clear();
  }, []);

  useEffect(() => subscribeModelConfig(generation => {
    if (generation === getAuthSessionGeneration()) retryVideoCatalog();
  }), [retryVideoCatalog]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    apiGetModels({ category: 'video', signal }).then(({ items, defaults, scenes }) => {
      if (signal.aborted) return;
      const { model } = resolveEffectiveDefaultModel(items, defaults, 'video');
      const models = normalizeStoryboardModelList(items, 'video', model?.modelRef);
      setVideoCatalog({ ownerId, attempt: videoCatalogAttempt, models, imageEditScenes: scenes, error: '' });
    }).catch(error => {
      if (signal.aborted || error.name === 'AbortError') return;
      setVideoCatalog({ ownerId, attempt: videoCatalogAttempt, models: [], error: `视频模型时长读取失败，请重试。${error.message}` });
    });
    return () => controller.abort();
  }, [ownerId, videoCatalogAttempt]);

  const currentVideoCatalog = videoCatalog?.ownerId === ownerId && videoCatalog?.attempt === videoCatalogAttempt ? videoCatalog : null;
  const videoModels = currentVideoCatalog?.models;
  const imageDirectory = useAvailableModels('image');
  const getShotDurationOptions = useCallback((shot) => {
    const form = videoFormStateRef.current[shot?.id]
      || videoFormStateMap[shot?.id]
      || shot?.creationForm?.video
      || {};
    const fullModels = (videoModels ?? []).filter((model) => (
      model.availableReferenceModes?.some((mode) => mode.value === VIDEO_REFERENCE_MODES.ALL)
    ));
    const selected = fullModels.find((model) => model.value === form.model || model.sourceModelIds?.includes(form.model))
      || fullModels.find((model) => model.is_default)
      || fullModels[0];
    const backendDuration = shot?.params?.duration || form.duration || null;
    const options = normalizeStoryboardDurationOptions([
      backendDuration,
      ...(selected?.durationRange || selected?.capabilities?.supported_durations || []),
    ].filter((value) => value != null && value !== ''));
    return options.length > 0 ? options : ['5s'];
  }, [videoFormStateMap, videoModels]);
  const [candidateMediaMap, setCandidateMediaMap] = useState({});
  const [pendingCandidateMap, setPendingCandidateMap] = useState({});
  const [finalizedMediaMap, setFinalizedMediaMap] = useState({});
  const [mediaLoadingMap, setMediaLoadingMap] = useState({});
  const mediaRequestVersionRef = useRef(new Map());
  const finalizationPendingRef = useRef(new Set());
  const [timelinePreviewMedia, setTimelinePreviewMedia] = useState(null);
  const [creationPanel, setCreationPanel] = useState(null); // { shot, tab }
  const [regenerateModalOpen, setRegenerateModalOpen] = useState(false);
  const [regenerateModalKey, setRegenerateModalKey] = useState(0);
  const [regenerateModalError, setRegenerateModalError] = useState('');
  const [reworkAnalysis, setReworkAnalysis] = useState(null);
  const [versionHistoryOpen, setVersionHistoryOpen] = useState(false);
  const versionRestoreRef = useRef(null);

  const generationViewKey = JSON.stringify([ownerId, projectId, generationEpisodeId]);
  useLayoutEffect(() => () => {
    mediaReadOrder.current = { started: 0, applied: 0, pending: new Map() };
    publishEpisodeSnapshot(null);
  }, [generationViewKey, publishEpisodeSnapshot]);
  const [previousGenerationViewKey, setPreviousGenerationViewKey] = useState(generationViewKey);
  // Reset before committing the new view, so recovery effects cannot be cleared afterwards.
  if (previousGenerationViewKey !== generationViewKey) {
    setPreviousGenerationViewKey(generationViewKey);
    setIsGenerating(false);
    setEpisodeGenerationError(false);
    setHasLoadedEpisodeData(false);
    setIsLoadingEpisode(true);
    setStoryboardLoadError(false);
    setShots([]);
    setRegenerateModalOpen(false);
    setReworkAnalysis(null);
    setVersionHistoryOpen(false);
    setGeneratingImages(false);
    setGeneratingVideos(false);
    setGeneratingImageShotIds(new Set());
    setGeneratingVideoShotIds(new Set());
    setPendingCandidateMap({});
    setCandidateMediaMap({});
    setFinalizedMediaMap({});
    setMediaLoadingMap({});
    setGenImageHistoryMap({});
    setGenVideoHistoryMap({});
    setImagePanel(null);
    setVideoPanel(null);
    setCreationPanel(null);
  }

  function addPendingCandidate(shotId, type, taskId, clientId = `pending-${type}-${shotId}-${Date.now()}`) {
    const item = { id: clientId, taskId, shotId, media_type: type, pending: true };
    setPendingCandidateMap((prev) => ({
      ...prev,
      [shotId]: [...(prev[shotId] || []).filter((candidate) => candidate.taskId !== taskId && candidate.id !== clientId), item],
    }));
    return clientId;
  }

  function removePendingCandidate(taskId, shotId) {
    setPendingCandidateMap((prev) => {
      const next = { ...prev };
      const removeFromList = (list) => list.filter((item) => item.taskId !== taskId && item.id !== taskId);
      if (shotId) {
        const remaining = removeFromList(next[shotId] || []);
        if (remaining.length > 0) next[shotId] = remaining;
        else delete next[shotId];
      } else {
        Object.keys(next).forEach((key) => {
          const remaining = removeFromList(next[key]);
          if (remaining.length > 0) next[key] = remaining;
          else delete next[key];
        });
      }
      return next;
    });
  }

  const hydrateCreationForms = useCallback(nextShots => {
    const backendImages = {};
    const backendVideos = {};
    (nextShots || []).forEach((shot) => {
      if (shot.creationForm?.image) backendImages[shot.id] = shot.creationForm.image;
      if (shot.creationForm?.video) backendVideos[shot.id] = shot.creationForm.video;
    });
    const preserveDirtyState = (backend, local) => Object.keys(backend).reduce((result, shotId) => {
      result[shotId] = (creationFormSaveTimersRef.current.has(shotId) || storyboardSaveQueuesRef.current.has(shotId)) && local[shotId]
        ? local[shotId]
        : backend[shotId];
      return result;
    }, { ...local });
    imageFormStateRef.current = preserveDirtyState(backendImages, imageFormStateRef.current);
    videoFormStateRef.current = preserveDirtyState(backendVideos, videoFormStateRef.current);
    setImageFormStateMap(imageFormStateRef.current);
    setVideoFormStateMap(videoFormStateRef.current);
  }, []);

  const queueShotMutation = useCallback((shot, persist) => {
    if (!shot?.revision || archived) return Promise.resolve(null);
    const shotId = shot.id;
    const session = getAuthSessionGeneration();
    const isCurrent = captureGenerationScope();
    const queues = storyboardSaveQueuesRef.current;
    const operation = (queues.get(shotId) ?? Promise.resolve()).catch(() => {}).then(async () => {
      if (session !== getAuthSessionGeneration()) return null;
      const latest = shotWriteHeadsRef.current.get(shotId);
      const head = latest?.revision >= shot.revision ? latest : shot;
      const saved = await persist(head);
      if (session !== getAuthSessionGeneration()) return null;
      if (!saved) return head;
      const next = { revision: saved.revision, creationDraft: saved.creationForm ?? head.creationDraft };
      shotWriteHeadsRef.current.set(shotId, next);
      if (isCurrent()) {
        const snapshot = episodeSnapshotRef.current;
        if (snapshot?.set && snapshot.set.id === saved.setId && snapshot.set.revision < saved.setRevision)
          publishEpisodeSnapshot({ ...snapshot, set: { ...snapshot.set, revision: saved.setRevision } });
        const syncSubjectRefs = queues.get(shotId) === operation && Array.isArray(saved.subjectIds);
        const applySaved = (item) => {
          const updated = { ...item, ...next };
          return syncSubjectRefs ? syncShotSubjectMainRefs(updated, saved.subjectIds, storyboardBindingSubjects) : updated;
        };
        setShots(previous => previous.map(item => item.id === shotId ? applySaved(item) : item));
        if (syncSubjectRefs) {
          setImagePanel(previous => previous?.shot?.id === shotId ? { ...previous, shot: applySaved(previous.shot) } : previous);
          setVideoPanel(previous => previous?.shot?.id === shotId ? { ...previous, shot: applySaved(previous.shot) } : previous);
          setCreationPanel(previous => previous?.shot?.id === shotId ? { ...previous, shot: applySaved(previous.shot) } : previous);
        }
        invalidate(K.projectOverview(projectId));
      }
      return saved;
    });
    queues.set(shotId, operation);
    void operation.catch(error => { if (isCurrent()) showGlobalToast(error.message, 'error'); }).finally(() => {
      if (queues.get(shotId) === operation) queues.delete(shotId);
    });
    return operation;
  }, [archived, captureGenerationScope, projectId, publishEpisodeSnapshot, storyboardBindingSubjects]);

  const queueShotPatch = useCallback((shot, buildFields) => queueShotMutation(shot, head => {
    const fields = buildFields(head);
    return Object.keys(fields).length ? apiPatchDramaShot(shot.id, { baseRevision: head.revision, fields }) : null;
  }), [queueShotMutation]);

  const scheduleCreationFormSave = useCallback((shot, input, fieldChanges = {}) => {
    const timers = creationFormSaveTimersRef.current;
    const pending = timers.get(shot.id);
    clearTimeout(pending?.id);
    const patch = { ...pending?.fields, ...fieldChanges };
    const submit = () => {
      timers.delete(shot.id);
      return queueShotPatch(shot, head => ({ ...patch,
        ...dramaCreationChanges(head.creationDraft, { ...input, subjects: storyboardBindingSubjects }),
      }));
    };
    timers.set(shot.id, { id: setTimeout(submit, 450), submit, fields: patch });
  }, [queueShotPatch, storyboardBindingSubjects]);

  const flushCreationFormSave = useCallback((shotId) => {
    const pending = creationFormSaveTimersRef.current.get(shotId);
    if (!pending) return storyboardSaveQueuesRef.current.get(shotId);
    clearTimeout(pending.id);
    return pending.submit();
  }, []);

  const getLatestShot = useCallback((shotId) => (
    shotsRef.current.find((item) => item.id === shotId) || null
  ), []);

  useEffect(() => {
    const session = getAuthSessionGeneration();
    const timers = creationFormSaveTimersRef.current;
    return () => {
      for (const pending of timers.values()) {
        clearTimeout(pending.id);
        if (session === getAuthSessionGeneration()) pending.submit();
      }
      timers.clear();
    };
  }, [ownerId, projectId]);

  const prepareShotView = useCallback(shot => {
    const { image, video } = shot.creationForm;
    return enrichMainRefs({ ...shot,
      mainRefs: shot.mainRefs.map(ref => {
        const subject = storyboardSubjectsById.get(ref.subjectId);
        return subject ? { ...ref, type: subject.type, name: subject.name } : ref;
      }),
      creationForm: {
        image: { ...image, prompt: showDramaPrompt(image.prompt, storyboardSubjectsById) },
        video: { ...video, prompt: showDramaPrompt(video.prompt, storyboardSubjectsById), frame_prompt: showDramaPrompt(video.frame_prompt, storyboardSubjectsById) },
      },
    }, storyboardBindingSubjects);
  }, [storyboardBindingSubjects, storyboardSubjectsById]);

function fallbackCandidates(shot) {
    if (!shot || typeof shot !== 'object') return [];
    const fallbackMedia = [shot.storyboardImage, shot.storyboardVideo].filter(Boolean);
    return fallbackMedia.map((media) => ({
      ...media,
      id: media.id || assetRefId(media),
      url: media.url,
      media_type: media.type?.startsWith('video') ? 'video' : 'image',
      is_finalized: true,
      source: media.source || 'storyboard-existing',
  }));
}

  const loadShotCandidates = useCallback(async currentShots => {
    const ids = currentShots.map(shot => shot.id).filter(id => isBackendStoryboardId(id) && !finalizationPendingRef.current.has(id));
    if (!ids.length) return {};
    const isCurrent = captureGenerationScope();
    const versions = mediaRequestVersionRef.current;
    const requestVersions = new Map(ids.map(id => {
      const version = (versions.get(id) ?? 0) + 1;
      versions.set(id, version);
      return [id, version];
    }));
    const currentIds = () => ids.filter(id => versions.get(id) === requestVersions.get(id));
    setMediaLoadingMap(prev => ({ ...prev, ...Object.fromEntries(ids.map(id => [id, true])) }));
    try {
      const lists = await apiListDramaShotCandidatesBatch(projectId, ids);
      if (!isCurrent()) return;
      const entries = currentIds().filter(id => Object.hasOwn(lists, id)).map(id => [id, lists[id]]);
      const candidates = Object.fromEntries(entries);
      const finalized = Object.fromEntries(entries.map(([id, items]) => [id, dramaFinalizedCandidates(items)]));
      setCandidateMediaMap(prev => ({ ...prev, ...candidates }));
      setFinalizedMediaMap(prev => ({ ...prev, ...finalized }));
      return candidates;
    } catch (error) {
      if (isCurrent()) showGlobalToast(error.message, 'error');
    } finally {
      if (isCurrent()) setMediaLoadingMap(prev => ({ ...prev, ...Object.fromEntries(currentIds().map(id => [id, false])) }));
    }
  }, [captureGenerationScope, projectId]);

  function loadMoreShots() {
    const snapshot = episodeSnapshot;
    if (snapshot?.episodeId !== generationEpisodeId || isGenerating) return;
    const visibleIds = new Set(shotsRef.current.map(shot => shot.id));
    const additions = snapshot.shots.filter(shot => !visibleIds.has(shot.id)).slice(0, STORYBOARD_PAGE_SIZE);
    if (!additions.length) return;
    const next = additions.map(prepareShotView);
    shotsRef.current = [...shotsRef.current, ...next];
    setShots(shotsRef.current);
    hydrateCreationForms(next);
    loadShotCandidates(next);
  }

  const refreshCandidateForShot = useCallback(async (shot, { signal } = {}) => {
    const backendId = shot?.backendId || shot?.id;
    if (!isBackendStoryboardId(backendId)) return;
    const isCurrent = captureGenerationScope();
    const setId = episodeSnapshotRef.current?.set?.id;
    const version = (mediaRequestVersionRef.current.get(shot.id) || 0) + 1;
    mediaRequestVersionRef.current.set(shot.id, version);
    const canPublish = () => !signal?.aborted && isCurrent() && episodeSnapshotRef.current?.set?.id === setId
      && mediaRequestVersionRef.current.get(shot.id) === version;
    try {
      const items = await apiListStoryboardMediaCandidates(projectId, backendId, { signal });
      if (!canPublish()) return;
      setCandidateMediaMap(prev => canPublish() ? {
        ...prev,
        [shot.id]: items,
      } : prev);
      setFinalizedMediaMap(prev => canPublish() ? { ...prev, [shot.id]: dramaFinalizedCandidates(items) } : prev);
      return items;
    } finally {
      if (canPublish()) setMediaLoadingMap(prev => canPublish() && prev[shot.id] ? { ...prev, [shot.id]: false } : prev);
    }
  }, [captureGenerationScope, projectId]);

  async function readSavedCandidate(shot, candidateId, signal) {
    const { snapshot, candidates, applied } = await refreshShotMedia(shot.id, { signal });
    // 若另一批已经发布了更新的同集快照，只确认写入回执，不覆盖更新的分镜。
    const sameSet = snapshot.set && episodeSnapshotRef.current?.set?.id === snapshot.set.id;
    const items = !applied && sameSet && getLatestShot(shot.id)
      ? await refreshCandidateForShot(shot, { signal })
      : candidates?.[shot.id];
    return items?.find(candidate => candidate.id === candidateId);
  }

  async function saveCandidateMedia(shotId, media) {
    const shot = getLatestShot(shotId);
    const assetId = assetRefId(media);
    if (!shot || !assetId || archived) return null;
    const isCurrent = captureGenerationScope();
    if (!isCurrent()) return null;
    await flushCreationFormSave(shotId);
    const receipt = await queueShotMutation(shot, head => apiCreateDramaShotCandidate(shotId, {
      baseRevision: head.revision, assetId, mediaType: storyboardMediaType(media),
      source: media.source === 'local-upload' ? 'project_upload' : 'library_selected',
    }));
    if (!receipt || !isCurrent()) return null;
    const saved = await readSavedCandidate(shot, receipt.id, getAuthRequestSignal());
    return isCurrent() ? saved ?? null : null;
  }

  const imageEditIntents = useRef(new Map());
  async function saveShotImageEdit(shotId, candidateId, file) {
    const shot = getLatestShot(shotId);
    const isCurrent = captureGenerationScope();
    if (!isCurrent() || !shot || !isBackendStoryboardId(candidateId) || archived || isGenerating) {
      throw new Error('当前图片缺少已保存的镜头候选，请刷新后重试');
    }
    const signal = getAuthRequestSignal();
    const key = JSON.stringify([ownerId, projectId, generationEpisodeId, shotId, candidateId]);
    const intents = imageEditIntents.current;
    let intent = intents.get(key);
    if (!intent) {
      const uploaded = await apiUploadCreationImage({ file, signal });
      intent = { requestId: crypto.randomUUID(), assetId: assetRefId(uploaded) };
      if (!intent.assetId) throw new Error('图片上传未返回资产编号');
      intents.set(key, intent);
    }
    try {
      if (!intent.receipt) {
        await flushCreationFormSave(shotId);
        if (!isCurrent()) throw new DOMException('镜头已切换', 'AbortError');
        intent.receipt = await queueShotMutation(shot, head => {
          intent.baseRevision ??= head.revision;
          return apiSaveDramaShotImageEdit(shotId, { requestId: intent.requestId, baseRevision: intent.baseRevision, candidateId, assetId: intent.assetId, signal });
        });
      }
      if (!intent.receipt || !isCurrent()) throw new DOMException('镜头已切换', 'AbortError');
      const saved = await readSavedCandidate(shot, intent.receipt.id, signal);
      if (!isCurrent()) throw new DOMException('镜头已切换', 'AbortError');
      if (!saved?.url) throw new Error('编辑图片已保存，等待分镜候选读回');
      intents.delete(key);
      return saved;
    } catch (error) {
      if (!intent.receipt && error.status >= 400 && error.status < 500 && ![401, 403, 408, 429].includes(error.status)) intents.delete(key);
      throw error;
    }
  }

  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    apiGetEpisodes(projectId, { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      setFreshEpisodes(data);
      onEpisodesChange?.(projectId, data);
    }).catch(error => {
      if (!controller.signal.aborted) showGlobalToast(error.message, 'error');
    });
    return () => controller.abort();
  }, [onEpisodesChange, ownerId, projectId]);

  const publishStoryboard = useCallback((snapshot, episodeId, limit) => {
    ++episodeReadVersion.current;
    const before = new Map(episodeSnapshotRef.current?.shots.map(shot => [shot.id, shot]));
    const visible = new Map(shotsRef.current.map(shot => [shot.id, shot]));
    const next = snapshot.shots.slice(0, limit).map(shot =>
      visible.has(shot.id) && shot === before.get(shot.id) ? visible.get(shot.id) : prepareShotView(shot));
    // 生成回执可以推进镜头版本。较早的表单写头不能再成为下一次编辑的 baseRevision。
    const heads = shotWriteHeadsRef.current;
    for (const shot of snapshot.shots) if (heads.get(shot.id)?.revision < shot.revision) heads.delete(shot.id);
    publishEpisodeSnapshot({ ...snapshot, episodeId });
    shotsRef.current = next;
    setShots(next);
    hydrateCreationForms(next.filter(shot => shot !== visible.get(shot.id)));
    setLoadedEpisodeDataKey(episodeId);
    setHasLoadedEpisodeData(true);
    setIsLoadingEpisode(false);
    setStoryboardLoadError(false);
    return next;
  }, [hydrateCreationForms, prepareShotView, publishEpisodeSnapshot]);

  const applyEpisodeStoryboard = useCallback((snapshot, episodeId, limit = STORYBOARD_PAGE_SIZE) =>
    loadShotCandidates(publishStoryboard(snapshot, episodeId, limit)), [loadShotCandidates, publishStoryboard]);

  // 一次分集元数据读取期间收集完成的镜头。开始读候选后，新回执另开一批。
  function refreshShotMedia(shotId, { signal, setId } = {}) {
    return readMediaBatch(new Set([shotId]), signal, setId);
  }

  function readMediaBatch(targets, signal, setId) {
    signal?.throwIfAborted();
    const order = mediaReadOrder.current;
    const pending = order.pending.get(setId);
    if (pending) {
      for (const id of targets) pending.targets.add(id);
      return pending.result;
    }
    const isCurrent = captureGenerationScope();
    const version = ++order.started;
    const startedSetId = episodeSnapshotRef.current?.set?.id;
    const canApply = snapshot => {
      signal?.throwIfAborted();
      if (!isCurrent()) throw new DOMException('分集已切换', 'AbortError');
      const current = episodeSnapshotRef.current?.set;
      if (setId !== undefined && (snapshot.set?.id !== setId || current?.id !== setId)) return false;
      if (snapshot.set?.id !== current?.id) return startedSetId === current?.id && version > order.applied;
      return !current || snapshot.set.revision > current.revision
        || (snapshot.set.revision === current.revision && version > order.applied);
    };
    const superseded = snapshot => {
      const current = episodeSnapshotRef.current;
      // 其他镜头的保存可能只推进了 set.revision。目标仍落后时，同一版本仅补读一次。
      if (!setId && current?.set && snapshot.set?.id === current.set.id) {
        const revisions = new Map(current.shots.map(shot => [shot.id, shot.revision]));
        if (snapshot.shots.some(shot => targets.has(shot.id) && shot.revision > revisions.get(shot.id)))
          return readMediaBatch(targets, signal, current.set.id);
      }
      return { snapshot, applied: false };
    };
    const result = apiGetDramaStoryboard(generationEpisodeId, { signal, setId })
      .finally(() => order.pending.delete(setId))
      .then(async metadata => {
        if (!canApply(metadata)) return superseded(metadata);
        const previous = episodeSnapshotRef.current;
        const limit = Math.max(STORYBOARD_PAGE_SIZE, shotsRef.current.length);
        const { snapshot, candidates } = await apiResolveDramaStoryboardChanges(projectId, generationEpisodeId, metadata, {
          targets, previous, limit, setId, signal,
        });
        if (!canApply(snapshot)) return superseded(snapshot);
        order.applied = Math.max(order.applied, version);
        const retained = new Set(snapshot.shots.map(shot => shot.id));
        const removed = (episodeSnapshotRef.current?.shots ?? []).map(shot => shot.id).filter(id => !retained.has(id));
        publishStoryboard(snapshot, generationEpisodeId, Math.max(limit, shotsRef.current.length));
        const entries = Object.entries(candidates);
        const versions = mediaRequestVersionRef.current;
        for (const id of [...removed, ...Object.keys(candidates)]) versions.set(id, (versions.get(id) ?? 0) + 1);
        const merge = values => prev => {
          const updated = { ...prev, ...Object.fromEntries(values) };
          for (const id of removed) delete updated[id];
          return updated;
        };
        setCandidateMediaMap(merge(entries));
        setFinalizedMediaMap(merge(entries.map(([id, items]) => [id, dramaFinalizedCandidates(items)])));
        setMediaLoadingMap(merge(entries.map(([id]) => [id, false])));
        return { snapshot, candidates, applied: true };
      });
    order.pending.set(setId, { targets, result });
    return result;
  }

  const shotMediaTasks = useDramaShotMedia({ projectId, episodeId: generationEpisodeId, ownerId, apply: async (task, signal) => {
    const isCurrent = captureGenerationScope();
    const checkScope = () => {
      signal.throwIfAborted();
      if (!isCurrent()) throw new DOMException('分集已切换', 'AbortError');
    };
    checkScope();
    const output = Array.isArray(task.output) ? task.output.find(row => row.shotId === task.itemId) : task.output;
    const ids = output?.candidateIds ?? (output?.candidateId ? [output.candidateId] : []);
    const { snapshot, candidates, applied } = await refreshShotMedia(task.itemId, { signal });
    checkScope();
    const setId = snapshot.set?.id;
    if (!ids.length) {
      const getCurrentShot = () => {
        const current = episodeSnapshotRef.current;
        return setId && current?.set?.id === setId ? current.shots.find(shot => shot.id === task.itemId) : undefined;
      };
      if (!applied && getCurrentShot()) {
        const refreshed = await refreshShotMedia(task.itemId, { signal, setId });
        checkScope();
        const currentShot = getCurrentShot();
        if (!refreshed.applied && currentShot) {
          const refreshedShot = refreshed.snapshot.set?.id === setId
            ? refreshed.snapshot.shots.find(shot => shot.id === task.itemId) : undefined;
          if (currentShot.revision !== refreshedShot?.revision || !areStoryboardValuesEqual(currentShot.audioClips, refreshedShot?.audioClips))
            throw new Error('生成已完成，等待分镜结果读回');
        }
      }
      return null;
    }
    if (!snapshot.shots.some(shot => shot.id === task.itemId)) return null;
    const visibleShot = setId && episodeSnapshotRef.current?.set?.id === setId ? getLatestShot(task.itemId) : null;
    const items = candidates?.[task.itemId] ?? (visibleShot ? await refreshCandidateForShot(visibleShot, { signal })
      : await apiListStoryboardMediaCandidates(projectId, task.itemId, { signal }));
    checkScope();
    const result = items?.find(item => ids.includes(item.id));
    if (!result) throw new Error('生成已完成，等待分镜候选读回');
    return result;
  } });

  async function editShotVideo(shotId, candidate, type, changes) {
    if (archived || isGenerating) return null;
    const shot = getLatestShot(shotId);
    if (!shot?.revision || !isBackendStoryboardId(candidate.id)) throw new Error('当前视频缺少已保存的镜头候选，请刷新后重试');
    const command = { candidateId: candidate.id, ...changes };
    const completed = await shotMediaTasks.run(shotId, type, async () => {
      const saved = await flushCreationFormSave(shotId);
      return { ...command, baseRevision: saved?.revision ?? shotWriteHeadsRef.current.get(shotId)?.revision ?? shot.revision };
    });
    if (!completed) return null;
    if (Object.entries(command).some(([field, value]) => JSON.stringify(value) !== JSON.stringify(completed.mediaInput[field]))) {
      showToast('已读回先前视频操作，请再次提交当前选择', 'info');
      return null;
    }
    return completed.view;
  }

  async function generateShotVideoEdit(shotId, candidate, options) {
    const shot = getLatestShot(shotId);
    if (archived || isGenerating || !shot?.revision || !isBackendStoryboardId(candidate.id)) {
      throw new Error('当前视频缺少已保存的镜头候选，请刷新后重试');
    }
    const command = { candidateId: candidate.id, ...options };
    const result = await shotMediaTasks.run(shotId, 'video-edit', async () => {
      const saved = await flushCreationFormSave(shotId);
      return { ...command, baseRevision: saved?.revision ?? shotWriteHeadsRef.current.get(shotId)?.revision ?? shot.revision };
    }, { announce: false, propagateError: true, recoverOriginal: !options, describe: options && (() => ({ selection: command })) });
    if (!options) {
      if (result) showGlobalToast('原视频编辑结果已读回，可在镜头候选查看', 'success');
      return null;
    }
    if (!result?.view?.url) throw new Error('视频编辑结果仍待读取，请查询原任务');
    showGlobalToast('编辑视频已添加到镜头候选', 'success');
    return { video_url: result.view.url };
  }

  async function generateShotImageEdit(shotId, candidate, options) {
    const shot = getLatestShot(shotId);
    const sourceId = assetRefId(candidate);
    if (archived || isGenerating || !shot?.revision || !sourceId || !isBackendStoryboardId(candidate.id)) {
      throw new Error('当前图片缺少已保存的镜头候选，请刷新后重试');
    }
    const source = { id: sourceId, width: candidate.width, height: candidate.height };
    const result = await shotMediaTasks.run(shotId, 'image-edit', async (signal, details) => {
      const { routeMode, modelRef, parameters: command } = await prepareImageEditCommand(source, { signal }, details.edit);
      const { operation, prompt, imageAssetId, ...parameters } = command;
      if (imageAssetId !== sourceId) throw new Error('图片编辑原件已变更，请重新选择候选');
      const saved = await flushCreationFormSave(shotId);
      return { candidateId: candidate.id, editMode: options.mode, instruction: prompt, parameters,
        ...(routeMode !== 'scene' && { modelRef }),
        ...((operation === 'outpaint' || operation === SMART_UPSCALE_OPERATION) && { operation }),
        baseRevision: saved?.revision ?? shotWriteHeadsRef.current.get(shotId)?.revision ?? shot.revision };
    }, {
      announce: false,
      propagateError: true,
      recoverOriginal: !options,
      describe: options && (async signal => {
        const edit = await resolveImageEditSelection(source, { ...options, signal });
        const selection = await describeDramaShotImageEdit(candidate.id, options.mode, edit);
        return { edit, selection };
      }),
    });
    if (!options) {
      if (result) showGlobalToast('原图片编辑结果已读回，可在镜头候选查看', 'success');
      return null;
    }
    if (!result?.view?.url) throw new Error('原图片任务仍在处理中，请查询镜头候选');
    showGlobalToast('编辑图片已添加到镜头候选', 'success');
    return { ...result.view, originalUrl: result.view.url };
  }

  function generateShotAudio(shot) {
    if (archived || isGenerating) return;
    void shotMediaTasks.run(shot.id, 'audio', async signal => {
      const saved = await flushCreationFormSave(shot.id);
      const current = getLatestShot(shot.id);
      const { items, defaultModelRef } = await apiListWorkbenchAudioModels('tts', { signal });
      const model = items.find(item => item.modelRef === defaultModelRef) ?? items[0];
      if (!model) throw new Error('暂无可用配音模型');
      return { baseRevision: saved?.revision ?? current.revision, modelRef: model.modelRef };
    });
  }

  async function generateShotVisual(shot, type, params, { propagateError = false, onAccepted, batch } = {}) {
    if (!shot || archived || isGenerating) return null;
    const completed = await shotMediaTasks.run(shot.id, type, async signal => {
      // 先捕获本次保存对应的主参考列和版本，等待保存时发生的下一次编辑不能借用本次参数。
      const current = batch?.latestShot(shot);
      const batchVideo = batch?.video;
      const head = current && shotWriteHeadsRef.current.get(shot.id);
      const saved = await flushCreationFormSave(shot.id);
      const options = { ...params, promptOverride: writeDramaPrompt(params.promptOverride, storyboardBindingSubjects) };
      const base = current ? (head?.revision >= current.revision ? head : current) : getLatestShot(shot.id) ?? shot;
      const persisted = saved?.revision >= base.revision ? saved : base;
      const creationDraft = persisted.creationDraft ?? persisted.creationForm ?? base.creationDraft;
      if (!options.inputReferences && creationDraft?.references && (batchVideo || params.imageParameters?.allowedInputImageTypes)) {
        options.inputReferences = shotInputReferences(current ?? base, creationDraft,
          imageFormStateRef.current[shot.id], videoFormStateRef.current[shot.id],
          batchVideo?.model, batchVideo?.subjects ?? storyboardSubjectsById);
      }
      if (batchVideo) {
        const plan = chooseBatchStoryboardVideoMode({ ...current, creationDraft }, batchVideo.model, batchVideo.subjects, params.sound, globalVoiceParams);
        if (!plan) return null;
        Object.assign(options, plan);
        const audioRefs = plan.mode === 'full' ? creationDraft?.references?.filter(ref => ref.mediaType === 'audio') : undefined;
        if (audioRefs?.length) {
          const byAssetId = new Map([
            ...(current.creationForm?.video?.refAudios ?? []),
            ...(videoFormStateRef.current[shot.id]?.refAudios ?? []),
          ].map(item => [item.assetId, item]));
          options.audioReferences = audioRefs.map(({ assetId }) => byAssetId.get(assetId) ?? { assetId });
        }
      }
      const input = type === 'image' ? dramaShotImageInput(options, projectRatio) : await dramaShotVideoInput(options, projectRatio, signal);
      return { ...input, baseRevision: Math.max(base.revision, saved?.revision ?? 0) };
    }, { announce: false, propagateError, onAccepted, recoverOriginal: batch?.recoverOriginal });
    return completed?.view ?? null;
  }

  useEffect(() => {
    if (!projectId || !generationEpisodeId) return;
    const controller = new AbortController();
    const version = ++episodeReadVersion.current;
    apiReadDramaStoryboard(projectId, generationEpisodeId, { signal: controller.signal }).then(snapshot => {
      if (!controller.signal.aborted && episodeReadVersion.current === version) applyEpisodeStoryboard(snapshot, generationEpisodeId);
    }).catch(error => {
      if (controller.signal.aborted || episodeReadVersion.current !== version) return;
      showGlobalToast(error.message, 'error');
      setLoadedEpisodeDataKey(generationEpisodeId);
      setHasLoadedEpisodeData(true);
      setIsLoadingEpisode(false);
      setStoryboardLoadError(true);
    });
    return () => controller.abort();
  }, [applyEpisodeStoryboard, generationEpisodeId, ownerId, projectId]);

  // 当主体数据变化时（如主体页修改了定稿图），一次性用三类主体重新富化已有 shots。
  useEffect(() => {
    if (!storyboardSubjects.length) return;
    const frameId = requestAnimationFrame(() => {
      setShots(prev => prev.map(shot => enrichMainRefs({ ...shot }, storyboardSubjects)));
    });
    return () => cancelAnimationFrame(frameId);
  }, [storyboardSubjects]);

  // Seedance 的展示地址可能是短时受控下载链接，img 请求无法附带 Bearer Token。
  // 分镜快照只保存素材身份；每次刷新后用已鉴权的请求重新取图，生成 Blob URL 供当前页面展示。
  useEffect(() => {
    const pendingAssetIds = [...new Set(shots
      .flatMap((shot) => shot.mainRefs || [])
      .filter((ref) => needsLiveMaterialPreview(ref))
      .map((ref) => ref.assetId || ref.asset_id || ref.id)
      .filter((assetId) => (
        assetId
        && !liveMaterialPreviewUrlsRef.current.has(String(assetId))
        && !liveMaterialPreviewPendingIdsRef.current.has(String(assetId))
      )))];
    if (pendingAssetIds.length === 0) return undefined;

    let cancelled = false;
    pendingAssetIds.forEach((assetId) => liveMaterialPreviewPendingIdsRef.current.add(String(assetId)));
    Promise.all(pendingAssetIds.map(async (assetId) => {
      try {
        const { asset, previewUrl } = await apiGetLiveMaterialPreview(assetId);
        if (!previewUrl) return;
        if (cancelled) {
          URL.revokeObjectURL(previewUrl);
          return;
        }
        liveMaterialPreviewUrlsRef.current.set(String(assetId), previewUrl);
        const detail = asset || {};
        setShots((previous) => previous.map((shot) => (
          applySeedancePreviewToShot(shot, assetId, previewUrl, detail)
        )));
        // 创作面板优先读取 videoFormStateMap，必须与镜头快照同时替换过期 URL。
        // 这是纯展示态更新，不调用表单保存队列，Blob URL 不会被写回后端。
        setVideoFormStateMap((previous) => {
          let changed = false;
          const next = { ...previous };
          Object.entries(previous).forEach(([shotId, form]) => {
            if (!Array.isArray(form?.refSubjects)) return;
            const nextRefs = applySeedancePreviewToShot(
              { mainRefs: form.refSubjects, creationForm: { video: form } },
              assetId,
              previewUrl,
              detail,
            ).mainRefs;
            if (nextRefs === form.refSubjects) return;
            changed = true;
            next[shotId] = { ...form, refSubjects: nextRefs };
          });
          if (changed) videoFormStateRef.current = next;
          return changed ? next : previous;
        });
        setVideoPanel((previous) => {
          if (!previous?.shot) return previous;
          const nextShot = applySeedancePreviewToShot(previous.shot, assetId, previewUrl, detail);
          return nextShot === previous.shot ? previous : { ...previous, shot: nextShot };
        });
        setCreationPanel((previous) => {
          if (!previous?.shot) return previous;
          const nextShot = applySeedancePreviewToShot(previous.shot, assetId, previewUrl, detail);
          return nextShot === previous.shot ? previous : { ...previous, shot: nextShot };
        });
      } catch (error) {
        console.warn('[StoryboardPage] 刷新 Seedance 素材预览失败:', error);
      } finally {
        liveMaterialPreviewPendingIdsRef.current.delete(String(assetId));
      }
    }));

    return () => {
      cancelled = true;
    };
  }, [shots]);

  // 主体页删除主体后，当前分镜页不能继续展示旧主体引用。
  // Home 的共享主体列表随后会刷新；这里先即时移除本地引用，避免出现旧图或空占位。
  useEffect(() => {
    const handleSubjectDeleted = (event) => {
      const deletedProjectId = event.detail?.projectId;
      const deletedSubjectId = event.detail?.subjectId;
      if (!deletedSubjectId || (deletedProjectId && deletedProjectId !== projectId)) return;
      deletedSubjectIdsRef.current.add(String(deletedSubjectId));
      const deletedAssetIds = new Set((event.detail?.assetIds || []).map((id) => String(id)));
      deletedAssetIds.forEach((id) => deletedAssetIdsRef.current.add(id));
      setShots((prev) => prev.map((shot) => {
        const currentRefs = shot.mainRefs || [];
        const nextRefs = currentRefs.filter((ref) => {
          const refSubjectId = ref?.subjectId
            || ref?.subject_id
            || ((ref?.type === 'char' || ref?.type === 'scene' || ref?.type === 'prop') ? ref.id : null);
          const refAssetId = ref?.assetId || ref?.asset_id;
          const refId = ref?.id;
          // 部分旧分镜数据会把主体引用归一成 type=image，主体 ID仍保留在 ref.id；
          // 删除主体事件已明确限定了目标，因此这里无需再依赖 type 判断。
          const belongsToDeletedSubject = String(refSubjectId) === String(deletedSubjectId)
            || String(refId) === String(deletedSubjectId);
          const usesDeletedAsset = (refAssetId != null && deletedAssetIds.has(String(refAssetId)))
            || (refAssetId == null && refId != null && deletedAssetIds.has(String(refId)));
          return !belongsToDeletedSubject && !usesDeletedAsset;
        });
        return nextRefs.length === currentRefs.length ? shot : { ...shot, mainRefs: nextRefs };
      }));
    };
    window.addEventListener('subject:deleted', handleSubjectDeleted);
    return () => window.removeEventListener('subject:deleted', handleSubjectDeleted);
  }, [projectId]);

  // 资产库直接删除主体图片时，只移除引用了该资产的主体参考图；
  // 同一主体可能还有其他参考图，不能按 subjectId 整体清空。
  useEffect(() => {
    const handleAssetsDeleted = (event) => {
      const deletedProjectId = event.detail?.projectId;
      if (deletedProjectId && deletedProjectId !== projectId) return;
      const deletedIds = new Set((event.detail?.assetIds || []).map((id) => String(id)));
      if (deletedIds.size === 0) return;
      deletedIds.forEach((id) => deletedAssetIdsRef.current.add(id));
      setShots((prev) => prev.map((shot) => {
        const currentRefs = shot.mainRefs || [];
        const nextRefs = currentRefs.filter((ref) => {
          const assetId = ref?.assetId || ref?.asset_id;
          return !assetId || !deletedIds.has(String(assetId));
        });
        return nextRefs.length === currentRefs.length ? shot : { ...shot, mainRefs: nextRefs };
      }));
    };
    window.addEventListener('project-assets:deleted', handleAssetsDeleted);
    return () => window.removeEventListener('project-assets:deleted', handleAssetsDeleted);
  }, [projectId]);


  useEffect(() => {
    if (activeEpisodes.length > 0 && !activeEpisodes.some(ep => getEpisodeId(ep) === getEpisodeId(episode))) {
      const frameId = requestAnimationFrame(() => setEpisode(activeEpisodes[0]));
      return () => cancelAnimationFrame(frameId);
    }
    const currentEpisode = activeEpisodes.find(ep => getEpisodeId(ep) === getEpisodeId(episode));
    if (currentEpisode && currentEpisode !== episode) {
      const frameId = requestAnimationFrame(() => setEpisode(currentEpisode));
      return () => cancelAnimationFrame(frameId);
    }
  }, [activeEpisodes, episode]);

  // 从项目总览点击剧集卡片进入时，按卡片传入的索引定位对应分集；
  // 分集数据异步到达后也要重新应用目标索引，避免默认停留在第一集。
  useEffect(() => {
    if (initialEpisodeIndex == null || initialEpisodeIndex < 0 || initialEpisodeIndex >= activeEpisodes.length) return;
    if (appliedInitialEpisodeIndexRef.current === initialEpisodeIndex) return;
    appliedInitialEpisodeIndexRef.current = initialEpisodeIndex;
    const targetEpisode = activeEpisodes[initialEpisodeIndex];
    if (!targetEpisode || getEpisodeId(targetEpisode) === getEpisodeId(episode)) return;
    const frameId = requestAnimationFrame(() => setEpisode(targetEpisode));
    return () => cancelAnimationFrame(frameId);
  }, [initialEpisodeIndex, activeEpisodes, episode]);

  function showToast(msg, type = 'success', options) {
    showGlobalToast(msg, type, options);
  }

  const handleStoryboardVoiceChange = useCallback(async (role, voice, character) => {
    const voiceId = voice?.voice_id || null;
    try {
      if (role === '旁白') {
        await apiUpdateProjectVoiceSettings(projectId, { narrator_voice_id: voiceId });
      } else if (character?.id) {
        await apiUpdateSubject(projectId, character.id, { voice_id: voiceId });
      } else {
        throw new Error('未找到对应的配音角色');
      }
      const nextVoice = voice ? {
        voice_id: voiceId,
        voice_name: voice.voice_name || voiceId,
        voice_preview_url: voice.voice_preview_url || null,
      } : null;
      setVoiceOverrides((previous) => ({
        ...previous,
        [role]: nextVoice,
        ...(character ? { [character.id]: nextVoice } : {}),
      }));
      if (role === '旁白') setNarratorVoice(nextVoice);
      showToast('音色保存成功');
      return true;
    } catch (error) {
      console.error('[StoryboardPage] 保存全局音色失败:', error);
      showToast(error?.message || (role === '旁白' ? '旁白音色保存失败，请稍后重试' : '角色音色保存失败，请稍后重试'), 'error');
      return false;
    }
  }, [projectId]);

  // 继续读取项目中的原任务，视频最多 3600 秒，分镜和图片最多 3000 秒。
  async function pollTask(taskId, maxPolls, isCurrent) {
    for (let i = 0; i < maxPolls; i++) {
      await new Promise(resolve => setTimeout(resolve, 3000));
      if (!isCurrent()) throw new Error('已离开原生成页面，任务保留待恢复');
      const task = await apiGetScriptTask(projectId, taskId);
      if (!isCurrent()) throw new Error('已离开原生成页面，任务保留待恢复');
      if (task.id !== taskId || task.projectId !== projectId) throw new Error('分镜任务响应与原编号不符');
      if (!['pending', 'running'].includes(task.state)) return task;
    }
    throw new Error('任务查询超时，已保留任务，请重新进入当前分集恢复查询，请勿重复生成');
  }

  const recoverStoryboardTask = useCallback(async (episodeId, isCurrent) => {
    const snapshot = await apiReadDramaStoryboard(projectId, episodeId);
    if (isCurrent()) applyEpisodeStoryboard(snapshot, episodeId);
  }, [applyEpisodeStoryboard, projectId]);

  const recoverMediaTask = useCallback(async ({ shotId, taskId, type, candidateIds }, isCurrent) => {
    const items = await apiListStoryboardMediaCandidates(projectId, shotId);
    if (!isCurrent()) return;
    const ids = new Set(candidateIds);
    const saved = items.filter(item => ids.has(item.id) && item.taskId === taskId && item.media_type === type);
    if (saved.length !== ids.size || saved.some(item => !item.url)) throw new Error('生成已完成，等待分镜候选读回');
    setCandidateMediaMap(previous => isCurrent() ? {
      ...previous, [shotId]: mergeStoryboardMediaItems(previous[shotId] ?? [], saved),
    } : previous);
    const setHistory = type === 'video' ? setGenVideoHistoryMap : setGenImageHistoryMap;
    setHistory(previous => isCurrent() ? {
      ...previous,
      [shotId]: mergeStoryboardMediaItems(previous[shotId] ?? [], saved.map(item => ({
        ...item, settled: item.is_finalized,
      }))),
    } : previous);
  }, [projectId]);

  useStoryboardTaskRecovery({
    projectId,
    ownerId,
    captureGenerationScope,
    episode,
    pollTask,
    showToast,
    setIsGenerating,
    setEpisodeGenerationError,
    beginMediaTask,
    addPendingCandidate,
    removePendingCandidate,
    setGenVideoHistoryMap,
    setGenImageHistoryMap,
    onStoryboardRecovered: recoverStoryboardTask,
    onMediaRecovered: recoverMediaTask,
  });

  async function startBatchVisual(type, params, videoModel) {
    const BATCH_CONCURRENCY = { image: 5, video: 5 };
    const concurrency = BATCH_CONCURRENCY[type] ?? 1;
    if (archived || isGenerating || generatingImages || generatingVideos) return;
    const isCurrent = captureGenerationScope();
    if (!isCurrent()) return;
    const setBusy = type === 'image' ? setGeneratingImages : setGeneratingVideos;
    setBusy(true);
    let completed = 0;
    let pending = 0;
    try {
      const pendingIds = new Set(getDramaShotMediaTasks(projectId, generationEpisodeId, ownerId)
        .filter(task => task.type === type).map(task => task.shotId));
      let snapshotShots, visible, byId;
      const batch = {
        recoverOriginal: pendingIds.size > 0,
        video: videoModel && !pendingIds.size ? {
          model: videoModel,
          subjects: new Map(storyboardBindingSubjects.map(subject => [subject.id, subject])),
        } : null,
        latestShot(target) {
          const latest = episodeSnapshotRef.current?.shots;
          if (snapshotShots !== latest || visible !== shotsRef.current) {
            snapshotShots = latest;
            visible = shotsRef.current;
            byId = new Map(snapshotShots?.map(shot => [shot.id, shot]));
            for (const shot of visible) byId.set(shot.id, shot);
          }
          return byId.get(target.id) ?? target;
        },
      };
      const targets = (episodeSnapshot?.shots ?? shots).filter(shot => pendingIds.size ? pendingIds.has(shot.id)
        : !params.only_undrafted || !(type === 'image' ? shot.finalImageCandidateId : shot.finalVideoCandidateId));
      let skipped = 0; // 排队恢复时，其他入口可能已处理并清理原任务。
      const failures = new Map();
      const countResult = (shot, result, error) => {
        if (result) {
          completed++;
          return;
        }
        const waiting = isCurrent() && getDramaShotMediaTasks(projectId, generationEpisodeId, ownerId)
          .some(task => task.shotId === shot.id && task.type === type);
        if (waiting) pending++;
        else if (batch.recoverOriginal && !error) skipped++;
        if (!error?.message) return;
        if (waiting && error.status === 503 && (error.isFallbackMessage || error.message === error.code)) return;
        reportError(error);
        if (waiting && error.status !== 503) return;
        const numbers = failures.get(error.message) ?? [];
        numbers.push(shot.shotNumber ?? shot.number);
        failures.set(error.message, numbers);
      };
      const inFlight = new Set();
      let storageFailed = false;
      const reportError = error => {
        if (error.code === 'TASK_STORAGE') storageFailed = true;
        if (isCurrent()) showToast(error.message, 'error', { compact: true });
      };
      try {
        for (const shot of targets) {
          if (inFlight.size >= concurrency) await Promise.race(inFlight);
          if (!isCurrent() || storageFailed) break;
          let onAccepted;
          const acceptedPromise = new Promise(resolve => { onAccepted = resolve; });
          const taskPromise = generateShotVisual(shot, type, params, { propagateError: true, onAccepted, batch })
            .then(result => countResult(shot, result), error => countResult(shot, null, error))
            .catch(reportError)
            .finally(() => inFlight.delete(taskPromise));
          inFlight.add(taskPromise);
          await Promise.race([acceptedPromise, taskPromise]);
        }
      } finally {
        if (inFlight.size) await Promise.allSettled(inFlight);
      }
      if (isCurrent()) {
        const failed = targets.length - completed - pending - skipped;
        const summary = `已生成 ${completed} 个，失败 ${failed} 个，结果待确认 ${pending} 个`;
        const details = Array.from(failures, ([message, numbers]) => {
          const shotNumbers = numbers.sort((a, b) => a - b).join('、');
          return shotNumbers ? `镜头 ${shotNumbers}：${message}` : message;
        });
        if (details.length) showToast([summary, ...details].join('；'), 'warning', { compact: true });
        else showToast(summary, failed || pending ? 'warning' : 'success');
      }
    } catch (error) {
      if (isCurrent()) showToast(error.message, 'error');
    } finally {
      if (isCurrent()) setBusy(false);
    }
  }

  /* ── 批量下载模式 ── */
  function enterDownloadMode() {
    setDownloadMode(true);
    setSelectedShotIds(new Set());
  }

  function exitDownloadMode() {
    setDownloadMode(false);
    setSelectedShotIds(new Set());
  }

  function toggleSelectAll() {
    setSelectedShotIds(prev => {
      if (prev.size === shots.length) return new Set();
      return new Set(shots.map(s => s.id));
    });
  }

  function toggleShotSelection(id) {
    setSelectedShotIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  async function handleDownload() {
    const selectedShots = shots.filter(shot => selectedShotIds.has(shot.id));
    const context = { type: 'drama_project', id: projectId };
    const archives = [['finalImageAssetId', 'storyboard-images.zip'], ['finalVideoAssetId', 'storyboard-videos.zip']]
      .map(([field, archiveName]) => ({ archiveName, items: selectedShots.flatMap(shot => shot[field] ? [{
        kind: 'business_reference', assetId: shot[field], context,
        positionId: `episode/${generationEpisodeId}/shot-candidate/${shot.id}`,
      }] : []) })).filter(archive => archive.items.length);
    if (!archives.length) { showToast('所选镜头暂无定稿素材', 'warning'); return; }
    const isCurrent = captureGenerationScope();
    const feedback = startDownloadFeedback();
    let success = 0;
    const failures = [];
    for (const archive of archives) {
      let output;
      try {
        output = await prepareAssetDownload(archive, { createStage: createAssetDownloadStage,
          onProgress: ({ totalBytes, processedBytes }) => feedback.setProgress(totalBytes ? processedBytes / totalBytes * 100 : null),
        });
        if (!isCurrent()) break;
        await saveAssetDownload(output, { browserOnly: true });
        success++;
      } catch (error) { failures.push(error.message); }
      finally { releaseAssetDownload(output); }
    }
    if (success === archives.length) await feedback.complete('分镜定稿素材已开始下载');
    else if (success) await feedback.complete(failures[0] ?? '部分分镜素材已开始下载', 'warning');
    else if (isCurrent()) await feedback.fail(failures[0] ?? '分镜素材下载失败');
    else await feedback.complete();
  }

  async function downloadCandidateMedia(media, shot) {
    const feedback = startDownloadFeedback();
    try {
      const filename = storyboardMediaType(media) === 'video' ? storyboardVideoDownloadName({
        projectName, episode, shot: getLatestShot(shot.id) ?? shot, media, candidates: getCreationCandidates(shot.id),
      }) : media.name || `storyboard-${media.id}`;
      const assetId = media.assetId ?? media.asset_id;
      if (assetId) {
        const blob = await apiDownloadDramaAsset(projectId, assetId, { onProgress: feedback.setProgress });
        downloadBlob(blob, filename);
      } else if (media.localEdit && media.url) triggerAnchorDownload(media.url, filename);
      else throw new Error('候选文件暂不可下载');
      await feedback.complete('下载已开始');
    } catch (error) { await feedback.fail(error.message); }
  }

  function handleStartEdit(episodeId) {
    return onStartEdit?.(episodeId || getEpisodeId(episode));
  }

  function openRegenerateModal() {
    if (isGenerating) return;
    setRegenerateModalError('');
    setReworkAnalysis(null);
    setRegenerateModalKey((key) => key + 1);
    setRegenerateModalOpen(true);
  }

  function openTimelinePreview(media, shot) {
    if (!media?.url) return;
    const isVideo = media.media_type === 'video' || media.type?.startsWith('video');
    setTimelinePreviewMedia({
      media,
      shot,
      isVideo,
      finalized: media.is_finalized === true || finalizedMediaMap[shot?.id]?.some(item => item.id === media.id) === true,
      url: normalizeImageUrl(media.url),
      candidates: candidateMediaMap[shot?.id] || [],
    });
  }

  async function handleTimelineFinalizeChange(media, nextValue) {
    if (isGenerating) return;
    if (!timelinePreviewMedia?.shot || !media) return;
    await handleFinalizeToggle(timelinePreviewMedia.shot, media, nextValue);
  }


  async function handleRegenerate({ instruction = '', source, mode, targetShotIds } = {}) {
    if (source && !episodeSnapshot?.set?.sourceId) return false;
    if (mode === 'execute' && (!reworkAnalysis || reworkAnalysis.input.baseSetRevision !== episodeSnapshot?.set?.revision)) {
      setReworkAnalysis(null);
      setRegenerateModalError('分镜版本已更新，请重新分析');
      return false;
    }
    const command = mode ? {
      action: 'storyboard_rework', mode, instruction,
      targetShotIds: mode === 'execute' ? reworkAnalysis.output.targets.map(item => item.shotId) : targetShotIds,
      modelRef: mode === 'execute' ? reworkAnalysis.input.modelRef : undefined,
      analysisTaskId: mode === 'execute' ? reworkAnalysis.taskId : undefined,
    } : { action: 'storyboard_generate', source, instruction: instruction || undefined };
    const completed = await executeEpisodeGeneration(command);
    return Boolean(completed && completed.output?.mode !== 'analyze');
  }

  async function handleStartEpisodeGeneration() {
    if (isLoadingEpisode || !episode?.text?.trim()) return false;
    return executeEpisodeGeneration({ action: 'storyboard_generate' });
  }

  async function handleStartEpisodeScript() {
    if (isLoadingEpisode || !episode?.id || episode.text?.trim()) return false;
    return executeEpisodeGeneration({ action: 'episode_script_generate', baseRevision: episode.revision });
  }

  async function handleRestoreVersion(setId) {
    const episodeId = generationEpisodeId;
    const isCurrent = captureGenerationScope();
    const set = episodeSnapshot?.set;
    if (!isCurrent() || !set || archived || isGenerating || batchEpisodesRun.current) throw new Error('当前分镜暂不可恢复');
    const candidate = versionRestoreRef.current;
    const intent = candidate?.episodeId === episodeId && candidate.setId === setId && candidate.baseSetRevision === set.revision
      ? candidate : { episodeId, setId, baseSetRevision: set.revision, requestId: crypto.randomUUID() };
    versionRestoreRef.current = intent;
    setIsGenerating(true);
    try {
      const restored = await apiRestoreDramaStoryboardVersion(episodeId, setId, intent);
      if (!isCurrent()) return;
      const snapshot = await apiReadDramaStoryboard(projectId, episodeId);
      if (!isCurrent()) return;
      requireDirectorVersion(snapshot, { output: { storyboardSet: restored } });
      versionRestoreRef.current = null;
      applyEpisodeStoryboard(snapshot, episodeId);
      setSelectedShotIds(new Set());
      setDownloadMode(false);
      invalidate(K.storyboardsPrefix(projectId));
      invalidate(K.projectOverview(projectId));
    } catch (error) {
      if (isCurrent() && error.code === 'REVISION_CONFLICT') {
        versionRestoreRef.current = null;
        const snapshot = await apiReadDramaStoryboard(projectId, episodeId);
        if (isCurrent()) applyEpisodeStoryboard(snapshot, episodeId);
      }
      throw error;
    } finally {
      if (isCurrent()) setIsGenerating(false);
    }
  }

  function openEpisodeBatch() {
    if (isGenerating || generatingImages || generatingVideos || batchEpisodesRun.current) return;
    setBatchEpisodesProgress({});
    setBatchEpisodesOpen(true);
  }

  async function handleEpisodeBatch() {
    if (batchEpisodesRun.current || isGenerating) return;
    const controller = new AbortController();
    const { signal } = controller;
    const isCurrent = captureGenerationScope();
    if (!isCurrent()) return;
    batchEpisodesRun.current = controller;
    const batchIsCurrent = () => batchEpisodesRun.current === controller && !signal.aborted;
    setBatchEpisodesBusy(true);
    try {
      const items = await apiGetEpisodes(projectId, { signal });
      setFreshEpisodes(items);
      await finishApplicableEpisodeStoryboards({ projectId, episodes: items, ownerId, signal,
        report: (id, label, detail) => {
          if (batchIsCurrent()) setBatchEpisodesProgress(previous => ({ ...previous, [id]: { label, detail } }));
        },
        apply: async id => {
          if (id !== generationEpisodeId) return;
          const snapshot = await apiReadDramaStoryboard(projectId, id, { signal });
          if (isCurrent()) applyEpisodeStoryboard(snapshot, id);
        },
      });
      invalidate(K.projectOverview(projectId));
      const latest = await apiGetEpisodes(projectId, { signal });
      if (batchIsCurrent()) {
        setFreshEpisodes(latest);
        onEpisodesChange?.(projectId, latest);
      }
    } catch (error) {
      if (batchIsCurrent()) showToast(error.message, 'error');
    } finally {
      if (batchIsCurrent()) setBatchEpisodesBusy(false);
      if (batchEpisodesRun.current === controller) batchEpisodesRun.current = null;
    }
  }

  async function executeEpisodeGeneration(command) {
    const episodeId = generationEpisodeId;
    const isCurrent = captureGenerationScope();
    if (!isCurrent() || isGenerating || batchEpisodesRun.current || generatingEpisodeRef.current?.isCurrent?.()
      || generatingImages || generatingVideos) return false;
    const current = episodeSnapshot;
    if (current?.episodeId !== episodeId) return false;
    const controller = new AbortController();
    generatingEpisodeRef.current = { isCurrent, controller };
    setEpisodeGenerationError(false);
    setRegenerateModalError('');
    setIsGenerating(true);
    setImagePanel(null);
    setVideoPanel(null);
    setCreationPanel(null);
    try {
      const completed = await finishDramaStoryboardTask({
        projectId, episodeId, ownerId, signal: controller.signal,
        command: command ? { baseSetRevision: current.set?.revision, ...command } : undefined,
        apply: async (task, input) => {
          if (task.action === 'episode_script_generate') {
            const latest = await apiGetEpisodes(projectId, { signal: controller.signal });
            if (!isCurrent()) throw new DOMException('分集已切换', 'AbortError');
            const updated = latest.find(item => item.id === episodeId);
            if (!updated?.text.trim() || updated.revision < task.settledRevision) throw new Error('本集剧本任务已完成，仍在读取正式正文');
            setFreshEpisodes(latest);
            onEpisodesChange?.(projectId, latest);
            return;
          }
          if (input.mode === 'analyze') {
            if (!isCurrent()) throw new DOMException('分集已切换', 'AbortError');
            setReworkAnalysis({ taskId: task.id, input, output: task.output });
            if (!regenerateModalOpen) setRegenerateModalKey(key => key + 1);
            setRegenerateModalOpen(true);
            return;
          }
          const snapshot = await apiReadDramaStoryboard(projectId, episodeId, { signal: controller.signal });
          if (!isCurrent()) throw new DOMException('分集已切换', 'AbortError');
          requireDirectorVersion(snapshot, task);
          applyEpisodeStoryboard(snapshot, episodeId, shotsRef.current.length || STORYBOARD_PAGE_SIZE);
          invalidate(K.storyboardsPrefix(projectId));
          invalidate(K.projectOverview(projectId));
          setSelectedShotIds(new Set());
          setDownloadMode(false);
        },
      });
      if (completed && completed.action !== 'episode_script_generate' && completed.output?.mode !== 'analyze' && isCurrent()) {
        apiGetEpisodes(projectId, { signal: controller.signal }).then(data => {
          if (!isCurrent()) return;
          setFreshEpisodes(data);
          onEpisodesChange?.(projectId, data);
        }).catch(error => { if (isCurrent()) showToast(error.message, 'error'); });
      }
      return completed || false;
    } catch (error) {
      if (!isCurrent() || controller.signal.aborted) return false;
      if (['REVISION_CONFLICT', 'STORYBOARD_REWORK_ANALYSIS_CONFLICT'].includes(error.code)) {
        setReworkAnalysis(null);
        try {
          const snapshot = await apiReadDramaStoryboard(projectId, episodeId, { signal: controller.signal });
          if (isCurrent()) applyEpisodeStoryboard(snapshot, episodeId, shotsRef.current.length || STORYBOARD_PAGE_SIZE);
        } catch { /* Keep the original task error visible. */ }
      }
      const message = storyboardTaskErrorMessage(error);
      setEpisodeGenerationError(true);
      setRegenerateModalError(message);
      showToast(message, 'error');
      return false;
    } finally {
      if (generatingEpisodeRef.current?.controller === controller) generatingEpisodeRef.current = null;
      if (isCurrent()) setIsGenerating(false);
    }
  }

  const resumeOrStartStoryboard = useEffectEvent(entry => {
    try {
      if (pendingDramaStoryboardTask(projectId, generationEpisodeId, ownerId)) {
        if (entry) onGenerationEntryHandled?.(entry);
        void executeEpisodeGeneration();
      } else if (entry && generationEpisodeId === getEpisodeId(activeEpisodes[0])) {
        onGenerationEntryHandled?.(entry);
        if (!episodeSnapshot?.set || (entry.regenerate && !episodeSnapshot.set.sourceId)) void handleStartEpisodeGeneration();
      }
    } catch (error) {
      setEpisodeGenerationError(true);
      setRegenerateModalError(error.message);
      showToast(error.message, 'error');
    }
  });

  useEffect(() => {
    if (!generationEpisodeId || generationEpisodeId !== loadedEpisodeDataKey || storyboardLoadError) return;
    const frame = requestAnimationFrame(() => resumeOrStartStoryboard(generationEntry));
    return () => cancelAnimationFrame(frame);
  }, [generationEntry, generationEpisodeId, loadedEpisodeDataKey, storyboardLoadError]);

  useEffect(() => () => generatingEpisodeRef.current?.controller.abort(), [generationViewKey]);
  useEffect(() => () => batchEpisodesRun.current?.abort(), [ownerId, projectId]);

  useEffect(() => {
    if (shots.length > 0) onUnlockStep?.('storyboard');
  }, [shots.length, onUnlockStep]);

  function updateShot(id, next) {
    if (isGenerating || archived) return;
    const current = getLatestShot(id);
    if (!current) return;
    const refsChanged = !areStoryboardValuesEqual(current.mainRefs, next.mainRefs);
    const durationChanged = current.params.duration !== next.params.duration;
    const video = videoFormStateRef.current[id] ?? next.creationForm?.video;
    let updated = next;
    if (video && (refsChanged || durationChanged)) {
      const form = { ...video, duration: next.params.duration, refSubjects: next.mainRefs };
      videoFormStateRef.current = { ...videoFormStateRef.current, [id]: form };
      setVideoFormStateMap(videoFormStateRef.current);
      updated = { ...next, creationForm: { ...next.creationForm, video: form } };
    }
    shotsRef.current = shotsRef.current.map(shot => shot.id === id ? updated : shot);
    setShots(shotsRef.current);
    setVideoPanel(previous => previous?.shot?.id === id ? { ...previous, shot: updated } : previous);
    setCreationPanel(previous => previous?.shot?.id === id ? { ...previous, shot: updated } : previous);
    const fields = dramaShotFieldChanges(current, updated);
    flushCreationFormSave(id);
    void queueShotPatch(current, head => ({ ...fields,
      ...(refsChanged ? dramaCreationChanges(head.creationDraft, { mainRefs: updated.mainRefs }) : {}),
    }));
  }

  async function mutateMediaCandidate(shot, media, operation) {
    if (!shot || !isBackendStoryboardId(media?.id) || isGenerating || archived || finalizationPendingRef.current.has(shot.id)) return;
    const isCurrent = captureGenerationScope();
    if (!isCurrent()) return;
    finalizationPendingRef.current.add(shot.id);
    mediaRequestVersionRef.current.set(shot.id, (mediaRequestVersionRef.current.get(shot.id) || 0) + 1);
    try {
      await flushCreationFormSave(shot.id);
      const current = getLatestShot(shot.id);
      if (!current) return;
      const saved = await queueShotMutation(current, head => operation(head.revision));
      if (!saved || !isCurrent()) return;
      await refreshShotMedia(shot.id);
      if (isCurrent()) setTimelinePreviewMedia(null);
    } catch (error) {
      if (isCurrent()) showToast(error.message || '保存分镜媒体失败', 'error');
    } finally {
      finalizationPendingRef.current.delete(shot.id);
    }
  }

  async function handleFinalizeToggle(shot, media, requestedFinalized) {
    if (media?.localEdit) { showGlobalToast('本地编辑图片暂不支持同步定稿', 'info'); return; }
    const selection = finalizedMediaMap[shot.id] ?? [];
    const shouldFinalize = requestedFinalized ?? !selection.some(candidate => areStoryboardMediaSame(candidate, media));
    await mutateMediaCandidate(shot, media, baseRevision => apiSetDramaShotFinal(shot.id, {
      baseRevision, mediaType: storyboardMediaType(media), candidateId: shouldFinalize ? media.id : null,
    }));
  }

  async function handleCandidateDelete(shot, media) {
    await mutateMediaCandidate(shot, media, baseRevision => apiDeleteDramaShotCandidate(shot.id, media.id, { baseRevision }));
  }

  function openCreationPanel(shot) {
    if (isGenerating) return;
    setActiveShotId(shot.id);
    const tab = creationPanel?.tab || 'video';
    setCreationPanel({ shot, tab });
    if (tab === 'image') {
      setVideoPanel(null);
      setImagePanel({ shot });
    } else {
      setImagePanel(null);
      setVideoPanel({ shot, nextShot: shots[shots.findIndex((item) => item.id === shot.id) + 1] ?? null });
    }
  }

  function handleCreationTabChange(tab) {
    if (!creationPanel) return;
    const shot = getLatestShot(creationPanel.shot?.id) || creationPanel.shot;
    flushCreationFormSave(shot.id);
    setCreationPanel((prev) => ({ ...prev, tab }));
    if (tab === 'image') {
      setVideoPanel(null);
      setImagePanel({ shot });
    } else {
      setImagePanel(null);
      setVideoPanel({ shot, nextShot: shots[shots.findIndex((item) => item.id === shot.id) + 1] ?? null });
    }
  }

  const handleCreationPanelClose = useCallback(() => {
    flushCreationFormSave(activeShotId || creationPanel?.shot?.id);
    setImagePanel(null);
    setVideoPanel(null);
    setCreationPanel(null);
  }, [activeShotId, creationPanel?.shot?.id, flushCreationFormSave]);

  const handleImageFormStateChange = useCallback(nextState => {
    const shotId = imagePanel?.shot?.id;
    const shot = getLatestShot(shotId);
    if (!shot || areStoryboardValuesEqual(imageFormStateRef.current[shotId], nextState)) return;
    imageFormStateRef.current = { ...imageFormStateRef.current, [shotId]: nextState };
    setImageFormStateMap(imageFormStateRef.current);
    scheduleCreationFormSave(shot, { image: nextState, panel: 'image' });
  }, [getLatestShot, imagePanel?.shot?.id, scheduleCreationFormSave]);

  const handleVideoFormStateChange = useCallback(nextState => {
    const shotId = videoPanel?.shot?.id;
    const shot = getLatestShot(shotId);
    if (!shot || areStoryboardValuesEqual(videoFormStateRef.current[shotId], nextState)) return;
    videoFormStateRef.current = { ...videoFormStateRef.current, [shotId]: nextState };
    const duration = Number.parseFloat(nextState.duration);
    const changed = Number.isInteger(duration) && duration >= 4 && duration <= 15 && `${duration}s` !== shot.params.duration;
    if (changed) {
      const updated = { ...shot, params: { ...shot.params, duration: `${duration}s` } };
      shotsRef.current = shotsRef.current.map(item => item.id === shotId ? updated : item);
      setShots(shotsRef.current);
    }
    scheduleCreationFormSave(shot, { video: nextState, panel: 'video' }, changed ? { durationSeconds: duration } : {});
  }, [getLatestShot, scheduleCreationFormSave, videoPanel?.shot?.id]);

  function selectActiveShot(shotId) {
    if (creationPanel?.shot?.id) flushCreationFormSave(creationPanel.shot.id);
    if (shotId === activeShotId) {
      setImagePanel(null);
      setVideoPanel(null);
      setCreationPanel(null);
      setActiveShotId(null);
      return;
    }
    setImagePanel(null);
    setVideoPanel(null);
    setCreationPanel(null);
    setActiveShotId(shotId);
  }

  // 媒体上传属于页面级 API 副作用，显式传给行组件，避免分镜行组件依赖页面闭包。
  async function handleShotMediaUpload(shot, media) {
    if (archived || isGenerating) return;
    const mediaType = storyboardMediaType(media);
    const upload = mediaType === 'video' ? apiUploadCreationVideo : apiUploadCreationImage;
    try {
      const asset = await upload({ file: media.file });
      await saveCandidateMedia(shot.id, { ...media, ...asset, media_type: mediaType, source: 'local-upload' });
    } catch (error) {
      showToast(error.message || '分镜媒体上传失败', 'error');
    } finally {
      if (media.url?.startsWith('blob:')) URL.revokeObjectURL(media.url);
    }
  }

  const shotListOperation = useRef(null);
  const unacknowledgedShotWrites = useRef(new Map());

  async function mutateShotList(action, shotId, targetId) {
    const isCurrent = captureGenerationScope();
    const snapshot = episodeSnapshot;
    if (archived || isGenerating || !isCurrent() || snapshot?.episodeId !== generationEpisodeId
      || shotListOperation.current?.isCurrent()) return;
    const selected = shotsRef.current.find(shot => shot.id === shotId);
    if (shotId && !selected) return;
    const signal = getAuthRequestSignal();
    const operation = { isCurrent };
    const key = JSON.stringify([ownerId, projectId, generationEpisodeId, action, shotId, targetId]);
    const pending = unacknowledgedShotWrites.current;
    const intent = pending.get(key) ?? { requestId: crypto.randomUUID() };
    shotListOperation.current = operation;
    const refresh = async (limit = shotsRef.current.length) => {
      const current = await apiReadDramaStoryboard(projectId, generationEpisodeId, { signal });
      if (isCurrent()) await applyEpisodeStoryboard(current, generationEpisodeId, Math.max(STORYBOARD_PAGE_SIZE, limit));
      return current;
    };
    let created = null;
    try {
      if (action === 'copy' || action === 'delete') {
        const saved = await flushCreationFormSave(shotId);
        if (!isCurrent()) return;
        intent.baseRevision ??= saved?.revision ?? shotWriteHeadsRef.current.get(shotId)?.revision ?? selected.revision;
        pending.set(key, intent);
        if (action === 'copy') {
          created = await apiCopyDramaShot(shotId, { requestId: intent.requestId, baseRevision: intent.baseRevision, signal });
        } else {
          await apiDeleteDramaShot(shotId, { baseRevision: intent.baseRevision, signal });
        }
      } else if (action === 'add') {
        if (!intent.fields) {
          const number = snapshot.shots.reduce((highest, shot) => Math.max(highest, shot.shotNumber), 0) + 1;
          const blank = makeStoryboardShot(number);
          blank.params.duration = '4s';
          intent.fields = dramaShotFieldChanges(null, blank);
          intent.baseRevision = snapshot.set?.revision;
          intent.shots = snapshot.shots;
        }
        pending.set(key, intent);
        created = await apiCreateDramaShot(generationEpisodeId, {
          requestId: intent.requestId, baseRevision: intent.baseRevision, fields: intent.fields, signal,
        });
        if (isCurrent()) setHasManuallyInteracted(true);
        if (shotId && isCurrent()) {
          const index = intent.shots.findIndex(shot => shot.id === shotId);
          await apiOrderDramaShots(generationEpisodeId, { requestId: crypto.randomUUID(),
            baseRevision: created.setRevision, shotIds: insertStoryboardShot(intent.shots, index + 1, created).map(shot => shot.id), signal });
        }
      } else {
        if (!intent.shotIds) {
          // 底部落点跟随可见末镜，其后的未加载行保留原位置。
          const firstUnloaded = targetId === '__after_last' ? snapshot.shots[shotsRef.current.length]?.id : null;
          const reordered = moveStoryboardShot(snapshot.shots, shotId, firstUnloaded ?? targetId);
          if (reordered === snapshot.shots) return;
          intent.baseRevision = snapshot.set.revision;
          intent.shotIds = reordered.map(shot => shot.id);
        }
        pending.set(key, intent);
        await apiOrderDramaShots(generationEpisodeId, { requestId: intent.requestId, baseRevision: intent.baseRevision, shotIds: intent.shotIds, signal });
      }
      pending.delete(key);
      invalidate(K.projectOverview(projectId));
      if (!isCurrent()) return;
      const limit = shotsRef.current.length + (created ? 1 : 0);
      await refresh(limit);
      if (!isCurrent()) return;
      if (action === 'delete' && activeShotId === shotId) {
        setActiveShotId(null);
        setImagePanel(null);
        setVideoPanel(null);
        setCreationPanel(null);
      }
    } catch (error) {
      const rejected = error.status >= 400 && error.status < 500 && ![401, 403, 408, 429].includes(error.status);
      if (created || rejected) pending.delete(key);
      if (!isCurrent()) return;
      const refreshed = await refresh(shotsRef.current.length + (created ? 1 : 0)).catch(() => null);
      if (!isCurrent()) return;
      const description = error.message || '分镜操作失败';
      showToast(created ? (action === 'copy' ? '分镜已复制，请刷新核对结果' : '分镜已添加，请核对当前顺序后再调整')
        : refreshed ? description : description + '，请刷新后核对分镜', 'error');
    } finally {
      if (shotListOperation.current === operation) shotListOperation.current = null;
    }
  }

  const addShotAfter = id => void mutateShotList('add', id);
  const copyShot = id => void mutateShotList('copy', id);
  const deleteShot = id => void mutateShotList('delete', id);
  const addNewShot = () => void mutateShotList('add');

  function handleDrop(targetId) {
    setDragId(null);
    setOverId(null);
    if (dragId && dragId !== targetId) void mutateShotList('order', dragId, targetId);
  }

  // 判断是否显示 loading / 错误态
  const showGeneratingLoading = isGenerating && !episodeGenerationError && shots.length === 0;
  const episodeDataReady = hasLoadedEpisodeData && loadedEpisodeDataKey === getEpisodeId(episode);
  const showGeneratingError = episodeDataReady && episodeGenerationError && shots.length === 0 && !hasManuallyInteracted;
  const showStoryboardLoadError = episodeDataReady && storyboardLoadError && !showGeneratingLoading && shots.length === 0 && !hasManuallyInteracted;
  const showEpisodeStart = episodeDataReady && !storyboardLoadError && !isLoadingEpisode && !showGeneratingLoading && shots.length === 0 && !hasManuallyInteracted;
  const displayLoadingText = loadingTexts[loadingTextIndex];
  const totalDuration = shots.reduce((sum, shot) => {
    const value = Number.parseFloat(shot.params?.duration ?? shot.duration ?? 0);
    return Number.isFinite(value) ? sum + value : sum;
  }, 0);
  const isMediaLoading = (shot) => {
    if (!isBackendStoryboardId(shot?.backendId || shot?.id)) return false;
    // 已有候选媒体时，后续请求只是后台刷新，不能覆盖卡片显示成加载动画。
    // 只有首次尚未取得候选列表时才展示媒体加载态。
    return mediaLoadingMap[shot.id] === true
      && !Object.prototype.hasOwnProperty.call(candidateMediaMap, shot.id);
  };
  const resolvedMediaLoadingMap = Object.fromEntries(
    shots.map((shot) => [shot.id, isMediaLoading(shot)]),
  );
  const getCreationCandidates = (shotId) => applyStoryboardFinalization(mergeDisplayCandidates(
    mergeDisplayCandidates(
      candidateMediaMap[shotId] || [],
      fallbackCandidates(shots.find((shot) => shot.id === shotId)),
    ),
    [...(pendingCandidateMap[shotId] || []), ...(localImageScopes[accountImageEditScope(`storyboard:${projectId}:${shotId}`, ownerId)] || [])],
  ), Object.prototype.hasOwnProperty.call(finalizedMediaMap, shotId)
    ? finalizedMediaMap[shotId]
    : dramaFinalizedCandidates(candidateMediaMap[shotId] || fallbackCandidates(shots.find((shot) => shot.id === shotId))));
  const currentShotImages = useMemo(() => {
    const shotId = videoPanel?.shot?.id;
    if (!shotId) return [];
    const currentShot = shots.find((item) => item.id === shotId) || videoPanel?.shot;
    const merged = mergeStoryboardMediaItems(
      genImageHistoryMap[shotId] || [],
      mergeStoryboardMediaItems(candidateMediaMap[shotId] || [], currentShot?.storyboardImage ? [currentShot.storyboardImage] : []),
    );
    return merged.filter((item) => {
      const type = String(item?.media_type || item?.type || '').toLowerCase();
      return Boolean(item?.url) && !type.startsWith('video') && !type.startsWith('audio')
        && (type === '' || type.startsWith('image') || type === 'picture');
    });
  }, [candidateMediaMap, genImageHistoryMap, shots, videoPanel?.shot]);

  const storyboardHeader = (
    <StoryboardHeader
      projectName={projectName}
      activeEpisodes={activeEpisodes}
      episode={episode}
      onEpisodeChange={next => { flushCreationFormSave(creationPanel?.shot?.id); setEpisode(next); }}
      shotsCount={shots.length}
      totalDuration={totalDuration}
      downloadMode={downloadMode}
      selectedCount={selectedShotIds.size}
      generationDisabled={isGenerating || generatingImages || generatingVideos || batchEpisodesBusy}
      readOnly={isGenerating || batchEpisodesBusy}
      onOpenImageModal={() => setShowImageModal(true)}
      onOpenVideoModal={() => setShowVideoModal(true)}
      onEnterDownloadMode={enterDownloadMode}
      onSelectAll={toggleSelectAll}
      onDownload={handleDownload}
      onExitDownloadMode={exitDownloadMode}
      onStartEdit={handleStartEdit}
      editContext={{ projectId, ownerId, episodeId: generationEpisodeId, baseRevision: episodeSnapshot?.set?.revision, archived }}
      onRegenerate={openRegenerateModal}
      onFillWorkbookPrompts={!archived && episodeSnapshot?.episodeId === generationEpisodeId && episodeSnapshot?.set?.sourceId
        ? () => handleRegenerate({ source: 'workbook' }) : undefined}
      onGenerateEpisodes={!archived && activeEpisodes.length > 1 ? openEpisodeBatch : undefined}
      onOpenHistory={episodeSnapshot?.set ? () => setVersionHistoryOpen(!versionHistoryOpen) : undefined}
      showStoryboardSummary={shots.length > 0}
      showBatchToolbar={shots.length > 0}
    />
  );

  const episodeBatchDialog = batchEpisodesOpen && <StoryboardEpisodeBatchDialog episodes={activeEpisodes}
    progress={batchEpisodesProgress} busy={batchEpisodesBusy} onConfirm={handleEpisodeBatch} onClose={() => setBatchEpisodesOpen(false)} />;
  const versionHistory = versionHistoryOpen && <StoryboardVersionHistory key={generationViewKey} projectId={projectId}
    episodeId={generationEpisodeId} currentSetId={episodeSnapshot?.set?.id} subjectsById={storyboardSubjectsById} canRestore={!archived}
    onRestore={handleRestoreVersion} onClose={() => setVersionHistoryOpen(false)} />;

  if (showGeneratingLoading) {
    return <StoryboardLoadingState loadingText={displayLoadingText} storyboardPageRef={storyboardPageRef} />;
  }

  if (showStoryboardLoadError || showGeneratingError || showEpisodeStart) {
    return (
      <>
      <StoryboardEmptyState
        showError={showStoryboardLoadError}
        errorMessage={episodeGenerationError ? regenerateModalError : ''}
        header={storyboardHeader}
        projectRatio={projectRatio}
        timeline={<StoryboardFinalizedTimeline projectRatio={projectRatio} shots={[]} finalizedMap={{}} />}
        onContentBlankClick={() => setActiveShotId(null)}
        onResetActiveShot={() => setActiveShotId(null)}
        onStart={episode?.text?.trim() ? handleStartEpisodeGeneration : handleStartEpisodeScript}
        startLabel={episode?.text?.trim() ? '开始智能分镜' : 'AI 生成本集剧本'}
        episodeScript={episode?.text}
        storyboardPageRef={storyboardPageRef}
      />
      {episodeBatchDialog}
      {versionHistory}
      </>
    );
  }

  return (
    <>
    {episodeBatchDialog}
    {versionHistory}
    <div style={{
      position: 'absolute',
      inset: 0,
      marginBottom: '24px',
      marginRight: '32px',
      display: 'flex',
      flexDirection: 'column',
      gap: '12px',
      backgroundColor: 'var(--color-dark-bg)',
      backgroundImage: 'none',
      borderRadius: 0,
      border: 0,
      padding: 0,
      overflow: 'hidden',
      boxSizing: 'border-box',
    }} ref={storyboardPageRef} onClick={(event) => {
      if (event.target.closest('[data-storyboard-shot-row="true"], [data-storyboard-finalized-card="true"], [data-storyboard-header="true"], button, input, textarea, select, [role="button"]')) return;
      setActiveShotId(null);
    }}>
      <StoryboardContentArea
        header={storyboardHeader}
        onContentBlankClick={() => setActiveShotId(null)}
        projectRatio={projectRatio}
        timeline={<StoryboardFinalizedTimeline
          projectRatio={projectRatio}
          shots={shots}
          finalizedMap={Object.fromEntries(Object.entries(finalizedMediaMap).map(([id, items]) => [id, items?.find(item => item.media_type === 'video') ?? items?.[0]]))}
          mediaLoadingMap={resolvedMediaLoadingMap}
          selectedShotId={activeShotId}
          onSelectShot={selectActiveShot}
          onCreate={openCreationPanel}
          onPreview={(media, shot) => openTimelinePreview(media, shot)}
          onDownload={(media, shot) => downloadCandidateMedia(media, shot)}
        />}
      >
      <ModelReadStatus loading={!currentVideoCatalog} error={currentVideoCatalog?.error} onRetry={retryVideoCatalog} />
      {isLoadingEpisode || (!episodeDataReady && shots.length === 0) ? (
        <div
          aria-label="正在加载分镜"
          role="status"
          style={{ flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#060606' }}
        >
          <DotsLoading size={6} color="#2DC3E1" gap={4} />
        </div>
      ) : (
        <div inert={isGenerating} style={{ display: 'contents' }}>
        <StoryboardShotList
          shotListRef={shotListRef}
          shots={shots}
          dragId={dragId}
          overId={overId}
          onLoadMore={loadMoreShots}
          onDragEnd={() => { setDragId(null); setOverId(null); }}
          onDragOverBeforeFirst={(event) => { event.preventDefault(); setOverId('__before_first'); }}
          onDropBeforeFirst={(event) => { event.preventDefault(); handleDrop('__before_first'); }}
          onDragOverShot={(shotId) => { if (dragId && dragId !== shotId) setOverId(shotId); }}
          onDropShot={handleDrop}
          onDragOverAfterLast={(event) => { event.preventDefault(); setOverId('__after_last'); }}
          onDropAfterLast={(event) => { event.preventDefault(); handleDrop('__after_last'); }}
          onAddNewShot={addNewShot}
          renderShot={(shot, idx, listState) => (
            <StoryboardShotRowContent
              key={shot.id || `shot-${shot.number || idx + 1}-${idx}`}
              shot={removeDeletedSubjectRefs(shot)}
              projectId={projectId}
              durationOptions={getShotDurationOptions(shot)}
              allowedInputFormats={mainReferenceFormats(creationPanel?.shot?.id === shot.id ? creationPanel.tab : null,
                imageFormStateMap[shot.id], videoFormStateMap[shot.id], imageDirectory, videoModels)}
              onChange={(next) => updateShot(shot.id, next)}
              onAdd={() => addShotAfter(shot.id)}
              onCopy={() => copyShot(shot.id)}
              onDelete={() => deleteShot(shot.id)}
              chars={chars}
              subjects={storyboardBindingSubjects}
              subjectsById={storyboardSubjectsById}
              isDragging={listState.isDragging}
              insertBefore={listState.insertBefore}
              insertAfter={listState.insertAfter}
              onDragStart={() => setDragId(shot.id)}
              onDragOver={listState.onDragOver}
              onDrop={listState.onDrop}
              onGenerateImage={() => {
                setGenImageHistoryMap((prev) => {
                  const shotId = shot.id;
                  if (!prev[shotId] || prev[shotId].length === 0) {
                    const initialized = { ...prev };
                    if (shot.storyboardImage?.url) initialized[shotId] = [{ ...shot.storyboardImage, settled: true }];
                    else if (generatingImageShotIds.has(shotId)) initialized[shotId] = [{ url: null, settled: false, id: `pending-resume-${shotId}` }];
                    else initialized[shotId] = [];
                    return initialized;
                  }
                  return prev;
                });
                setImagePanel({ shot });
              }}
              onGenerateVideo={() => {
                setGenVideoHistoryMap((prev) => {
                  const shotId = shot.id;
                  if (!prev[shotId] || prev[shotId].length === 0) {
                    const initialized = { ...prev };
                    if (shot.storyboardVideo?.url) initialized[shotId] = [{ ...shot.storyboardVideo, settled: true }];
                    else if (generatingVideoShotIds.has(shotId)) initialized[shotId] = [{ url: null, settled: false, id: `pending-resume-${shotId}` }];
                    else initialized[shotId] = [];
                    return initialized;
                  }
                  return prev;
                });
                setVideoPanel({ shot, nextShot: shots[idx + 1] ?? null });
              }}
              onUploadImage={handleShotMediaUpload}
              onUploadVideo={handleShotMediaUpload}
              globalVoiceParams={globalVoiceParams}
              onVoiceChange={handleStoryboardVoiceChange}
              onGenerateAudio={!archived && !isGenerating ? () => generateShotAudio(shot) : undefined}
              audioTaskState={shotMediaTasks.states[`audio:${shot.id}`]}
              readOnly={archived || isGenerating}
              generatingImage={generatingImageShotIds.has(shot.id) || shotMediaTasks.states[`image:${shot.id}`] === 'running'}
              generatingVideo={generatingVideoShotIds.has(shot.id) || shotMediaTasks.states[`video:${shot.id}`] === 'running'}
              genImageHistoryMap={genImageHistoryMap}
              genVideoHistoryMap={genVideoHistoryMap}
              candidates={getCreationCandidates(shot.id)}
              mediaLoading={isMediaLoading(shot)}
              onOpenCreation={() => openCreationPanel(shot)}
              onFinalizeToggle={(media) => handleFinalizeToggle(shot, media)}
              onSelectShot={() => selectActiveShot(shot.id)}
              isSelectMode={downloadMode}
              isSelected={selectedShotIds.has(shot.id)}
              isActive={activeShotId === shot.id}
              onSelect={() => selectActiveShot(shot.id)}
              onToggleSelect={() => toggleShotSelection(shot.id)}
              onUploadMainRef={async ({ file, tempRef, nextRefs }) => {
                const result = await apiUploadCreationImage({ file, category: 'reference', project_id: projectId });
                const uploadedUrl = normalizeImageUrl(getUploadedImageUrl(result));
                if (!uploadedUrl) throw new Error('上传成功但未返回可用的图片地址');
                const updatedRefs = nextRefs.map((ref) => (
                  ref.id === tempRef.id
                    ? { id: getUploadedImageId(result, uploadedUrl), url: uploadedUrl, name: file.name,
                        contentType: result.contentType || tempRef.contentType, type: file.type, uploaded: true }
                    : ref
                ));
                updateShot(shot.id, { ...shot, mainRefs: updatedRefs });
              }}
              onConfirmMainRefAssets={(assets) => {
                const newRefs = assets.map(buildStoryboardRefFromAsset);
                updateShot(shot.id, { ...shot, mainRefs: [...shot.mainRefs, ...newRefs] });
              }}
            />
          )}
        />
        </div>
      )}
      </StoryboardContentArea>
    </div>
    {showImageModal && !isGenerating && (
      <BatchImageModal
        shots={episodeSnapshot?.shots ?? shots}
        shotCount={episodeSnapshot?.shots?.length ?? shots.length}
        onClose={() => setShowImageModal(false)}
        onConfirm={params => startBatchVisual('image', params)}
        projectRatio={projectRatio}
      />
    )}
    {showVideoModal && !isGenerating && (
      <BatchVideoModal
        shots={episodeSnapshot?.shots ?? shots}
        onClose={() => setShowVideoModal(false)}
        onConfirm={(params, model) => startBatchVisual('video', params, model)}
        projectRatio={projectRatio}
      />
    )}
    <AIRegenerateStoryboardModal
      key={regenerateModalKey}
      open={regenerateModalOpen}
      submitting={isGenerating}
      error={regenerateModalError}
      shots={episodeSnapshot?.shots}
      workbook={Boolean(episodeSnapshot?.set?.sourceId)}
      analysis={reworkAnalysis}
      onSubmit={handleRegenerate}
      onClose={() => {
        setRegenerateModalOpen(false);
        setRegenerateModalError('');
      }}
    />
    {timelinePreviewMedia ? (
      <StoryboardMediaDetailModal visualMedia
        projectId={projectId}
        key={`${timelinePreviewMedia.shot?.id || 'shot'}-${timelinePreviewMedia.media?.id || assetRefId(timelinePreviewMedia.media) || 'media'}`}
        shot={timelinePreviewMedia.shot}
        media={timelinePreviewMedia.media}
        candidates={getCreationCandidates(timelinePreviewMedia.shot.id)}
        onClose={() => setTimelinePreviewMedia(null)}
        onFinalizeChange={handleTimelineFinalizeChange}
        onDownload={(media) => downloadCandidateMedia(media, timelinePreviewMedia.shot)}
        onDelete={media => handleCandidateDelete(timelinePreviewMedia.shot, media)}
        onSaveFrame={(media, timestamp) => editShotVideo(timelinePreviewMedia.shot.id, media, 'frame', { target: { timestampSeconds: timestamp } })}
        onSaveTrim={(media, startSeconds, endSeconds) => editShotVideo(timelinePreviewMedia.shot.id, media, 'video-trim', { startSeconds, endSeconds })}
        onEditVideo={(media, options) => generateShotVideoEdit(timelinePreviewMedia.shot.id, media, options)}
        videoEditStatus={shotMediaTasks.states[`video-edit:${timelinePreviewMedia.shot.id}`]}
        onSaveImage={(media, file) => saveShotImageEdit(timelinePreviewMedia.shot.id, media.id, file)}
        onGenerateImageEdit={(media, options) => generateShotImageEdit(timelinePreviewMedia.shot.id, media, options)}
        imageEditScenes={currentVideoCatalog?.imageEditScenes}
      />
    ) : null}
    {!isGenerating && creationPanel && (
      <StoryboardCreationPanel
        projectId={projectId}
        initialTab={creationPanel.tab}
        onTabChange={handleCreationTabChange}
        candidates={getCreationCandidates(creationPanel.shot?.id)}
        onCandidateMedia={(media) => saveCandidateMedia(creationPanel.shot?.id, media)}
        onFinalizeToggle={(media) => handleFinalizeToggle(creationPanel.shot, media)}
        onPreview={(media) => openTimelinePreview(media, creationPanel.shot)}
        onDownload={(media) => downloadCandidateMedia(media, creationPanel.shot)}
        onClose={handleCreationPanelClose}
      >
    {!isGenerating && imagePanel && creationPanel?.tab === 'image' && (
      <GenerateImagePanel imageDirectory={imageDirectory}
        shot={imagePanel.shot}
        isManualBlank={imagePanel.shot?.isManualBlank}
        chars={chars}
        projectId={projectId}
        scenes={scenes}
        props={props}
        projectRatio={projectRatio}
        buildStoryboardPrompt={buildShotPrompt}
        ModalCloseBtn={ModalCloseBtn}
        PanelPromptInput={PanelPromptInput}
        embedded
        formState={imageFormStateMap[imagePanel.shot?.id] ?? imagePanel.shot?.creationForm?.image}
        onFormStateChange={handleImageFormStateChange}
        onCandidateMedia={(media) => saveCandidateMedia(imagePanel.shot?.id, media)}
        generatedImages={genImageHistoryMap[imagePanel.shot?.id] ?? []}
        onSetGeneratedImages={(updater) => {
          const shotId = imagePanel.shot?.id;
          setGenImageHistoryMap((prev) => ({
            ...prev,
            [shotId]: typeof updater === 'function' ? updater(prev[shotId] ?? []) : updater,
          }));
        }}
        onClose={handleCreationPanelClose}
        onShowToast={showToast}
      onGenerate={params => generateShotVisual(imagePanel.shot, 'image', params)}
      />
    )}
    {!isGenerating && videoPanel && creationPanel?.tab === 'video' && (
      <GenerateVideoPanel
        // 主体参考列变更时重置面板内部主体快照，避免旧 refSubjects effect 在父级更新后回写。
        key={`${videoPanel.shot?.id || 'shot'}:${(videoPanel.shot?.mainRefs || []).map((ref, index) => (
          ref?.subjectId || ref?.subject_id || ref?.assetId || ref?.asset_id || ref?.id || index
        )).join('|')}`}
        shot={videoPanel.shot}
        globalVoiceParams={globalVoiceParams}
        isManualBlank={videoPanel.shot?.isManualBlank}
        projectId={projectId}
        nextShot={videoPanel.nextShot}
        previousFrameShortcut={(() => {
          const index = shots.findIndex((item) => item.id === videoPanel.shot?.id);
          const previousShot = index > 0 ? shots[index - 1] : null;
          if (!previousShot) {
            return { media: null, label: '使用上一个分镜\n视频尾帧', tooltip: '当前为第一个分镜' };
          }
          if (previousShot.storyboardVideo?.url) {
            return {
              media: previousShot.storyboardVideo,
              type: 'video',
              extract: () => editShotVideo(previousShot.id, previousShot.storyboardVideo, 'frame', { target: { position: 'last' } }),
              label: '使用上一个分镜\n视频尾帧',
              tooltip: '上一个分镜视频尾帧',
            };
          }
          if (previousShot.storyboardImage?.url) {
            return {
              media: previousShot.storyboardImage,
              type: 'image',
              label: '使用上个分镜图',
              tooltip: '使用上个分镜图',
            };
          }
          return { media: null, label: '使用上一个分镜\n视频尾帧', tooltip: '上一个分镜尚未生成视频' };
        })()}
        currentShotImages={currentShotImages}
        chars={chars}
        scenes={scenes}
        props={props}
        projectRatio={projectRatio}
        buildStoryboardPrompt={buildShotPrompt}
        buildRefFromAsset={buildStoryboardRefFromAsset}
        ModalCloseBtn={ModalCloseBtn}
        PanelPromptInput={PanelPromptInput}
        embedded
        formState={videoFormStateMap[videoPanel.shot?.id]
          ?? videoPanel.shot?.creationForm?.video}
        onFormStateChange={handleVideoFormStateChange}
        onCandidateMedia={(media) => saveCandidateMedia(videoPanel.shot?.id, media)}
        generatedVideos={genVideoHistoryMap[videoPanel.shot?.id] ?? []}
        onSetGeneratedVideos={(updater) => {
          const shotId = videoPanel.shot?.id;
          setGenVideoHistoryMap((prev) => ({
            ...prev,
            [shotId]: mergeStoryboardMediaItems(
              typeof updater === 'function' ? updater(prev[shotId] ?? []) : updater,
              [],
            ),
          }));
        }}
        onClose={handleCreationPanelClose}
        onShowToast={showToast}
         onGenerate={params => generateShotVisual(videoPanel.shot, 'video', params)}
      />
    )}
      </StoryboardCreationPanel>
    )}
  </>
  );
}
