/**
 * @file SubjectPage.jsx
 * @structure-index
 *   2026-12-18 读取当前账号音色和试听，L1862 关闭选声弹窗后刷新角色绑定，列表失败时保留待确认状态。
 * ─── 全局常量 & 工具函数 ──────────────────────────────────────────
 *   SubjectEmptyIcons / SubjectExtractionState / SubjectEditorSlot components/subject/
 *   SUBJECT_LOADING_TEXTS                                           L177
 *   downloadImageBlob                                             utils/downloadBlob.js
 *   INITIAL_CHARS                                                  L197
 *   sleep                                                           L207
 *   batchGeneratedImagesCache                                      L212，appendBatchGeneratedImage L214
 *   主体面板会话缓存 / pending 任务存储                               utils/subjectPanelStorage.js / subjectPendingGenerationStore.js
 *   normalizeSubjectList                                           utils/subjectAdapter.js
 *   getSubjectDownloadName                                          主体下载名称（文件格式由 Blob 决定）L187
 *
 * ─── 原子 UI 组件 ────────────────────────────────────────────────
 *   SubjectCard / SubjectMoreMenu / AddSubjectCard                  src/components/subject/SubjectCard.jsx
 *   RefImageField                                                    src/components/subject/RefImageField.jsx
 *   Select                                                            src/components/ui/Select.jsx
 *   SubjectImageMappers                                              src/components/subject/SubjectImageMappers.js
 *     └─ mapReferenceImageIdsForModal                                  参考图详情弹窗快照转换
 *   SubjectGenerationParams                                          src/components/subject/SubjectGenerationParams.js
 *   SubjectGenerationResult                                          src/components/subject/SubjectGenerationResult.js
 *     ├─ extractSubjectImageResult                                     生图响应字段标准化
 *     └─ getSubjectGenerationErrorMessage                              生图错误消息适配
 *   SubjectTaskPolling                                                src/components/subject/SubjectTaskPolling.js
 *     ├─ getSubjectTaskStatus / isSubjectTaskTerminal                   任务状态与终态读取
 *     └─ getSubjectTaskResults / getSubjectTaskResult                   任务结果列表与主体结果读取
 *   SubjectImageActions                                               src/components/subject/SubjectImageActions.js
 *     └─ createSubjectImageActionHandlers                                图片上传、下载和定稿动作适配
 *   normalizeSubjectImageModels         components/subject/SubjectModelAdapter.js
 *
 * ─── 业务组件 ────────────────────────────────────────────────────
 *   ConfirmStoryboardModal                                          components/subject/ConfirmStoryboardModal.jsx
 *   <EditSubjectPanel>                                             L224
 *     ├─ [状态/Ref] 模型、字段、图片、弹窗与保存队列状态            L232
 *     ├─ [函数] 图片动作、编辑保存及发起单主体生成                  L734 / L705 / L875
 *     ├─ [纯数据] 详情图片映射、参考图快照和生成参数由域工具完成
 *     └─ [副作用] 模型/详情加载、批量占位、模型能力和选项联动 L273 / L305 / L514 / L567
 *   SubjectGenerationOptions  主体生图选项组合                       src/components/subject/SubjectGenerationOptions.jsx
 *   SubjectGenerationMode     主体生图方式选择                       src/components/subject/SubjectGenerationMode.jsx
 *   SubjectGenerationAction   主体编辑面板底部生成动作区             src/components/subject/SubjectGenerationAction.jsx
 *   SubjectTextFields         主体字段组合，内部复用 ui/TextField       src/components/subject/SubjectTextFields.jsx
 *   SubjectEditForm           编辑面板左侧表单组合                         src/components/subject/SubjectEditForm.jsx
 *   SubjectPanelHeader        主体编辑面板标题和关闭动作             src/components/subject/SubjectPanelHeader.jsx
 *   DubbingVoiceModal         复用创作页官方音色选择、筛选和试听弹窗   src/components/creation/CreationDubbingVoiceModal.jsx
 *   SubjectToolbar / SubjectTabs 主体页工具栏和标签导航             src/components/subject/
 *   SubjectGridViewport / SubjectWorkspace 主体列表和工作区组合    src/components/subject/
 *
 * ─── 主页面入口 ─────────────────────────────────────────────────
 *   export default function SubjectPage()                          L951
 *     ├─ [状态] activeTab / 认证模式 / 提取 / 批量；选中主体        L953
 *     ├─ [函数] 批量生成、添加、下载、删除                         L1488 / L1942 / L1963 / L1996
 *     ├─ [函数] 读取日志与待办、校验重叠、交接与清理               L1136 / L1177 / L1223 / L1240
 *     ├─ [函数] 候选定稿、单次查询与提交、批量查询、按编号恢复     L1261 / L1288 / L1320 / L1368 / L1449
 *     ├─ [副作用] 账号与项目切换清理、挂载恢复                     L1000 / L1468
 *     ├─ [副作用] 缓存订阅、资产删除和滚动加载                     L1888 / L1922 / L2099
 *     └─ [渲染] SubjectWorkspace、SingleGeneration 与 ConfirmDialog   L2154 / L2347
 *
 * ─── 更新记录 ──────────────────────────────────────────────────────
 *   2026-12-11  单次生成任务查询切换 v1；主体删除解除持有，不清理个人历史。
 *   2026-12-07  历史事件仅刷新候选，不回填编辑字段、不写封面；独立 primary_image 保留定稿。任务/缓存/保存编排暂集中；后续按任务恢复边界拆分。
 *   2026-10-20  主体独立缓存校验及读写确认，损坏保留、提交前阻断；清理失败保留任务，完成结果保存失败留会话并提示。任务/认证/缓存/分页副作用集中编排暂保留；验证提交/恢复/收尾，未作视觉修改。
 *   2026-10-20  共用存储异常阻止提交；读取失败提示并暂停恢复，清理传入账号；编号写失败保留保护，离页迟到编号仍登记原归属。页面超规模因任务/缓存/分页集中编排暂保留；验证生成/恢复/收尾，主体独立缓存待下一项。
 *   2026-10-19  详情回填保护本面板上传并在更新执行时复核会话/定稿版本；保存与音色保护保留。任务/认证副作用暂保留。
 *   2026-10-19  已编辑字段拒绝迟到详情覆盖，加载就绪补存草稿，关闭保存失败保留面板；受控列表由 Home 管理。
 *   2026-09-18  删除已无运行时引用的旧主体页 Toast 展示；反馈统一由 GlobalToast 承接
 *   2026-07-16  迁移 SubjectExtractionState 至 components/subject/SubjectExtractionState.jsx；页面仅传入加载文案和重试回调
 *   2026-07-16  新增 SubjectEditorSlot 统一三类主体编辑面板接线；页面继续持有列表写回与封面 API 副作用
 *   2026-07-16  迁移 SubjectEmptyIcons 至 components/subject/SubjectEmptyIcons.jsx；页面通过显式 emptyIcons 传递，保留列表状态和业务副作用
 *   2026-07-16  迁移旧 Toast 展示；当时主体页和编辑面板继续持有 Toast 状态、定时器与业务触发
 *   2026-07-16  迁移 ConfirmStoryboardModal 至 components/subject；页面保留确认状态和重新生成副作用
 *   2026-07-17  迁移 SubjectEditForm，页面保留编辑状态、生成 API、任务轮询和图片副作用
 *   2026-07-24  主体编辑自动保存按变更字段增量提交，收口 PATCH 异常，避免提示词保存连带提交整套生图配置
 *   2026-07-15  抽离主体卡片、更多菜单和新增卡片到主体业务域组件
 *   2026-07-15  抽离主体编辑区右侧图片列表、上传卡片和图片卡片
 *   2026-07-15  抽离主体编辑区参考图字段、上传卡片和悬浮预览
 *   2026-07-15  抽离主体生图方式选择区
 *   2026-07-15  将主体生图模型、比例、分辨率选择器提升为可复用 Select 基础组件
 *   2026-07-15  抽离主体编辑面板底部生成动作区，页面保留生成请求与任务轮询
 *   2026-07-15  抽离主体编辑面板标题和关闭动作，页面保留面板生命周期
 *   2026-07-15  抽离主体名称、描述、提示词字段组合，页面保留字段状态与保存回调
 *   2026-07-15  抽离主体音色选择弹窗，性别和年龄复用通用 Select
 *   2026-07-31  主体卡片支持直接清除已添加音色，兼容音色库删除后的旧引用
 *   2026-07-31  服务端主体列表返回 voice_id=null 时同步清除本地音色映射，修复刷新后旧音色复现
 *   2026-07-31  取消音色优先依据 PATCH 返回结果，兼容主体列表最终一致性延迟
 *   2026-08-07  主体编辑面板未保存画面比例时默认选择 16:9，不再继承项目画幅
 *   2026-08-21  角色 Tab 新增 Seedance 真人素材认证入口和工具栏认证模式切换
 *   2026-07-31  主体列表首屏请求期间显示 DotsLoading，请求完成且为空后才显示抽取失败态
 *   2026-07-31  编辑主体候选图首次请求期间保留加载占位，避免已有候选图尚未返回时误显示为空列表
 *   2026-08-03  主体删除事件携带已清理的项目资产 ID，联动分镜、资产库和资产选择弹窗移除残留引用
 *   2026-08-03  主体初始化候选图排除参考图资产，修复参考图重新出现在右侧候选列表
 *   2026-08-03  参考图异步回读后再次过滤候选状态，修复上传参考图与候选资产请求时序导致的回归
 *   2026-08-03  删除主体前先解绑参考图，并从候选资产清理集合排除，避免误删被引用原图
 *   2026-08-03  统一兼容空数组遮蔽嵌套参考图，以及嵌套 asset/image 身份，删除前无法读取详情时中止
 *   2026-08-03  参考图候选过滤统一使用资产 ID/地址身份键，修复参考图再次混入右侧列表
 *   2026-08-03  初始化请求不再用旧空参考图覆盖上传中的参考图，避免候选列表回归
 *   2026-08-05  主体详情接入本地缓存，编辑弹窗优先恢复缓存并后台校验，减少重复打开等待
 *   2026-09-01  主体候选图缓存改为候选列表加载后的增量合并，避免首屏数据源不一致
 *   2026-09-01  编辑弹窗每次打开主动刷新主体详情，缓存仅用于补齐历史候选图
 *   2026-08-05  参考图快照同步写入本地存储，编辑弹窗初始化时立即恢复图片地址
 *   2026-07-15  抽离主体页工具栏和标签导航，页面保留业务状态与回调
 *   2026-07-15  抽离主体详情候选图/参考图映射、去重和单一定稿纯函数
 *   2026-07-15  抽离参考图详情快照转换和主体生图参数组装纯函数
 *   2026-07-15  抽离主体生图结果标准化与错误消息适配纯函数
 *   2026-07-15  抽离主体任务状态、终态与按主体结果读取适配纯函数，页面保留轮询和副作用
 *   2026-07-15  抽离主体图片上传、下载和定稿动作适配，页面保留状态与反馈副作用
 *   2026-07-15  修正 SubjectGrid 接入、组件定义及所有实际结构索引行号
 *   2026-07-15  稳定主体图片动作句柄并移除已迁移的页面 API 导入
 *   2026-07-15  SubjectPage 收尾：核对动作链路、清理失效引用并同步结构索引
 *   2026-07-17  复用模型 fallback 与 createSubjectImageItem，页面继续持有恢复轮询和状态写回
 *   2026-07-22  批量生成进行中允许关闭批量生成弹窗，后台任务继续执行
 *   2026-07-22  主体编辑草稿改为防抖实时保存，关闭前刷新并恢复生成配置与参考图
 *   2026-07-22  主体参考图与右侧候选图分流；候选上传不再调用主体参考图接口，分镜页同类状态链路已复核
 *   2026-07-28  候选区本地上传/资产库选择写入项目资产并绑定 subject_id；初始化合并绑定资产，刷新后恢复候选图
 *   2026-07-28  候选图所有来源统一支持定稿；普通项目资产走 assets is_primary，主体生成图走候选图 set-primary
 *   2026-07-28  主体候选图按生成/上传时间倒序，最新进入候选列表的图片置顶
 *   2026-07-23  主体删除改走主体专用删除接口；下载文件名统一为项目名_主体类型_主体名称
 *   2026-07-23  接收 Home 的主体抽取活动状态，刷新恢复期间持续显示加载动画
 *   2026-07-27  主体抽取加载文案优先展示 Home 传入的任务 status_message，接口缺失时沿用轮换兜底文案
 *   2026-07-23  批量生成候选图缓存按图片地址去重，修复首次打开编辑弹窗重复展示
 *   2026-07-16  迁移主体任务恢复标签 setter 和默认提示词纯函数；页面保留状态与副作用
 *   2026-07-16  抽离主体面板会话缓存和 pending 任务持久化桥接；页面保留轮询与写回
 *   2026-07-16  依据当前代码重新核对主体页结构索引、状态边界和渲染终点
 *   2026-07-17  迁移 SubjectGridViewport 至 components/subject；页面继续持有主体列表状态、分页和业务回调
 *   2026-07-17  迁移 SubjectWorkspace 至 components/subject；页面继续通过 children 保留编辑面板、弹窗和业务副作用
 *   2026-07-15  主体确认弹窗取消/确认、提取失败重试统一复用 components/ui/Button；保留关闭图标按钮等专用交互
 *   2026-07-09  取消定稿改走语义化接口 apiUnsetPrimarySubjectImage，移除本地兜底状态
 *   2026-07-06  单主体与批量生图统一任务轮询并修复刷新后的重复占位
 *   2026-07-03  修复媒体详情弹窗参考图数据源
 * 2026-10-23：模型目录仅采用服务器可用项，失败/空目录暂停提交并保留草稿。
 *   2026-11-23  列表加载统一青色圆点，首屏居中、追加置底。
 *   2026-12-17  单图和批量结果按候选身份合并，定稿回显核对回执与手动版本。任务恢复与会话缓存共用写入顺序，角色音色绑定和解绑同步到分镜。
 *   2026-12-17  本页协调批量生成和恢复，合并已确认的逐项失败及待确认提示，复核会话隔离和已生成图片保留。
 *   2026-12-18  主体列表 L1963 与编辑面板 L757 按实际图片格式下载，沿用页面的反馈与会话管理。
 *   2026-12-18  SubjectBatchGeneration 按定稿过滤并分批，页面协调受理、定稿写回及刷新恢复，核验跨批失败汇总与待确认暂停。
 *   2026-12-18  批量生图在首次受理或无编号整批完成时扣减未提交数，受理前失败保留当前批。
 *   2026-12-19  页面统一协调单次与批量提交、跨刷新恢复及定稿，复用确认弹窗。轮询和账号生命周期集中保留，验证拒单、未知、重叠和手动定稿。
 */
import { planSubjectBatches, readSkippedBatchSubjects, recoverSubjectBatchSubmission } from '../api/SubjectBatchGeneration.js';
import { readSubjectGenerationTask, recoverSubjectSubmission } from '../api/SubjectGeneration.js';

import { createContext, useContext, useState, useRef, useEffect, useMemo, useCallback } from 'react';
import ConfirmDialog from '../components/ConfirmDialog';
import { finishSubjectWrite, subjectWriteIds } from '../api/projectWriteJournal';
import SubjectImageList from '../components/subject/SubjectImageList';
import { mergeSubjectDetailUploads, mapSubjectImageResponse } from '../components/subject/SubjectImageMappers';
import ConfirmStoryboardModal from '../components/subject/ConfirmStoryboardModal';
import BatchGenerateModal from '../components/BatchGenerateModal';
import { SubjectGenerationAction, SubjectPanelHeader, SubjectEmptyIcons, SubjectExtractionLoading, SubjectDataLoading, SubjectExtractionError, SubjectEditorSlot, SubjectWorkspace, SubjectEditForm, buildSubjectGenerationParams, createSubjectImageActionHandlers, createSubjectImageItem, extractSubjectImageResult, getSubjectGenerationErrorMessage, isSubjectTaskTerminal, getSubjectTaskResults, getSubjectTaskResult, mapReferenceImageIdsForModal, mergeSubjectImages, filterSubjectImagesByReferences, getSubjectCandidateImagesFromResponse, buildSubjectCertificationMap, getCurrentSubjectCertification } from '../components/subject';
import { DubbingVoiceModal } from '../components/creation';
import { showGlobalToast } from '../stores/toastStore';
import { apiDeleteSubjectImage, apiCreateSubject, apiUpdateSubject, apiDeleteSubject, apiGenerateSubjectImage, apiGetSubjects, apiBatchGenerateStream, apiGetSubjectDetail, apiGetSubjectImages, apiDownloadSubjectImage } from '../api/subject';


// 模型能力直接从后端 capabilities 获取
import { useAvailableModels } from '../hooks/useAvailableModels';
import ModelReadStatus from '../components/feedback/ModelReadStatus';
import { apiGetVoices, apiResolveVoicePreview } from '../api/voices';
import { normalizeImageUrl } from '../utils/imageUrl';
import { getSubjectReferenceImageIdentities, getSubjectReferenceImagesFromResponse, getSubjectReferenceSnapshot } from '../utils/referenceMediaAdapter';
import { normalizeSubjects as normalizeSubjectList } from '../utils/subjectAdapter';
import { addPendingTask, removePendingTask, getPendingTasks } from '../utils/taskPersistence';
import { peekCacheEntry, subscribe } from '../utils/cache';
import { getAuthSessionGeneration, getAuthSessionUserId, getToken } from '../api/request';
import { subscribeAssetChanges } from '../utils/assetManagementEvents';
import { K, MEDIUM } from '../utils/cacheKeys';
import { defaultPromptForTab, getPendingGenTabSetter } from '../utils/subjectPendingGenerationAdapter';
import { clearSubjectPanelState, readSubjectPanelState, saveSubjectPanelState } from '../utils/subjectPanelStorage';
import { getSubjectGenerationScope, belongsToSubjectOwner } from '../utils/subjectPendingGenerationStore';
import { beginManualPrimary, getPrimaryVersion, canApplyAutomaticPrimary, saveAutomaticPrimary } from '../components/subject/SubjectPrimaryCoordinator';
import { downloadImageBlob } from '../utils/downloadBlob';
import { startDownloadFeedback } from '../utils/downloadFeedback';
import { normalizeSubjectImageModels } from '../components/subject/SubjectModelAdapter';
import { apiBindSubjectFinalAsset, apiListLiveMaterialAssets, apiListLiveMaterialGroups, apiListLiveMaterialSubjectBindings } from '../api/liveMaterials';

const SUBJECT_LOADING_TEXTS = ['正在抽取剧本灵魂', '正在抽取剧本主角', '正在抽取剧本配角', '正在抽取场景', '正在抽取道具'];

function sanitizeDownloadPart(value, fallback) {
  const normalized = Array.from(String(value ?? '').trim())
    .filter((character) => character.charCodeAt(0) >= 32)
    .join('')
    .replace(/[\\/:*?"<>|]/g, '_');
  return normalized || fallback;
}

function getSubjectDownloadName(projectName, subject, subjectType) {
  const typeLabel = { character: '角色', scene: '场景', prop: '道具' }[subjectType] || '主体';
  return `${sanitizeDownloadPart(projectName, '项目')}_${typeLabel}_${sanitizeDownloadPart(subject?.name, '未命名主体')}`;
}

// ── 工具：触发浏览器下载 Blob ──────────────────────────────────────────
// ── Confirm storyboard modal (二次确认弹窗) ────────────────────────────────

// 未提供外部主体数据时保持空列表，不注入示例角色。

const INITIAL_CHARS = [];

// Per-model upload limits


// 模块级缓存：跨弹窗打开/关闭保留生成中的图片状态
// key: subjectId, value: { placeholderId, status: 'pending'|'done', imageUrl?, rawUrl? }
const PENDING_GEN_POLL_MS = 3000;
const PENDING_GEN_STALE_MS = 15 * 60 * 1000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// 面板重新打开时，用已返回的候选补齐在途详情请求未覆盖的新图。
const batchGeneratedImagesCache = new Map();

function appendBatchGeneratedImage(subjectId, rawUrl, candidate, primary, version) {
  const image = mapSubjectImageResponse({ ...candidate, image_url: rawUrl, is_primary: false });
  if (primary?.primaryCandidateId === image.id) image.automaticPrimaryVersion = version;
  const existing = batchGeneratedImagesCache.get(subjectId) || [];
  if (existing.some(item => item.id === image.id)) return;
  batchGeneratedImagesCache.set(subjectId, [...existing, image]);
}

const SingleGeneration = createContext(null);

function EditSubjectPanel({ projectId, ownerId, char, tabLabel = '角色', onClose, onCommit, onCoverChange, refreshToken, isBatchLoading = false }) {
  const startSingle = useContext(SingleGeneration);
  const pendingGenerations = useMemo(() => getSubjectGenerationScope(projectId, ownerId, error => showGlobalToast(error.message, 'error')), [projectId, ownerId]);
  // ── 从后端拉取模型列表，直接使用后端 capabilities ──────────────
  const { models: availableModels, loading: modelsLoading, error: modelsError, retry: retryModels } = useAvailableModels('image');
  const imageModels = useMemo(() => normalizeSubjectImageModels(availableModels), [availableModels]);

  // 本地表单状态必须先于模型加载 effect 声明，避免 effect 闭包引用尚未声明的 setter。
  const [promptText, setPromptText] = useState(char?.prompt || char?.prompt_text || '');
  const [selectedModel, setSelectedModel] = useState(char?.model || char?.default_image_model || imageModels[0]?.value || '');
  const [selectedRatio, setSelectedRatio] = useState(char?.ratio || '16:9');
  const [selectedResolution, setSelectedResolution] = useState(char?.resolution || '2K');
  const [genMode, setGenMode] = useState('three_view');
  const [generatedImages, setGeneratedImages] = useState([]);
  const [refImageIds, setRefImageIds] = useState(() => {
    const snapshot = getSubjectReferenceSnapshot(projectId, char?.id);
    return snapshot !== null
      ? snapshot
      : (Array.isArray(char?.reference_image_ids) ? char.reference_image_ids : []);
  });
  const referencePersistenceRef = useRef(null);
  const latestRefImageIdsRef = useRef(refImageIds);
  const uploadingAssetIdsRef = useRef(new Set());
  const primaryOperationRef = useRef({ pending: false, version: 0 });
  const [mediaDetailOpen, setMediaDetailOpen] = useState(false);
  const [mediaDetailActiveIdx, setMediaDetailActiveIdx] = useState(0);
  const isMountedRef = useRef(true); // 跟踪组件是否已挂载，关闭弹窗后仍让请求跑完
  const deletedAssetIdsRef = useRef(new Set());
  const historyRefreshVersionRef = useRef(0);
  const [detailLoaded, setDetailLoaded] = useState(false);
  const saveTimerRef = useRef(null);
  const draftRef = useRef(null);
  const draftDirtyRef = useRef(false);
  const draftFieldsRef = useRef(new Set());
  // 保存队列会清空待保存字段；编辑归属必须持续到本次面板关闭。
  const editedFieldsRef = useRef(new Set());
  const saveChainRef = useRef(Promise.resolve());
  const draftVersionsRef = useRef({});
  const [saveSession] = useState(() => getAuthSessionGeneration());
  const isSaveCurrent = useCallback(() => isMountedRef.current
    && !!getToken() && saveSession === getAuthSessionGeneration(), [saveSession]);

  useEffect(() => {
    latestRefImageIdsRef.current = refImageIds;
  }, [refImageIds]);

  const [, setPrimaryImageUrl] = useState(null);
  const [, setPrimaryImageId] = useState(null);

  useEffect(() => {
    if (modelsLoading || editedFieldsRef.current.has('genConfig') || char?.model || char?.default_image_model) return;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
    const first = imageModels.find(model => model.is_default) || imageModels[0];
    const restored = char?.gen_config?.model;
    if (restored && imageModels.some(model => model.value === restored)) setSelectedModel(restored);
    else if (first) setSelectedModel(first.value);
    });
    return () => { active = false; };
  }, [modelsLoading, imageModels, char?.model, char?.default_image_model, char?.gen_config?.model]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => { isMountedRef.current = false; };
  }, []);

  useEffect(() => {
    function handleAssetsDeleted(event) {
      if (event.detail?.projectId && event.detail.projectId !== projectId) return;
      (event.detail?.assetIds || []).forEach((id) => deletedAssetIdsRef.current.add(String(id)));
      setGeneratedImages((prev) => prev.filter((image) => {
        const imageId = image.assetId || image.id;
        return !deletedAssetIdsRef.current.has(String(imageId));
      }));
    }
    window.addEventListener('project-assets:deleted', handleAssetsDeleted);
    return () => window.removeEventListener('project-assets:deleted', handleAssetsDeleted);
  }, [projectId]);

  // ── 从后端拉取主体详情和已生成图片 ─────────────────────────────
  useEffect(() => {
    if (!projectId || !char?.id) return;
    let cancelled = false;
    const historyVersion = historyRefreshVersionRef.current;

    // ── 读取批量生成缓存，待候选图列表加载完成后统一合并 ─────────
    const cachedImages = batchGeneratedImagesCache.get(char.id) || [];
    // 缓存只作为候选列表加载完成后的增量补充，不在这里直接写入右侧列表。
    // 否则弹窗首屏会先展示“上次生成结果”，随后又被候选图接口结果替换。

    // ── 检查跨弹窗单主体生成缓存，立即展示但仍继续读取后端历史数据 ──
    const pendingPreflight = pendingGenerations.get(char.id);
    if (pendingPreflight?.status === 'done') {
      // 完成缓存只提供本次新结果，等候选图列表加载完成后统一合并。
      // 恢复生成参数，避免跳过 API 后字段为空
      if (pendingPreflight.genParams) {
        const { genParams } = pendingPreflight;
        queueMicrotask(() => {
          if (cancelled) return;
          if (!editedFieldsRef.current.has('prompt')) setPromptText(genParams.prompt || '');
          if (editedFieldsRef.current.has('genConfig')) return;
          if (genParams.model) setSelectedModel(genParams.model);
          if (genParams.ratio) setSelectedRatio(genParams.ratio);
          if (genParams.resolution) setSelectedResolution(genParams.resolution);
        });
      }
    }

    (async () => {
      // 只拉一次详情，SubjectDetailResponse 包含：
      //   subject (SubjectResponse)
      //   primary_image (SubjectImageResponse | null)
      //   candidate_images (SubjectImageResponse[])
      //   reference_images (SubjectReferenceImage[])
      //   latest_generate_config (SubjectGenerateConfig | null)
      const detailCacheEntry = peekCacheEntry(K.subjectDetail(projectId, char.id), MEDIUM.CONTENT);
      console.log(
        detailCacheEntry
          ? '[SubjectPage] 主体详情命中本地缓存，先使用缓存打开：'
          : '[SubjectPage] 主体详情未命中本地缓存，开始请求：',
        char.id,
      );
      // 先恢复主体详情和参考图；右侧候选资产较慢时不能阻塞编辑面板的首屏显示。
      // 每次编辑弹窗打开都主动读取当前主体详情；本地快照只负责接口暂时未返回的历史候选图补齐，
      // 不能把快照当成完整列表，否则生成后的新图可能遮蔽历史候选图。
      const primaryVersion = primaryOperationRef.current.version;
      const sharedPrimaryVersion = getPrimaryVersion(projectId, char.id);
      const detailRes = await apiGetSubjectDetail(projectId, char.id, { fresh: true }).catch(() => null);
      if (cancelled || !isSaveCurrent()) return;

      if (!detailRes) {
        if (!editedFieldsRef.current.has('prompt') && !promptText) setPromptText(defaultPromptForTab(tabLabel));
        setDetailLoaded(true);
        return;
      }

      // ── 从 subject 字段读取基础信息 ──────────────────────────────
      const subject = detailRes.subject || detailRes;   // 兼容后端扁平返回
      const genCfg = detailRes.latest_generate_config || subject.gen_config || {};

      if (!editedFieldsRef.current.has('prompt') && subject.prompt != null) setPromptText(subject.prompt);
      if (!editedFieldsRef.current.has('genConfig')) {
      if (genCfg.model || subject.model) setSelectedModel(genCfg.model || subject.model);
      if (genCfg.ratio || subject.ratio) setSelectedRatio(genCfg.ratio || subject.ratio);
      if (genCfg.resolution || genCfg.size || subject.resolution) {
        setSelectedResolution(genCfg.resolution || genCfg.size || subject.resolution);
      }
      if (genCfg.generation_mode) setGenMode(genCfg.generation_mode);
      }
      const responseReferenceImages = getSubjectReferenceImagesFromResponse(detailRes);
      const cachedReferenceImages = getSubjectReferenceSnapshot(projectId, char.id);
      // 参考图接口成功写入后，详情接口可能短暂返回旧快照；关闭弹窗再打开时优先
      // 使用本次已确认的快照。缓存中的空数组也有意义，代表用户刚完成了清空绑定。
      const referenceImages = cachedReferenceImages !== null
        ? cachedReferenceImages
        : responseReferenceImages;
      const currentReferenceImages = latestRefImageIdsRef.current;
      // 初始化详情可能早于参考图上传完成返回旧快照；此时不能用空数组覆盖
      // 当前弹窗已经拿到的参考图，否则并行候选资产请求会再次把它显示出来。
      const effectiveReferenceImages = referenceImages.length > 0 || currentReferenceImages.length === 0
        ? referenceImages
        : currentReferenceImages;
      if (Array.isArray(effectiveReferenceImages)) {
        const nextRefImageIds = effectiveReferenceImages.map((image) => {
          const identities = getSubjectReferenceImageIdentities([image]);
          const id = identities.ids[0] || (typeof image === 'string' ? image : null);
          const url = identities.urls[0] || (typeof image === 'string' && /^(https?:|blob:|\/)/i.test(image) ? image : null);
          return { id, assetId: id, url };
        }).filter((image) => image.id || image.url);
        setRefImageIds(nextRefImageIds);
        // 参考图与候选图请求并行时，候选列表可能已先写入状态；
        // 详情回读拿到参考图后立即清理同一资产，避免参考图回归右侧列表。
        setGeneratedImages((prev) => filterSubjectImagesByReferences(prev, nextRefImageIds));
      }

      // v1 的候选已包含在详情快照，不再扫描个人资产并猜测主体归属。
      const subjectAssets = [];
      if (cancelled || !isSaveCurrent()) return;

      // 检查是否有进行中/已完成的跨弹窗生成
      const pending = pendingGenerations.get(char.id);
      // 参考图只用于生成输入；详情弹窗的参考图必须来自候选图片自身原数据。
      const finalImages = mergeSubjectImages({
        // 使用最新候选快照，避免缓存把已经删除的历史重新加入列表。
        candidateImages: getSubjectCandidateImagesFromResponse(detailRes),
        subjectAssets,
        referenceImages: effectiveReferenceImages,
        pending: pending?.status === 'done' ? pending : null,
      }).filter((image) => {
        const imageId = image.assetId || image.id;
        return !deletedAssetIdsRef.current.has(String(imageId));
      });
      const resolvedPendingImage = pendingPreflight?.status === 'done'
        ? createSubjectImageItem({
          rawUrl: pendingPreflight.rawUrl,
          id: pendingPreflight.realId || pendingPreflight.placeholderId,
          refImages: pendingPreflight.refImages || [],
          createdAt: pendingPreflight.createdAt || Date.now(),
        })
        : null;
      if (pending?.status === 'done') {
        pendingGenerations.delete(char.id);
      }
      if (pendingPreflight?.status === 'done') {
        pendingGenerations.delete(char.id);
      }

      const candidateImages = [
        ...finalImages,
        // 候选图接口已经返回最新结果时，以接口对象为准；缓存只负责补缺。
        resolvedPendingImage,
        ...cachedImages,
      ].filter(Boolean);
      const canSyncPrimary = historyVersion === historyRefreshVersionRef.current
        && primaryVersion === primaryOperationRef.current.version
        && canApplyAutomaticPrimary(projectId, char.id, sharedPrimaryVersion)
        && !primaryOperationRef.current.pending;
      if (canSyncPrimary) {
        setGeneratedImages(prev => {
          if (cancelled || !isSaveCurrent()
            || historyVersion !== historyRefreshVersionRef.current
            || !canApplyAutomaticPrimary(projectId, char.id, sharedPrimaryVersion)
            || primaryVersion !== primaryOperationRef.current.version || primaryOperationRef.current.pending) return prev;
          return mergeSubjectDetailUploads(prev, candidateImages, latestRefImageIdsRef.current, deletedAssetIdsRef.current);
        });
      }
      if (cachedImages.length > 0) {
        batchGeneratedImagesCache.delete(char.id);
      }

      setDetailLoaded(true);
      if (!canSyncPrimary) return;

      // 独立定稿关系优先；删除历史不等于取消定稿。
      const primaryImage = detailRes.primary_image || detailRes.primaryImage;
      const _settledImg = (primaryImage ? mapSubjectImageResponse(primaryImage) : null)
        || finalImages.find((img) => img.settled && img.rawUrl);
      if (_settledImg) {
        setPrimaryImageUrl(_settledImg.rawUrl);
        setPrimaryImageId(_settledImg.id);
        onCoverChange?.(_settledImg.rawUrl, { persist: false });
      } else if (Object.hasOwn(detailRes, 'primary_image') || Object.hasOwn(detailRes, 'primaryImage')) {
        // 只有独立定稿字段明确为空时才清除封面；候选历史缺失不代表取消定稿。
        // 候选普通图也不能充当封面，封面来源必须是候选图中的唯一 settled 图。
        setPrimaryImageUrl(null);
        setPrimaryImageId(null);
        // 读取详情只同步显示，不发起取消定稿请求。
        if (char?.imageUrl) onCoverChange?.(null, { persist: false });
      }
    })();

    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, char?.id, refreshToken]);

  // Only refresh candidates. Do not reload editor fields or write the primary cover.
  useEffect(() => {
    let active = true;
    let version = 0;
    const unsubscribe = subscribeAssetChanges(({ domain }) => {
      if ((domain !== 'history' && domain !== 'focus') || !projectId || !char?.id) return;
      const request = ++version;
      historyRefreshVersionRef.current += 1;
      void (async () => {
        const [detail, subjectAssets] = await Promise.all([
          apiGetSubjectDetail(projectId, char.id, { fresh: true }),
          Promise.resolve([]),
        ]);
        if (!active || request !== version || !isSaveCurrent()) return;
        const incoming = mergeSubjectImages({
          candidateImages: getSubjectCandidateImagesFromResponse(detail), subjectAssets,
          referenceImages: latestRefImageIdsRef.current,
        });
        setGeneratedImages((previous) => {
          if (!active || request !== version || !isSaveCurrent()) return previous;
          const primary = previous.find((image) => image.settled);
          return mergeSubjectDetailUploads(previous, incoming, latestRefImageIdsRef.current, deletedAssetIdsRef.current)
            .map((image) => ({ ...image, settled: Boolean(primary && image.id === primary.id) }));
        });
      })().catch((error) => {
        if (active && request === version && isSaveCurrent()) showGlobalToast(error.message || '历史同步失败，请重新打开主体', 'error');
      });
    });
    return () => { active = false; unsubscribe(); };
  }, [projectId, char?.id, tabLabel, isSaveCurrent, pendingGenerations]);

  // ── 批量生成：占位槽插入 & 完成后消费缓存 ─────────────────────
  const BATCH_PLACEHOLDER = '__batch_loading__';
  const prevBatchLoadingRef = useRef(isBatchLoading);
  useEffect(() => {
    const wasLoading = prevBatchLoadingRef.current;
    prevBatchLoadingRef.current = isBatchLoading;

    if (isBatchLoading && !wasLoading) {
      // 批量生成开始（面板已打开的情况下）：插入占位槽
      // 单次和批量都以页面在途状态展示一个占位槽
      setGeneratedImages(prev => {
        if (prev.some(img => img.id === BATCH_PLACEHOLDER)) return prev;
        // 若已有 pending 占位槽（单主体生成路径），跳过避免双占位
        if (prev.some(img => String(img.id).startsWith('generated-') && !img.rawUrl)) return prev;
        return [{ url: null, settled: false, id: BATCH_PLACEHOLDER, isReference: false }, ...prev];
      });
    } else if (!isBatchLoading && wasLoading) {
      // 批量生成结束：消费缓存，用真实图片替换占位槽
      const newImgs = batchGeneratedImagesCache.get(char.id) || [];
      if (newImgs.length > 0) {
        batchGeneratedImagesCache.delete(char.id);
        // 批量流结束后，用外部缓存结果替换占位槽。
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setGeneratedImages(prev => {
          const without = prev.filter(img => img.id !== BATCH_PLACEHOLDER);
          const ids = new Set(without.map(img => img.id));
          const toAdd = newImgs.filter(img => !ids.has(img.id));
          const images = toAdd.length ? [toAdd[0], ...without, ...toAdd.slice(1)] : without;
          const version = getPrimaryVersion(projectId, char.id);
          const primary = newImgs.findLast(img => img.automaticPrimaryVersion === version);
          return primary ? images.map(img => ({ ...img, settled: img.id === primary.id })) : images;
        });
      } else {
        // 无缓存（可能已被消费）：只移除占位槽
        setGeneratedImages(prev => prev.filter(img => img.id !== BATCH_PLACEHOLDER));
      }
    }
  // 生成完成时按所属项目与主体核对手动定稿版本。
  }, [isBatchLoading, projectId, char?.id]);

  // 面板刚打开时，若已在批量生成中且 detail 加载完成，同步插入占位槽
  useEffect(() => {
    if (isBatchLoading && detailLoaded) {
      // 面板打开时需要立即显示正在运行的批量任务占位槽。
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setGeneratedImages(prev => {
        if (prev.some(img => img.id === BATCH_PLACEHOLDER)) return prev;
        // 若已有 pending 占位槽（单主体生成路径），跳过避免双占位
        if (prev.some(img => String(img.id).startsWith('generated-') && !img.rawUrl)) return prev;
        return [{ url: null, settled: false, id: BATCH_PLACEHOLDER, isReference: false }, ...prev];
      });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailLoaded]);

  // 获取当前模型的能力配置（直接从后端 capabilities 读取）
  const currentModel = useMemo(
    () => imageModels.find(m => m.value === selectedModel) || {},
    [imageModels, selectedModel]
  );
  // 比例根据当前选中的分辨率动态获取，不同分辨率可能支持不同比例
  const availableRatios = useMemo(() => {
    const resRatios = currentModel.resolutionSizeMap?.[selectedResolution];
    // 空映射（resolutionSizeMap[res] 为 {}）表示「该分辨率不限制比例」，回退到模型全局比例，
    // 否则会把比例错误过滤成空白（新接入模型常为空 resolution_size_map）
    if (resRatios && Object.keys(resRatios).length > 0) return Object.keys(resRatios);
    return currentModel.ratios || [];
  }, [currentModel, selectedResolution]);
  // Filter resolutions to only those supporting the current ratio (reverse direction)
  const availableResolutions = useMemo(() => {
    const resList = currentModel.resolutions || [];
    const map = currentModel.resolutionSizeMap || {};
    if (selectedRatio && Object.keys(map).length > 0) {
      return resList.filter(res => {
        const ratios = map[res] || {};
        return Object.keys(ratios).length === 0 || Object.keys(ratios).includes(selectedRatio);
      });
    }
    return resList;
  }, [currentModel, selectedRatio]);
  const maxRefImages = currentModel.maxRefImages || 3;

  // 当模型切换时（非首次加载），保留当前比例/分辨率（若新模型支持）
  const prevModelRef = useRef(selectedModel);
  useEffect(() => {
    // 跳过首次渲染（初始化）
    if (!detailLoaded) {
      prevModelRef.current = selectedModel;
      return;
    }
    // 只有用户主动切换模型时才处理
    if (prevModelRef.current === selectedModel) return;
    prevModelRef.current = selectedModel;

    const newModel = imageModels.find(m => m.value === selectedModel);
    const resList = newModel?.resolutions || [];
    if (resList.length > 0) {
      // 若新模型支持当前分辨率则保留，否则回退到第一个
      const currentResSupported = resList.includes(selectedResolution);
      const newRes = currentResSupported ? selectedResolution : resList[0];
      // 模型能力来自异步接口，切换模型后必须同步修正无效选项。
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSelectedResolution(newRes);
      // 若新模型在该分辨率下支持当前比例则保留
      const resRatios = newModel?.resolutionSizeMap?.[newRes];
      if (resRatios) {
        const ratioKeys = Object.keys(resRatios);
        if (currentResSupported && ratioKeys.includes(selectedRatio)) {
          setSelectedRatio(selectedRatio);
        } else {
          setSelectedRatio(ratioKeys[0] || '16:9');
        }
      }
    } else {
      setSelectedResolution('');
      setSelectedRatio('16:9');
    }
  }, [selectedModel, detailLoaded, imageModels, selectedResolution, selectedRatio]);

  // 当选中的分辨率/比例不在当前模型支持列表中时，自动修正到第一个可用值
  useEffect(() => {
    if (!availableResolutions.includes(selectedResolution)) {
      // 模型能力联动后修正失效分辨率，避免选择器展示不可提交的值。
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSelectedResolution(availableResolutions[0]);
    }
  }, [availableResolutions, selectedResolution]);
  useEffect(() => {
    if (availableRatios.length === 0) return;
    if (!availableRatios.includes(selectedRatio)) {
      // 模型能力联动后修正失效比例，避免选择器展示不可提交的值。
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSelectedRatio(availableRatios.includes('16:9') ? '16:9' : availableRatios[0]);
    }
  }, [availableRatios, selectedRatio]);

  const showToast = useCallback((msg, type = 'success') => {
    showGlobalToast(msg, type);
  }, []);
  const [charName, setCharName] = useState(char?.name ?? '');
  const [nameConflict, setNameConflict] = useState(null);
  const [charDesc, setCharDesc] = useState(char?.desc ?? '');
  useEffect(() => {
    draftRef.current = {
      name: charName,
      description: charDesc,
      prompt: promptText,
      genConfig: {
        model: selectedModel,
        ratio: selectedRatio,
        resolution: selectedResolution,
        generation_mode: genMode,
      },
    };
  }, [charName, charDesc, promptText, selectedModel, selectedRatio, selectedResolution, genMode]);
  const enqueueDraftSave = useCallback(() => {
    if (!isSaveCurrent() || !draftDirtyRef.current || !draftRef.current) return saveChainRef.current;
    const draft = draftRef.current;
    const fields = new Set(draftFieldsRef.current);
    const versions = { ...draftVersionsRef.current };
    saveChainRef.current = saveChainRef.current.catch(() => {}).then(async () => {
      if (!isSaveCurrent()) return;
      try {
        await onCommit?.(draft, fields, isSaveCurrent);
        if (!isSaveCurrent()) return;
        if (fields.has('name')) setNameConflict(current => current?.name === draft.name ? null : current);
        // 仅确认本次快照：请求期间的新输入仍需保存。
        fields.forEach((field) => {
          if (draftVersionsRef.current[field] === versions[field]) draftFieldsRef.current.delete(field);
        });
        draftDirtyRef.current = draftFieldsRef.current.size > 0;
      } catch (error) {
        if (!isSaveCurrent()) return;
        if (error?.code === 'SUBJECT_NAME_CONFLICT' && fields.has('name')) {
          setNameConflict({ name: draft.name });
          return;
        }
        console.error('[SubjectPage] 保存主体编辑内容失败:', error);
        showToast('主体修改尚未保存，请重试关闭面板或继续编辑', 'error');
      }
    });
    return saveChainRef.current;
  }, [isSaveCurrent, onCommit, showToast]);
  const scheduleDraftSave = useCallback(() => {
    if (!draftDirtyRef.current || !detailLoaded) return;
    clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      enqueueDraftSave();
    }, 400);
  }, [detailLoaded, enqueueDraftSave]);
  useEffect(() => {
    // 用户可在详情等待期间输入；详情就绪后补发尚未排入队列的草稿。
    if (detailLoaded && draftDirtyRef.current) scheduleDraftSave();
  }, [detailLoaded, scheduleDraftSave]);
  const flushDraftSave = useCallback(() => {
    clearTimeout(saveTimerRef.current);
    saveTimerRef.current = null;
    return enqueueDraftSave();
  }, [enqueueDraftSave]);
  useEffect(() => () => clearTimeout(saveTimerRef.current), []);
  const markDraftDirty = useCallback(() => {
    draftDirtyRef.current = true;
    scheduleDraftSave();
  }, [scheduleDraftSave]);
  const updateDraftField = useCallback((field, value) => {
    editedFieldsRef.current.add(field);
    draftVersionsRef.current[field] = (draftVersionsRef.current[field] || 0) + 1;
    draftRef.current = {
      ...(draftRef.current || {}),
      [field]: value,
    };
    draftFieldsRef.current.add(field);
    markDraftDirty();
  }, [markDraftDirty]);
  const handlePanelClose = useCallback(async () => {
    await flushDraftSave();
    if (!isSaveCurrent()) return;
    if (draftDirtyRef.current) {
      showToast('主体修改尚未保存，请稍后再次关闭重试', 'error');
      return;
    }
    onClose?.();
  }, [flushDraftSave, isSaveCurrent, onClose, showToast]);
  const getImageActionHandlers = useCallback(
    () => createSubjectImageActionHandlers({
      projectId,
      subjectId: char?.id,
      subjectType: tabLabel === '场景' ? 'scene' : tabLabel === '道具' ? 'prop' : 'character',
      generatedImages,
      uploadingAssetIdsRef,
      primaryOperationRef,
      beforeManualPrimary: () => beginManualPrimary(projectId, char?.id),
      isCurrent: isSaveCurrent,
      setGeneratedImages,
      onCoverChange,
      setPrimaryImageUrl,
      setPrimaryImageId,
      showToast,
      triggerBlobDownload: downloadImageBlob,
    }),
    [projectId, char?.id, tabLabel, generatedImages, onCoverChange, showToast, isSaveCurrent]
  );
  const handleImageUpload = useCallback(
    (fileOrAsset) => getImageActionHandlers().handleUpload(fileOrAsset),
    [getImageActionHandlers]
  );
  const handleImageDownload = useCallback(
    (imageId) => getImageActionHandlers().handleDownload(imageId),
    [getImageActionHandlers]
  );
  const handleSettledChange = useCallback(
    (image, index, newSettled) => getImageActionHandlers().handleSettledChange(image, index, newSettled),
    [getImageActionHandlers]
  );

  const candidateDeleteRef = useRef(false);
  const handleCandidateDelete = async (imageId) => {
    if (candidateDeleteRef.current || !isSaveCurrent()) return false;
    const image = generatedImages.find(item => String(item.id) === String(imageId));
    if (!image || image.uploading || image.pending) return false;
    candidateDeleteRef.current = true;
    try {
      const previousWrite = beginManualPrimary(projectId, char.id);
      if (previousWrite) await previousWrite;
      await apiDeleteSubjectImage(projectId, char.id, imageId);
      if (!isSaveCurrent()) return false;
      deletedAssetIdsRef.current.add(String(imageId));
      setGeneratedImages(previous => previous.filter(item => String(item.id) !== String(imageId)));
      if (image.settled) {
        setPrimaryImageUrl(null); setPrimaryImageId(null);
        onCoverChange?.(null, { persist: false });
      }
      setMediaDetailOpen(false);
      showToast('候选图片已删除', 'success');
      return true;
    } catch (error) {
      if (isSaveCurrent()) showToast(error.message || '删除候选图片失败，请刷新后重试', 'error');
      return false;
    } finally { candidateDeleteRef.current = false; }
  };

  if (!char) return null;

  return (
    <>
    {/* 点击遮罩层关闭弹窗 */}
    <div
      onClick={handlePanelClose}
      style={{
        position: 'fixed', inset: 0, zIndex: 49,
        background: 'transparent',
      }}
    />
    <div
      style={{
        position: 'fixed', top: '60px', right: '24px', bottom: '24px',
        width: '600px', zIndex: 50,
        display: 'flex', flexDirection: 'column',
        background: '#161616', border: '1px solid #FFFFFF14',
        borderRadius: '16px', boxShadow: '#00000099 0px 24px 64px',
        overflow: 'hidden',
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <SubjectPanelHeader tabLabel={tabLabel} onClose={handlePanelClose} />

      <ModelReadStatus loading={modelsLoading} error={modelsError} empty={!imageModels.length} onRetry={retryModels} />
      {/* two-column body */}
      <div style={{ flex: 1, display: 'flex', alignItems: 'flex-start', overflow: 'hidden' }}>
        <SubjectEditForm
          projectId={projectId}
          subjectId={char?.id}
          tabLabel={tabLabel}
          name={charName}
          description={charDesc}
          prompt={promptText}
          imageModels={imageModels}
          modelsLoading={modelsLoading}
          selectedModel={selectedModel}
          selectedRatio={selectedRatio}
          selectedResolution={selectedResolution}
          availableRatios={availableRatios}
          availableResolutions={availableResolutions}
          refImageIds={refImageIds}
          referencePersistenceRef={referencePersistenceRef}
          maxRefImages={maxRefImages}
          genMode={genMode}
          nameError={nameConflict?.name === charName ? `新建${tabLabel}名称不能与现存${tabLabel}名称重复` : null}
          onNameChange={(event) => { const value = event.target.value; setNameConflict(null); setCharName(value); updateDraftField('name', value); }}
          onDescriptionChange={(event) => { const value = event.target.value; setCharDesc(value); updateDraftField('description', value); }}
          onPromptChange={(event) => { const value = event.target.value; setPromptText(value); updateDraftField('prompt', value); }}
          onNameBlur={scheduleDraftSave}
          onDescriptionBlur={scheduleDraftSave}
          onPromptBlur={scheduleDraftSave}
          onModelChange={(value) => { setSelectedModel(value); updateDraftField('genConfig', { ...draftRef.current?.genConfig, model: value }); }}
          onRatioChange={(value) => { setSelectedRatio(value); updateDraftField('genConfig', { ...draftRef.current?.genConfig, ratio: value }); }}
          onResolutionChange={(value) => { setSelectedResolution(value); updateDraftField('genConfig', { ...draftRef.current?.genConfig, resolution: value }); }}
          onRefImagesChange={(value) => {
            setRefImageIds(value);
            setGeneratedImages((prev) => filterSubjectImagesByReferences(prev, value));
            markDraftDirty();
          }}
          onGenModeChange={(value) => { setGenMode(value); updateDraftField('genConfig', { ...draftRef.current?.genConfig, generation_mode: value }); }}
        />

        <SubjectImageList
          projectId={projectId}
          subject={char}
          generatedImages={generatedImages}
          candidateImagesLoading={!detailLoaded}
          mediaDetailOpen={mediaDetailOpen}
          mediaDetailActiveIdx={mediaDetailActiveIdx}
          onOpenDetail={(index) => { setMediaDetailActiveIdx(index); setMediaDetailOpen(true); }}
          onCloseDetail={() => setMediaDetailOpen(false)}
          onUpload={handleImageUpload}
          onDownload={handleImageDownload}
          onDeleteImage={handleCandidateDelete}
          onSettledChange={handleSettledChange}
        />
        </div>
      {/* footer: 生成图片动作区 — 由主体域组件负责布局，页面保留业务生成流程 */}
        <SubjectGenerationAction
          disabled={isBatchLoading || modelsLoading || !imageModels.some(item => item.value === selectedModel) || !promptText.trim()}
          disabledReason={!promptText.trim() ? '请输入提示词' : isBatchLoading ? '该主体已有生成任务进行中' : ''}
          onGenerate={() => startSingle(char.id, async (checkOverlap) => {
            if (modelsLoading || !imageModels.some(item => item.value === selectedModel)) {
              showToast('模型不可用，请重试读取或前往首页 API 配置启用模型', 'error');
              return;
            }
            if (!promptText.trim()) {
              showToast('请输入提示词', 'error');
              return;
            }

            // 参考图上传/绑定是覆盖式写入。必须等待服务端完成后再创建生成任务，
            // 否则临时上传 ID 或旧绑定可能被带入本次生成。
            let persistedReferenceImages = refImageIds;
            try {
              const persisted = await referencePersistenceRef.current?.();
              if (Array.isArray(persisted)) {
                persistedReferenceImages = persisted;
                const nextIds = persisted.map((image) => ({
                  id: image?.assetId || image?.asset_id || image?.id || null,
                  assetId: image?.assetId || image?.asset_id || image?.id || null,
                  url: image?.url || null,
                })).filter((image) => image.id || image.url);
                setRefImageIds(nextIds);
                latestRefImageIdsRef.current = nextIds;
              }
            } catch {
              showToast('参考图绑定未完成，请稍后重试', 'error');
              return;
            }

            await flushDraftSave();
            if (draftDirtyRef.current) {
              if (isSaveCurrent()) showToast('主体修改尚未保存，请先完成保存后生成', 'error');
              return;
            }
            checkOverlap();
            if (!isSaveCurrent()) return;
            if (!ownerId) { showToast('登录信息尚未就绪，请稍后重试', 'error'); return; }
            try {
              pendingGenerations.assertReadable();
            }
            catch (error) { showToast(error.message, 'error'); return; }
            const primaryVersion = getPrimaryVersion(projectId, char.id);
            const placeholder = `generated-${crypto.randomUUID()}`;
            const tab = tabLabel === '角色' ? 'char' : tabLabel === '场景' ? 'scene' : 'prop';
            const genParamsForCache = { model: selectedModel, ratio: selectedRatio, resolution: selectedResolution, prompt: promptText };
            try { pendingGenerations.set(char.id, {
              placeholderId: placeholder,
              primaryVersion,
              projectId,
              status: 'pending',
              genParams: genParamsForCache,
              createdAt: Date.now(),
              tab,
              refImages: mapReferenceImageIdsForModal(persistedReferenceImages),
            }); } catch (error) { showToast(error.message, 'error'); return; }

            const genParams = buildSubjectGenerationParams({
              model: selectedModel,
              ratio: selectedRatio,
              resolution: selectedResolution,
              prompt: promptText,
              generationMode: genMode,
              refImageIds: persistedReferenceImages,
            });

            return { input: genParams, recovery: { subjectId: char.id, tab, placeholderId: placeholder, primaryVersion } };
          })}
        />
    </div>
    </>
  );
}

// ── Main export ────────────────────────────────────────────────────────────

export default function SubjectPage({ projectId, ownerId, projectName = '', onBack, onUnlockStep, onStartStoryboard, onRegenerateStoryboard, onExtractSubjects, onRetryExtractSubjects, extractError = null, isExtractingSubjects = false, subjectExtractionStatusMessage = '', isStoryboardGenerated = false, initialTab = 'char', chars: externalChars, onCharsChange, scenes: externalScenes, onScenesChange, props: externalProps, onPropsChange, charTotal = null, sceneTotal = null, propTotal = null, subjectsLoading = false, onLoadMoreChars, onLoadMoreScenes, onLoadMoreProps, hasMoreChars = false, hasMoreScenes = false, hasMoreProps = false, charsLoadError = false, scenesLoadError = false, propsLoadError = false, onRetryChars, onRetryScenes, onRetryProps, onRefreshSubjects, onGoToSeedanceLiveMaterials }) {
  const pendingGenerations = useMemo(() => getSubjectGenerationScope(projectId, ownerId, error => showGlobalToast(error.message, 'error')), [projectId, ownerId]);
  const [activeTab, setActiveTab] = useState(initialTab);
  const [isSeedanceCertificationMode, setIsSeedanceCertificationMode] = useState(false);
  const [showCertificationBanner, setShowCertificationBanner] = useState(() => {
    try {
      return localStorage.getItem('miioo:subject:seedance-certification-banner-dismissed') !== 'true';
    } catch {
      return true;
    }
  });
  const [certificationBySubject, setCertificationBySubject] = useState({});
  const [certificationGroups, setCertificationGroups] = useState([]);
  const certificationRefreshRef = useRef(null);
  const certificationCharactersRef = useRef([]);
  const [batchGenOpen, setBatchGenOpen] = useState(false);
  const [isRetryingExtraction, setIsRetryingExtraction] = useState(false);
  const isExtracting = isExtractingSubjects || isRetryingExtraction;
  const extractingRef = useRef(false);
  const subjectListRef = useRef(null);
  const subjectSentinelRef = useRef(null);

  // 仅从剧本页「开始提取主体」触发（Home.jsx 传入 onExtractSubjects 回调），
  // 浏览器刷新 / tab 切换等场景不触发提取
  useEffect(() => {
    if (!onExtractSubjects) return;
    if (extractingRef.current) return;
    extractingRef.current = true;
    setIsRetryingExtraction(true);
    onExtractSubjects().finally(() => {
      setIsRetryingExtraction(false);
      extractingRef.current = false;
    });
  }, [onExtractSubjects]);

  // 循环 loading 文案
  const [loadingTextIndex, setLoadingTextIndex] = useState(0);

  useEffect(() => {
    if (!isExtracting) return;
    const timer = setInterval(() => {
      setLoadingTextIndex(prev => (prev + 1) % SUBJECT_LOADING_TEXTS.length);
    }, 2500);
    return () => clearInterval(timer);
  }, [isExtracting]);

  // 批量生成加载状态：{ [subjectId]: true }
  const [batchLoadingSubjects, setBatchLoadingSubjects] = useState({});
  const batchScopeRef = useRef(null);
  useEffect(() => {
    const scope = { session: getAuthSessionGeneration(), active: new Set(), polling: new Set(), tracking: new Map(),
      uncleared: new Map(), controller: new AbortController() };
    batchScopeRef.current = scope;
    // 切换项目或账号时，不沿用上一归属的加载标记。
    setBatchLoadingSubjects({});
    return () => {
      batchScopeRef.current = null;
      scope.controller.abort();
    };
  }, [projectId, ownerId]);

  const refreshCertificationBindings = useCallback(async (refreshPending = false) => {
    if (!projectId) return { available: false, hasPending: false };
    const session = getAuthSessionGeneration();
    const scope = batchScopeRef.current;
    const current = () => scope === batchScopeRef.current && session === getAuthSessionGeneration();
    try {
      let payload = await apiListLiveMaterialSubjectBindings(projectId);
      let certificationMap = buildSubjectCertificationMap(payload);
      let pendingCertifications = certificationCharactersRef.current
        .map((subject) => getCurrentSubjectCertification(subject, certificationMap[subject.id]))
        .filter((certification) => certification?.status === 'pending');
      if (refreshPending) {
        const pendingGroupIds = [...new Set(pendingCertifications
          .map((item) => item.binding?.group_id ?? item.binding?.groupId ?? item.binding?.group?.id)
          .filter(Boolean))];
        if (pendingGroupIds.length > 0) {
          await Promise.all(pendingGroupIds.map((groupId) => apiListLiveMaterialAssets(groupId, { refresh: true }).catch(() => null)));
          payload = await apiListLiveMaterialSubjectBindings(projectId);
          certificationMap = buildSubjectCertificationMap(payload);
          pendingCertifications = certificationCharactersRef.current
            .map((subject) => getCurrentSubjectCertification(subject, certificationMap[subject.id]))
            .filter((certification) => certification?.status === 'pending');
        }
      }
      if (!current()) return { available: false, hasPending: false };
      setCertificationBySubject(certificationMap);
      return { available: true, hasPending: pendingCertifications.length > 0 };
    } catch (error) {
      console.warn('[SubjectPage] 获取真人认证状态失败', error);
      return { available: false, hasPending: false };
    }
  }, [projectId]);

  const startCertificationPolling = useCallback(() => {
    if (certificationRefreshRef.current) return;
    certificationRefreshRef.current = setInterval(async () => {
      const { available, hasPending } = await refreshCertificationBindings(true);
      if (!available || !hasPending) {
        clearInterval(certificationRefreshRef.current);
        certificationRefreshRef.current = null;
      }
    }, 5000);
  }, [refreshCertificationBindings]);

  const loadCertificationGroups = useCallback(async () => {
    try {
      const session = getAuthSessionGeneration();
      const scope = batchScopeRef.current;
      const payload = await apiListLiveMaterialGroups();
      if (scope !== batchScopeRef.current || session !== getAuthSessionGeneration()) return;
      const groups = Array.isArray(payload) ? payload : (payload?.list ?? payload?.items ?? payload?.data ?? []);
      setCertificationGroups(groups.filter((group) => String(group?.group_type ?? group?.groupType ?? '').toUpperCase() !== 'AIGC'));
    } catch (error) {
      console.warn('[SubjectPage] 获取真人素材组失败', error);
      setCertificationGroups([]);
    }
  }, []);

  useEffect(() => {
    if (!isSeedanceCertificationMode) {
      clearInterval(certificationRefreshRef.current);
      certificationRefreshRef.current = null;
      return undefined;
    }
    let cancelled = false;
    const initialTimer = setTimeout(async () => {
      loadCertificationGroups();
      const { available, hasPending } = await refreshCertificationBindings();
      if (!cancelled && available && hasPending) {
        startCertificationPolling();
      }
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(initialTimer);
      clearInterval(certificationRefreshRef.current);
      certificationRefreshRef.current = null;
    };
  }, [isSeedanceCertificationMode, loadCertificationGroups, refreshCertificationBindings, startCertificationPolling]);

  const handleCertificationGroupSelect = useCallback(async (subject, group) => {
    if (!projectId || !subject?.id || !group?.id) return;
    const session = getAuthSessionGeneration();
    const scope = batchScopeRef.current;
    const current = () => scope === batchScopeRef.current && session === getAuthSessionGeneration();
    const primaryAssetId = subject.primary_asset_id ?? subject.primaryAssetId;
    const pendingCertification = {
      status: 'pending',
      binding: {
        subject_id: subject.id,
        primary_asset_id: primaryAssetId,
        group_id: group.id,
      },
      };
      setCertificationBySubject((previous) => ({
      ...previous,
      [subject.id]: {
        ...pendingCertification,
        records: [pendingCertification, ...(previous[subject.id]?.records ?? [])],
      },
      }));
    try {
      await apiBindSubjectFinalAsset(group.id, { project_id: projectId, subject_id: subject.id });
      if (!current()) return;
      const { hasPending } = await refreshCertificationBindings();
      if (hasPending) startCertificationPolling();
    } catch (error) {
      if (!current()) return;
      setCertificationBySubject((previous) => ({
        ...previous,
        [subject.id]: {
          ...pendingCertification,
          status: error.certificationPending ? 'pending' : 'failed',
          records: [{ ...pendingCertification, status: error.certificationPending ? 'pending' : 'failed' }, ...(previous[subject.id]?.records ?? []).slice(1)],
        },
      }));
      if (error.certificationPending) startCertificationPolling();
      else showGlobalToast(error?.message || '真人认证提交失败，请重试', 'error');
    }
  }, [projectId, refreshCertificationBindings, startCertificationPolling]);

  // 同一页的单次与批量共用主体集合。占位动画本身不能证明有任务。
  const [confirmation, setConfirmation] = useState(null);

  function readGenerationRecords() {
    const scope = batchScopeRef.current;
    const tasks = new Map(scope.tracking);
    const unknown = [];
    try {
      for (const task of getPendingTasks(projectId, '')) {
        if (['batch-subject', 'subject-single'].includes(task.type)
          && belongsToSubjectOwner(task, projectId, ownerId) && !isSubjectTaskTerminal(task)) {
          tasks.set(task.taskId, task);
        }
      }
    } catch (error) {
      if (error.code !== 'TASK_STORAGE') throw error;
      showGlobalToast(error.message, 'error');
    }
    try { pendingGenerations.assertReadable(); }
    catch (error) { showGlobalToast(error.message, 'error'); }
    for (const [subjectId, entry] of pendingGenerations) {
      if (entry.status === 'pending' && typeof entry.taskId === 'string' && entry.taskId.trim()
        && !tasks.has(entry.taskId)) {
        tasks.set(entry.taskId, { ...entry, type: 'subject-single', subjectId });
      }
    }
    // 历史日志可能没有项目和冻结请求。只暂停对应操作，其他编号照常查询。
    const invalid = [];
    for (const subjectId of [null, ...subjectWriteIds()]) {
      let saved;
      try {
        saved = subjectId === null ? recoverSubjectBatchSubmission(projectId) : recoverSubjectSubmission(projectId, subjectId);
      } catch (cause) {
        invalid.push({ subjectId, subjectIds: cause.subjectIds, error: new Error('无法核验原生成请求，请先核对原任务', { cause }) });
        continue;
      }
      if (!saved) continue;
      if (saved.taskId) tasks.set(saved.taskId, { ...tasks.get(saved.taskId), ...saved });
      else unknown.push(saved);
    }
    for (const taskId of scope.uncleared.keys()) tasks.delete(taskId);
    return { tasks, unknown, invalid };
  }

  function checkSubjects(ids, own, confirmedRequestId) {
    const scope = batchScopeRef.current;
    if (!scope || ownerId !== getAuthSessionUserId() || scope.session !== getAuthSessionGeneration()) {
      throw new Error('登录或项目信息已变化，请重新进入主体页');
    }
    const selected = new Set(ids);
    const overlaps = record => (record.subjectIds || [record.subjectId]).some(id => selected.has(id));
    if ([...scope.active].some(record => record !== own && overlaps(record))) {
      throw Object.assign(new Error('所选主体已有生成任务进行中'), { busy: true });
    }
    const { tasks, unknown, invalid } = readGenerationRecords();
    if (!own) {
      for (const task of scope.uncleared.values()) {
        if (overlaps(task)) finishTask(task);
      }
    }
    const accepted = [...tasks.values()].find(overlaps);
    if (accepted) {
      throw Object.assign(new Error('所选主体已有生成任务，请先查询原任务'), { accepted });
    }
    const failed = invalid.find(item => (item.subjectId === null && !item.subjectIds) || overlaps(item));
    if (failed) throw failed.error;
    const waiting = unknown.find(record => record.requestId !== confirmedRequestId && overlaps(record));
    if (waiting) throw Object.assign(new Error('请先核对原生成请求'), { waiting });
  }

  function generationError(error) {
    if (error.waiting) setConfirmation(error.waiting);
    else if (error.accepted) {
      showGlobalToast(error.message.includes('查询原任务') ? error.message : '查询原任务 · ' + error.message, 'warning', {
        action: { label: '查询原任务', inline: true, onClick: () => restoreGeneration(error.accepted) },
      });
    } else showGlobalToast(error.message, 'error');
  }

  function markBusy(record, busy) {
    const scope = batchScopeRef.current;
    if (busy) scope.active.add(record);
    else scope.active.delete(record);
    const loading = {};
    for (const item of scope.active) {
      for (const id of item.subjectIds || [item.subjectId]) loading[id] = true;
    }
    setBatchLoadingSubjects(loading);
  }

  function saveTask(record, scope) {
    // 先留当前页引用，交接失败时原日志仍持有 taskId。
    scope.tracking.set(record.taskId, record);
    const { taskId, type, subjectId, tab, placeholderId, primaryVersion, subjectIds,
      expectedSubjectIds, onlyUndrafted, primaryVersions, progress } = record;
    try {
      addPendingTask(projectId, { ownerId, episodeId: '', shotId: '', type, tab, taskId,
        ...(type === 'subject-single' ? { subjectId, placeholderId, primaryVersion }
          : { subjectIds, expectedSubjectIds, onlyUndrafted, primaryVersions, progress }) });
      return true;
    } catch (error) {
      if (error.code !== 'TASK_STORAGE') throw error;
      if (scope === batchScopeRef.current) showGlobalToast(error.message, 'error');
      return false;
    }
  }

  function finishTask(task) {
    const scope = batchScopeRef.current;
    scope.tracking.delete(task.taskId);
    let cleared = true;
    if (task.type === 'subject-single') {
      const pending = pendingGenerations.get(task.subjectId);
      if (pending?.taskId === task.taskId || (pending?.placeholderId && pending.placeholderId === task.placeholderId)) {
        cleared = pendingGenerations.delete(task.subjectId);
      }
    }
    finishSubjectWrite(task);
    try { removePendingTask(projectId, task.taskId, ownerId); }
    catch (error) {
      if (error.code !== 'TASK_STORAGE') throw error;
      cleared = false;
      showGlobalToast(error.message, 'error');
    }
    if (cleared) scope.uncleared.delete(task.taskId);
    else scope.uncleared.set(task.taskId, task);
  }

  async function applyCandidate(tab, id, item, version, isCurrent, single = false) {
    const fullUrl = normalizeImageUrl(item.image_url);
    let primary;
    let primaryError;
    if (Number.isSafeInteger(version) && canApplyAutomaticPrimary(projectId, id, version)) {
      try {
        const hasCover = single && (await apiGetSubjectDetail(projectId, id)).primary_image;
        if (!isCurrent()) return;
        if (!hasCover) {
          primary = await saveAutomaticPrimary(projectId, id, version, () => isCurrent()
            && apiUpdateSubject(projectId, id, { image_url: item.image_url, candidate_id: item.id }));
          if (primary && primary.primaryCandidateId !== item.id) primaryError = '定稿回执不匹配';
        }
      } catch (error) {
        primaryError = error.message || '保存定稿失败';
      }
    }
    if (!isCurrent()) return;
    appendBatchGeneratedImage(id, fullUrl, item, primary, version);
    if (primary?.primaryCandidateId === item.id) {
      const update = getPendingGenTabSetter(tab, { setChars, setScenes, setProps });
      update(prev => !isCurrent() || !canApplyAutomaticPrimary(projectId, id, version) ? prev
        : prev.map(s => s.id === id ? { ...s, imageUrl: fullUrl, primaryCandidateId: item.id } : s));
    }
    return primaryError;
  }

  async function watchSingle(task, isCurrent) {
    const started = Date.now();
    let failures = 0;
    while (isCurrent()) {
      let result;
      try {
        result = await readSubjectGenerationTask(projectId, task.taskId);
        if (!isCurrent()) return;
        const candidate = getSubjectTaskResult(result, task.subjectId);
        if (isSubjectTaskTerminal(result)) {
          if (!candidate?.image_url) throw new Error('原任务候选尚未同步');
          const reason = await applyCandidate(task.tab, task.subjectId, candidate, task.primaryVersion, isCurrent, true);
          if (!isCurrent()) return;
          finishTask(task);
          showGlobalToast(reason ? '图片生成成功，自动定稿失败：' + reason : '图片生成成功', reason ? 'warning' : 'success');
          return;
        }
        failures = 0;
      } catch (error) {
        if (!isCurrent()) return;
        if (error.taskTerminal) {
          finishTask(task);
          showGlobalToast(error.message, 'error');
          return;
        }
        if (error.code === 'TASK_UNKNOWN' || ++failures >= 3) throw error;
      }
      if (Date.now() - started >= PENDING_GEN_STALE_MS) throw new Error('等待生成结果超时');
      await sleep(PENDING_GEN_POLL_MS);
    }
  }

  async function startSingle(subjectId, prepare, saved) {
    const scope = batchScopeRef.current;
    const isCurrent = () => scope && scope === batchScopeRef.current && scope.session === getAuthSessionGeneration();
    const claim = { subjectId };
    let task;
    try {
      checkSubjects([subjectId], null, saved?.requestId);
      markBusy(claim, true);
      const prepared = saved || await prepare(() => checkSubjects([subjectId], claim));
      if (!prepared || !isCurrent()) return;
      const { input, recovery } = prepared;
      task = { ...recovery, projectId, ownerId, type: 'subject-single' };
      await apiGenerateSubjectImage(projectId, subjectId, {
        ...input, recovery, confirmedRequestId: saved?.requestId,
        beforePost() {
          if (!isCurrent()) throw new DOMException('已离开主体页', 'AbortError');
          checkSubjects([subjectId], claim, saved?.requestId);
        },
        onAccepted(taskId, requestId) {
          Object.assign(task, { taskId, requestId, scope: 'subject-generation:' + subjectId });
          const transferred = saveTask(task, scope);
          if (isCurrent()) {
            const pending = pendingGenerations.get(subjectId);
            if (pending?.placeholderId === task.placeholderId) {
              try { pendingGenerations.set(subjectId, { ...pending, taskId }); }
              catch (error) { showGlobalToast(error.message, 'error'); }
            }
          }
          return transferred;
        },
      });
      if (isCurrent()) await watchSingle(task, isCurrent);
    } catch (error) {
      if (!isCurrent()) return;
      if (task && !task.taskId) {
        if (pendingGenerations.get(subjectId)?.placeholderId === task.placeholderId) pendingGenerations.delete(subjectId);
        if (error.submissionUnknown) {
          setConfirmation(recoverSubjectSubmission(projectId, subjectId));
          return;
        }
      }
      if (task?.taskId) generationError(Object.assign(error, { accepted: task }));
      else generationError(error);
    } finally {
      if (isCurrent() && scope.active.has(claim)) markBusy(claim, false);
    }
  }

  async function watchBatch(task, isCurrent) {
    const processedIds = new Set();
    const failureMessages = [];
    const allowedIds = new Set(task.subjectIds || []);
    const progress = task.progress;
    let successes = 0;
    const summary = () => {
      if (!progress) return '';
      const remaining = progress.total - progress.offset - allowedIds.size;
      return `成功 ${progress.successCount + successes}，失败 ${progress.failCount + failureMessages.length}，后续未提交 ${remaining}`;
    };
    const expectedIds = task.expectedSubjectIds || task.subjectIds || [];
    const startedAt = Date.now();
    let failures = 0;
    let incompleteReads = 0;
    const primaryFailures = [];
    try {
      while (isCurrent()) {
        if (Date.now() - startedAt >= PENDING_GEN_STALE_MS) throw new Error('等待生成结果超时');
        let t;
        try {
          t = await readSubjectGenerationTask(projectId, task.taskId, { batch: true });
          failures = 0;
        } catch (error) {
          if (!isCurrent()) return;
          if (error.code === 'TASK_UNKNOWN' || ++failures >= 3) throw error;
          await sleep(3000);
          continue;
        }
        if (!isCurrent()) return;
        const results = getSubjectTaskResults(t);
        if (Array.isArray(results)) {
          for (const item of results) {
            const sid = item.subject_id;
            if (!sid || !allowedIds.has(sid) || processedIds.has(sid)) continue;
            const { rawUrl: imgUrl } = extractSubjectImageResult(item);
            const errMsg = getSubjectGenerationErrorMessage(item, '');
            if (imgUrl) {
              const reason = await applyCandidate(task.tab, sid, item, task.primaryVersions?.[sid], isCurrent);
              if (!isCurrent()) return;
              if (reason) primaryFailures.push('自动定稿失败：' + reason);
              processedIds.add(sid);
              successes++;
            } else if (errMsg) {
              processedIds.add(sid);
              failureMessages.push(`主体 ${(progress?.offset || 0) + task.subjectIds.indexOf(sid) + 1}：${errMsg}`);
            }
          }
        }
        if (t.state === 'unknown') {
          const message = ['查询原任务 · 批量生成结果尚未确认，已保留原任务', summary(), ...failureMessages, ...primaryFailures].filter(Boolean).join('；');
          showGlobalToast(message, 'warning', { compact: true, action: { label: '查询原任务', inline: true, onClick: () => restoreGeneration(task) } });
          break;
        }
        if (isSubjectTaskTerminal(t)) {
          if (task.onlyUndrafted && ['succeeded', 'failed'].includes(t.state)) {
            const skipped = await readSkippedBatchSubjects(projectId, expectedIds, processedIds, t);
            if (!isCurrent()) return;
            skipped.forEach(id => processedIds.add(id));
          }
          if (expectedIds.every(id => processedIds.has(id))) {
            const reason = failureMessages.join('；') || t.error;
            const message = [summary(), reason, ...primaryFailures].filter(Boolean).join('；');
            if (message) showGlobalToast(message, reason || primaryFailures.length || progress?.failCount ? 'error' : 'info', { compact: true });
            finishTask(task);
            break;
          }
          if (++incompleteReads >= 5) {
            throw new Error(t.error || '批量任务逐项结果仍不完整，已保留原任务供后续核对');
          }
        }
        await sleep(3000);
      }
    } catch (err) {
      if (!isCurrent()) return;
      console.error('[SubjectPage] 恢复批量任务失败:', task.taskId, err);
      const detail = err.message || '批量生成任务状态暂时无法查询，请稍后刷新主体页查看';
      throw new Error([summary(), detail, ...failureMessages].filter(Boolean).join('；'), { cause: err });
    }
  }

  async function restoreGeneration(task) {
    const scope = batchScopeRef.current;
    const isCurrent = () => scope && scope === batchScopeRef.current && scope.session === getAuthSessionGeneration();
    if (!isCurrent() || scope.polling.has(task.taskId) || !belongsToSubjectOwner(task, projectId, ownerId)) return;
    scope.polling.add(task.taskId);
    markBusy(task, true);
    try {
      if (task.scope && saveTask(task, scope)) finishSubjectWrite(task);
      if (task.type === 'batch-subject') await watchBatch(task, isCurrent);
      else await watchSingle(task, isCurrent);
    } catch (error) {
      if (isCurrent()) generationError(Object.assign(error, { accepted: task }));
    } finally {
      scope.polling.delete(task.taskId);
      if (isCurrent()) markBusy(task, false);
    }
  }

  // 日志、待办和旧占位按账号、项目、任务编号合并，挂载不执行生成 POST。
  useEffect(() => {
    if (!projectId || !ownerId || getAuthSessionUserId() !== ownerId) return;
    const scope = batchScopeRef.current;
    queueMicrotask(() => {
      if (scope !== batchScopeRef.current || scope.session !== getAuthSessionGeneration()) return;
      try {
        const { tasks, unknown, invalid } = readGenerationRecords();
        if (invalid.length) showGlobalToast(invalid[0].error.message, 'error');
        for (const task of tasks.values()) void restoreGeneration(task);
        setConfirmation(unknown[0] || null);
      } catch (error) { showGlobalToast(error.message, 'error'); }
    });
    // 仅切换归属时启动，受控列表写回不重复发起轮询。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, ownerId]);

  function showBatchToast(msg, type = 'success', options) {
    showGlobalToast(msg, type, options);
  }

  const handleBatchGenerate = async (params, saved) => {
    if (!projectId || !ownerId || !getToken()) {
      showBatchToast('登录信息尚未就绪，请稍后重试', 'error');
      return;
    }

    const currentSubjects = activeTab === 'char' ? chars : activeTab === 'scene' ? scenes : props;
    const batches = saved ? [saved.subjectIds] : planSubjectBatches(currentSubjects || [], params.only_undrafted);
    const subjectIds = batches.flat();
    if (!subjectIds.length) {
      if (!currentSubjects?.length) showBatchToast('当前没有可生成的主体', 'error');
      else {
        setBatchGenOpen(false);
        showBatchToast('本批次无需生成，已跳过已有定稿图的主体', 'success');
      }
      return;
    }

    try { checkSubjects(subjectIds, null, saved?.requestId); }
    catch (error) { if (!error.busy) generationError(error); return; }
    setBatchGenOpen(false);
    const captureTab = saved?.tab ?? activeTab;
    const primaryVersions = saved ? saved.primaryVersions : Object.fromEntries(subjectIds.map(id => [id, getPrimaryVersion(projectId, id)]));
    const claim = { subjectIds };
    markBusy(claim, true);
    const targetCount = saved?.progress?.total ?? subjectIds.length;

    const batchSession = getAuthSessionGeneration();
    const batchScope = batchScopeRef.current;
    const { controller } = batchScope;
    const isCurrent = () => !!batchScope && batchScopeRef.current === batchScope
      && !controller.signal.aborted
      && !!getToken() && batchSession === getAuthSessionGeneration();
    let offset = saved?.progress?.offset ?? 0;
    let remaining = targetCount - offset;
    let successCount = saved?.progress?.successCount ?? 0;
    let failCount = saved?.progress?.failCount ?? 0;
    const failureMessages = [];
    const primaryFailures = [];
    let accepted;

    const observeBatch = async ids => {
      const processedIds = new Set();
      const allowedIds = new Set(ids);
      const hasAllResults = () => processedIds.size === allowedIds.size;
      let batchTaskId;
      let completed = false;
      const progress = { offset, total: targetCount, successCount, failCount };
      const recovery = { tab: captureTab, subjectIds: ids, expectedSubjectIds: ids, progress,
        onlyUndrafted: Boolean(params.only_undrafted),
        primaryVersions: primaryVersions && Object.fromEntries(ids.map(id => [id, primaryVersions[id]])) };
      const callbacks = {
        signal: controller.signal, recovery, confirmedRequestId: saved?.requestId,
        beforePost() {
          if (!isCurrent()) throw new DOMException('已离开主体页', 'AbortError');
          checkSubjects(ids, claim, saved?.requestId);
        },
        onTaskCreated: (taskId, requestId) => {
          if (typeof taskId !== 'string' || !taskId.trim() || batchTaskId) return;
          batchTaskId = taskId;
          remaining -= ids.length;
          accepted = { ...recovery, taskId, projectId, ownerId, type: 'batch-subject',
            scope: 'subject-batch:' + projectId, requestId };
          return saveTask(accepted, batchScope);
        },
        onSubjectImage: async (subjectId, imageUrl, result) => {
          if (!isCurrent() || !allowedIds.has(subjectId) || processedIds.has(subjectId)) return;
          const reason = await applyCandidate(captureTab, subjectId, result, primaryVersions?.[subjectId], isCurrent);
          if (!isCurrent()) return;
          if (reason) primaryFailures.push('自动定稿失败：' + reason);
          processedIds.add(subjectId);
          successCount++;
        },
        onSubjectError: (subjectId, errorMsg) => {
          if (!isCurrent() || !allowedIds.has(subjectId) || processedIds.has(subjectId)) return;
          processedIds.add(subjectId);
          if (errorMsg === '已有主图，跳过生成') return;
          failCount++;
          console.error(`[SubjectPage] 主体 ${subjectId} 批量生成失败:`, errorMsg);
          // Toast 提示单个失败
          const sub = (currentSubjects || []).find(s => s.id === subjectId);
          const label = sub?.name || `主体 ${subjectIds.indexOf(subjectId) + 1}`;
          const message = `「${label}」生成失败：${errorMsg || '请检查输入或更换模型'}`;
          failureMessages.push(message);
          showBatchToast(message, 'error', { compact: true });
        },
        onComplete: () => {
          if (isCurrent()) completed = true;
        },
      };
      try {
        checkSubjects(ids, claim, saved?.requestId);
        await apiBatchGenerateStream(projectId, saved ? saved.input : {
          model: params.model, ratio: params.ratio, resolution: params.resolution, generation_mode: params.mode,
          only_undrafted: params.only_undrafted, subject_ids: ids,
        }, callbacks);
      } catch (error) {
        // 已逐项结算的失败可继续下一批。未知、缺项或请求失败均暂停，避免重复付费。
        if (error.code !== 'BATCH_FAILED' || error.state === 'conflicted' || !hasAllResults()
          || failCount === (progress?.failCount ?? 0)) throw error;
        completed = true;
      }
      if (!isCurrent()) return;
      // 完成通知不等于逐项结果完整；只按原任务补读，不重新提交生成。
      for (let attempt = 0; completed && !hasAllResults() && batchTaskId && attempt < 5; attempt++) {
        if (attempt > 0) await sleep(3000);
        if (!isCurrent()) return;
        const task = await readSubjectGenerationTask(projectId, batchTaskId, { batch: true });
        if (!isCurrent()) return;
        for (const item of getSubjectTaskResults(task)) {
          const sid = item.subject_id;
          const { rawUrl } = extractSubjectImageResult(item);
          const error = getSubjectGenerationErrorMessage(item, '');
          if (rawUrl) await callbacks.onSubjectImage(sid, rawUrl, item);
          else if (error) callbacks.onSubjectError(sid, error);
        }
      }
      if (!completed || !hasAllResults()) {
        throw new Error(batchTaskId ? '部分生成结果仍在同步，可稍后刷新主体页查看' : '部分生成结果暂未返回，请稍后刷新主体页查看');
      }
      if (batchTaskId) {
        finishTask(accepted);
        accepted = null;
      } else remaining -= ids.length;
    };

    try {
      for (const ids of batches) {
        if (!isCurrent()) return;
        await observeBatch(ids);
        if (!isCurrent()) return;
        offset += ids.length;
        claim.subjectIds = subjectIds.slice(offset);
        markBusy(claim, true);
        if (remaining) showBatchToast(`批量生成进度 ${offset}/${targetCount}，成功 ${successCount}，失败 ${failCount}`, 'info');
      }
      if (remaining || primaryFailures.length) {
        showBatchToast([`成功 ${successCount}，失败 ${failCount}，后续未提交 ${remaining}`, ...failureMessages, ...primaryFailures].join('；'),
          primaryFailures.length ? 'warning' : 'info', { compact: true });
      } else if (failCount > 0) {
        showBatchToast(`批量生成完成（成功 ${successCount}，失败 ${failCount}）。${failureMessages.join('；')}`, 'error', { compact: true });
      } else if (successCount > 0) {
        showBatchToast(successCount === targetCount && batches.length === 1
          ? '批量生成全部完成'
          : `批量生成完成（成功 ${successCount}，失败 ${failCount}）`, 'success');
      } else {
        showBatchToast('本批次无需生成，已跳过已有定稿图的主体', 'success');
      }
    } catch (err) {
      // 忽略用户主动取消的错误
      if (err?.name === 'AbortError' || !isCurrent()) return;

      console.error('[SubjectPage] 批量生成流失败:', err);
      // 网络断开或整体请求失败 — toast 后统一恢复
      const summary = err?.isNetworkError && !err.status
        ? '网络连接失败，请检查网络后重试'
        : (err?.message || '批量生成失败，请重试');
      const messages = failureMessages.some(message => message.includes(summary)) ? [...failureMessages] : [summary, ...failureMessages];
      if (batches.length > 1 || saved) messages.unshift(`成功 ${successCount}，失败 ${failCount}，后续未提交 ${remaining}`);
      const unknown = err.code === 'TASK_UNKNOWN';
      if (err.submissionUnknown) setConfirmation(recoverSubjectBatchSubmission(projectId));
      if (err.waiting) setConfirmation(err.waiting);
      const original = accepted || err.accepted;
      const message = [...messages, ...primaryFailures].join('；');
      showBatchToast(original && !message.includes('查询原任务') ? '查询原任务 · ' + message : message, unknown ? 'warning' : 'error', { compact: true,
        ...(original && { action: { label: '查询原任务', inline: true, onClick: () => restoreGeneration(original) } }) });
      // 待确认仍保留原任务和已回填候选，避免按失败路径重载列表覆盖有效结果。
      if (original || err.submissionUnknown || err.waiting || unknown) return;

      // 受控列表必须由父页面同时刷新列表与分页，不能用独立批次覆盖共享列表。
      try {
        if (hasExternalChars && hasExternalScenes && hasExternalProps) {
          await onRefreshSubjects?.(projectId, batchSession);
        } else {
        const _spAvailW = window.innerWidth - 48;
        const _spAvailH = window.innerHeight - 60 - 48;
        const _spCols = Math.max(1, Math.floor((_spAvailW + 16) / (200 + 16)));
        const _spRows = Math.max(1, Math.ceil(_spAvailH / (246 + 16))) + 1;
        const _spLimit = _spCols * _spRows;
        const [newChars, newScenes, newProps] = await Promise.all([
          apiGetSubjects(projectId, { type: 'character', limit: _spLimit }),
          apiGetSubjects(projectId, { type: 'scene', limit: _spLimit }),
          apiGetSubjects(projectId, { type: 'prop', limit: _spLimit }),
        ]);
        if (!isCurrent()) return;
        if (!hasExternalChars) setChars(normalizeSubjectList(newChars));
        if (!hasExternalScenes) setScenes(normalizeSubjectList(newScenes));
        if (!hasExternalProps) setProps(normalizeSubjectList(newProps));
        }
      } catch (refetchErr) {
        console.error('[SubjectPage] 失败后刷新主体数据也失败:', refetchErr);
      }

    } finally {
      if (isCurrent()) {
        markBusy(claim, false);
      }
    }
  };

  const [confirmStoryboardOpen, setConfirmStoryboardOpen] = useState(false);
  const [selectedChar, setSelectedChar] = useState(null);
  const [selectedScene, setSelectedScene] = useState(null);
  const [selectedProp, setSelectedProp] = useState(null);
  const [subjectDetailRefreshToken, setSubjectDetailRefreshToken] = useState(0);
  const [voiceModalChar, setVoiceModalChar] = useState(null);
  const [voiceList, setVoiceList] = useState(null);
  const [voiceListError, setVoiceListError] = useState(false);

  const [internalChars, setInternalChars] = useState(INITIAL_CHARS);
  const chars = (externalChars !== undefined && externalChars !== null) ? externalChars : internalChars;
  certificationCharactersRef.current = chars;
  const hasExternalChars = externalChars !== undefined && externalChars !== null;
  function setChars(updater) {
    if (typeof updater === 'function') {
      if (hasExternalChars) {
        onCharsChange?.(updater);
      } else {
        setInternalChars(prev => {
          const next = updater(prev);
          onCharsChange?.(next);
          return next;
        });
      }
    } else {
      if (hasExternalChars) {
        onCharsChange?.(updater);
      } else {
        setInternalChars(updater);
        onCharsChange?.(updater);
      }
    }
  }
  const [internalScenes, setInternalScenes] = useState([]);
  const scenes = (externalScenes !== undefined && externalScenes !== null) ? externalScenes : internalScenes;
  const hasExternalScenes = externalScenes !== undefined && externalScenes !== null;
  function setScenes(updater) {
    if (typeof updater === 'function') {
      if (hasExternalScenes) {
        onScenesChange?.(updater);
      } else {
        setInternalScenes(prev => {
          const next = updater(prev);
          onScenesChange?.(next);
          return next;
        });
      }
    } else {
      if (hasExternalScenes) {
        onScenesChange?.(updater);
      } else {
        setInternalScenes(updater);
        onScenesChange?.(updater);
      }
    }
  }
  const [internalProps, setInternalProps] = useState([]);
  const props = (externalProps !== undefined && externalProps !== null) ? externalProps : internalProps;
  const hasExternalProps = externalProps !== undefined && externalProps !== null;
  function setProps(updater) {
    if (typeof updater === 'function') {
      if (hasExternalProps) {
        onPropsChange?.(updater);
      } else {
        setInternalProps(prev => {
          const next = updater(prev);
          onPropsChange?.(next);
          return next;
        });
      }
    } else {
      if (hasExternalProps) {
        onPropsChange?.(updater);
      } else {
        setInternalProps(updater);
        onPropsChange?.(updater);
      }
    }
  }
  const [charVoices, setCharVoices] = useState(() =>
    Object.fromEntries(INITIAL_CHARS.map((c) => [c.id, c.voice]))
  );
  const [charVoiceNames, setCharVoiceNames] = useState({});
  const voiceOperationsRef = useRef(new Map());
  const voiceOwnerRef = useRef(null);
  useEffect(() => {
    const owner = { projectId, session: getAuthSessionGeneration() };
    const operations = voiceOperationsRef.current; voiceOwnerRef.current = owner;
    return () => { voiceOwnerRef.current = null; operations.clear(); };
  }, [projectId]);
  const beginVoiceOperation = (subjectId) => {
    const owner = voiceOwnerRef.current;
    if (!owner || owner.projectId !== projectId || !getToken()
      || owner.session !== getAuthSessionGeneration()) return null;
    if (voiceOperationsRef.current.has(subjectId)) {
      showBatchToast('该主体音色正在保存，请稍候', 'error');
      return null;
    }
    const operation = {};
    voiceOperationsRef.current.set(subjectId, operation);
    return {
      isCurrent: () => voiceOwnerRef.current === owner && !!getToken()
        && owner.session === getAuthSessionGeneration(),
      finish: () => {
        if (voiceOperationsRef.current.get(subjectId) === operation) voiceOperationsRef.current.delete(subjectId);
      },
    };
  };

  useEffect(() => {
    const panelState =
      selectedChar ? { tab: 'char', subjectId: selectedChar.id } :
      selectedScene ? { tab: 'scene', subjectId: selectedScene.id } :
      selectedProp ? { tab: 'prop', subjectId: selectedProp.id } :
      null;

    if (panelState) {
      saveSubjectPanelState(projectId, panelState);
    } else {
      clearSubjectPanelState(projectId);
    }
  }, [projectId, selectedChar, selectedScene, selectedProp]);

  useEffect(() => {
    const panelState = readSubjectPanelState(projectId);
    if (!panelState?.subjectId || !panelState?.tab) return;

    const source =
      panelState.tab === 'char' ? chars :
      panelState.tab === 'scene' ? scenes :
      props;
    const matched = source.find((item) => item.id === panelState.subjectId);
    if (!matched) return;

    // 从 sessionStorage 恢复用户上次打开的主体面板，必须在列表数据到达后写回页面状态。
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setActiveTab(panelState.tab);
    if (panelState.tab === 'char') {
      setSelectedChar((prev) => prev?.id === matched.id ? prev : matched);
      setSelectedScene(null);
      setSelectedProp(null);
      return;
    }
    if (panelState.tab === 'scene') {
      setSelectedScene((prev) => prev?.id === matched.id ? prev : matched);
      setSelectedChar(null);
      setSelectedProp(null);
      return;
    }
    setSelectedProp((prev) => prev?.id === matched.id ? prev : matched);
    setSelectedChar(null);
    setSelectedScene(null);
  }, [projectId, chars, scenes, props]);

  // 从后端数据同步 voice_id 到本地 charVoices。
  // null 也是后端的有效状态，不能因为“没有值”而保留已经失效的旧音色。
  useEffect(() => {
    if (!externalChars || externalChars.length === 0) return;
    // 外部主体数据到达后以服务端绑定为准，避免刷新后从旧的本地映射恢复音色。
    setCharVoices((prev) => {
      const next = { ...prev };
      let changed = false;
      externalChars.forEach((c) => {
        if (!Object.prototype.hasOwnProperty.call(c, 'voice_id')) return;
        const serverVoiceId = c.voice_id ?? null;
        if (prev[c.id] !== serverVoiceId) {
          next[c.id] = serverVoiceId;
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, [externalChars]);

  useEffect(() => {
    if (voiceModalChar) return;
    const controller = new AbortController();
    const { signal } = controller;
    apiGetVoices({ tab: 'all', signal }).then(items => {
      if (signal.aborted) return;
      setVoiceList(items);
      setVoiceListError(false);
    }).catch(error => {
      if (signal.aborted) return;
      setVoiceList(null);
      setVoiceListError(true);
      showGlobalToast(error.message || '音色列表加载失败，请重试', 'error');
    });
    return () => controller.abort();
  }, [projectId, voiceModalChar]);

  // 初始化时把内部默认数据同步给父组件（仅当父组件尚未持有数据时）
  useEffect(() => {
    if (externalChars === null || externalChars === undefined) onCharsChange?.(INITIAL_CHARS);
    if (externalScenes === null || externalScenes === undefined) onScenesChange?.([]);
    if (externalProps === null || externalProps === undefined) onPropsChange?.([]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 订阅主体数据后台更新（角色、场景、道具）
  useEffect(() => {
    if (!projectId) return;

    const unsubscribers = [];

    // 订阅角色缓存
    unsubscribers.push(subscribe(K.subjects(projectId, 'character'), (data) => {
      if (!hasExternalChars && Array.isArray(data)) {
        setChars(normalizeSubjectList(data));
      }
    }));

    // 订阅场景缓存
    unsubscribers.push(subscribe(K.subjects(projectId, 'scene'), (data) => {
      if (!hasExternalScenes && Array.isArray(data)) {
        setScenes(normalizeSubjectList(data));
      }
    }));

    // 订阅道具缓存
    unsubscribers.push(subscribe(K.subjects(projectId, 'prop'), (data) => {
      if (!hasExternalProps && Array.isArray(data)) {
        setProps(normalizeSubjectList(data));
      }
    }));

    return () => {
      unsubscribers.forEach(unsub => unsub());
    };
  // 缓存订阅回调使用受控/非受控适配 setter；订阅生命周期只随项目切换变化。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, hasExternalChars, hasExternalScenes, hasExternalProps]);

  // 监听资产库删除事件，刷新已打开的主体详情弹窗
  useEffect(() => {
    function handleAssetsDeleted(e) {
      if (e.detail?.projectId && e.detail.projectId !== projectId) return;
      setSubjectDetailRefreshToken(t => t + 1);
    }
    window.addEventListener('project-assets:deleted', handleAssetsDeleted);
    return () => window.removeEventListener('project-assets:deleted', handleAssetsDeleted);
  }, [projectId]);

  const resolveSubjectCount = (total, loadedCount) => {
    if (total === null || total === undefined || total === '') return loadedCount;
    const parsed = Number(total);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : loadedCount;
  };
  const counts = {
    char: resolveSubjectCount(charTotal, chars.length),
    scene: resolveSubjectCount(sceneTotal, scenes.length),
    prop: resolveSubjectCount(propTotal, props.length),
  };

  const handleAdd = async () => {
    const type = activeTab; // 'char' | 'scene' | 'prop'
    const typeMap = { char: 'character', scene: 'scene', prop: 'prop' };
    const labelMap = { char: '角色', scene: '场景', prop: '道具' };
    const actualType = typeMap[type];
    const labelPrefix = labelMap[type];
    const num = counts[type] + 1;
    const defaultName = `${labelPrefix}${String(num).padStart(3, '0')}`;
    const defaultDesc = '自定义描述';

    const { id } = await apiCreateSubject(projectId, { type: actualType, name: defaultName, description: defaultDesc });
    if (activeTab === 'char') {
      setChars((prev) => [...prev, { id, name: defaultName, desc: defaultDesc, imageUrl: null, voice: null }]);
    } else if (activeTab === 'scene') {
      setScenes((prev) => [...prev, { id, name: defaultName, desc: defaultDesc, imageUrl: null }]);
    } else if (activeTab === 'prop') {
      setProps((prev) => [...prev, { id, name: defaultName, desc: defaultDesc, imageUrl: null }]);
    }
  };

  // ── 下载主体封面图 ────────────────────────────────────────────
  const handleDownloadSubjectImage = async (subjectId) => {
    const feedback = startDownloadFeedback();
    try {
      const subjectSources = [
        { list: chars, type: 'character' },
        { list: scenes, type: 'scene' },
        { list: props, type: 'prop' },
      ];
      const subjectEntry = subjectSources
        .map(({ list, type }) => ({ subject: list.find((item) => String(item.id) === String(subjectId)), type }))
        .find(({ subject }) => subject);

      // 获取主体图片列表，找到主图
      const imgRes = await apiGetSubjectImages(projectId, subjectId);
      const imgs = Array.isArray(imgRes) ? imgRes : (imgRes?.images || imgRes?.items || []);
      const primaryImg = imgs.find((img) => img.is_primary);
      const targetImg = primaryImg || imgs[0];
      if (!targetImg?.id) {
        console.warn('[SubjectPage] 没有可下载的图片');
        await feedback.fail('暂无可下载的主体图片', 'warning');
        return;
      }
      // 调用下载 API
      const blob = await apiDownloadSubjectImage(projectId, subjectId, targetImg.id, { onProgress: feedback.setProgress });
      await downloadImageBlob(blob, getSubjectDownloadName(projectName, subjectEntry?.subject, subjectEntry?.type));
      await feedback.complete('下载成功');
    } catch (err) {
      console.error('[SubjectPage] 下载图片失败:', err);
      await feedback.fail('下载失败，请重试');
    }
  };

  // ── 删除主体 ──────────────────────────────────────────────────
  const handleDeleteSubject = async (subjectId) => {
    try {
      const subjectType = chars.some((subject) => String(subject.id) === String(subjectId))
        ? 'character'
        : scenes.some((subject) => String(subject.id) === String(subjectId))
          ? 'scene'
          : props.some((subject) => String(subject.id) === String(subjectId))
            ? 'prop'
            : undefined;
      // 删除主体由后端事务性解除候选和参考持有，不删除源资产或个人历史。
      await apiDeleteSubject(projectId, subjectId);
      const assetIds = [];
      const deletionDetail = { projectId, subjectId, subjectType, assetIds };
      window.dispatchEvent(new CustomEvent('subject:deleted', { detail: deletionDetail }));
      // Home 负责跨页面共享主体列表，沿用现有事件让它重新拉取对应分类。
      window.dispatchEvent(new CustomEvent('project-assets:deleted', { detail: deletionDetail }));
      setChars((prev) => prev.filter((c) => c.id !== subjectId));
      setScenes((prev) => prev.filter((s) => s.id !== subjectId));
      setProps((prev) => prev.filter((p) => p.id !== subjectId));
      setSelectedChar(null);
      setSelectedScene(null);
      setSelectedProp(null);
    } catch (err) {
      console.error('[SubjectPage] 删除主体失败:', err);
    }
  };

  const handleRemoveSubjectVoice = async (subject) => {
    if (!subject?.id) return;
    const subjectId = subject.id;
    const previousVoiceId = charVoices[subjectId] ?? subject.voice_id ?? null;
    if (!previousVoiceId) return;

    const operation = beginVoiceOperation(subjectId);
    if (!operation) return;

    try {
      const updateResult = await apiUpdateSubject(projectId, subjectId, { voice_id: null });
      if (!operation.isCurrent()) return;
      const updatedSubject = updateResult?.subject
        || updateResult?.data?.subject
        || updateResult?.result?.subject
        || updateResult?.data
        || updateResult?.result
        || updateResult;

      // PATCH 返回 2xx 后，接口响应或后续查询任一处确认 voice_id=null 即视为成功。
      // 部分后端部署会先返回旧主体，不能仅凭 PATCH 响应里的旧 voice_id 立即回滚。
      const hasVoiceField = (value) => Object.prototype.hasOwnProperty.call(value || {}, 'voice_id');
      let persisted = hasVoiceField(updatedSubject) && updatedSubject.voice_id == null;
      let latestSubject = updatedSubject;

      if (!persisted) {
        // 给写入传播留出时间，主体详情比列表更适合作为单主体解绑状态的确认来源。
        const retryDelays = [300, 700, 1200, 2000];
        for (const delay of retryDelays) {
          await new Promise((resolve) => setTimeout(resolve, delay));
          if (!operation.isCurrent()) return;
          const detail = await apiGetSubjectDetail(projectId, subjectId).catch(() => null);
          if (!operation.isCurrent()) return;
          const detailSubject = detail?.subject || detail?.data?.subject || detail?.data || detail;
          if (hasVoiceField(detailSubject)) {
            latestSubject = detailSubject;
            if (detailSubject.voice_id == null) {
              persisted = true;
              break;
            }
          }

          const latestChars = await apiGetSubjects(projectId, { type: 'character', limit: 200 });
          if (!operation.isCurrent()) return;
          const listSubject = latestChars.find((character) => character.id === subjectId) || null;
          if (listSubject) latestSubject = listSubject;
          if (hasVoiceField(listSubject) && listSubject.voice_id == null) {
            persisted = true;
            break;
          }
        }
      }

      if (!persisted) {
        throw new Error(latestSubject?.voice_id ? '音色取消未保存成功，请稍后重试' : '暂未确认音色取消结果，请稍后重试');
      }
      setCharVoices((prev) => operation.isCurrent() ? { ...prev, [subjectId]: null } : prev);
      setCharVoiceNames((prev) => operation.isCurrent() ? { ...prev, [subjectId]: null } : prev);
      setChars((prev) => operation.isCurrent() ? prev.map((character) => character.id === subjectId
        ? { ...character, voiceRef: null, voice_id: null, voice_name: null, voice_preview_url: null }
        : character) : prev);
      showBatchToast('音色已取消', 'success');
    } catch (err) {
      if (!operation.isCurrent()) return;
      console.error('[SubjectPage] 取消主体音色失败:', err);
      showBatchToast(err?.message || '取消音色失败，请重试', 'error');
    } finally {
      operation.finish();
    }
  };

  useEffect(() => {
    if (chars.length > 0) onUnlockStep?.('subject');
  }, [chars.length, onUnlockStep]);

  // 滚动触底加载更多主体
  useEffect(() => {
    if (!subjectSentinelRef.current || !subjectListRef.current) return;
    // 当前标签页已无更多数据，不加载
    if (activeTab === 'char' && !hasMoreChars) return;
    if (activeTab === 'scene' && !hasMoreScenes) return;
    if (activeTab === 'prop' && !hasMoreProps) return;
    const loadMore = () => {
      if (activeTab === 'char') onLoadMoreChars?.();
      else if (activeTab === 'scene') onLoadMoreScenes?.();
      else if (activeTab === 'prop') onLoadMoreProps?.();
    };
    const observer = new IntersectionObserver(
      (entries) => { if (entries[0].isIntersecting) loadMore(); },
      { root: subjectListRef.current, rootMargin: '120px', threshold: 0 }
    );
    observer.observe(subjectSentinelRef.current);
    return () => observer.disconnect();
  }, [activeTab, onLoadMoreChars, onLoadMoreScenes, onLoadMoreProps, hasMoreChars, hasMoreScenes, hasMoreProps]);

  // 开始智能分镜：跳转到分镜页（由 Home 处理解锁和导航）
  const handleStartStoryboardRequest = () => {
    if (isStoryboardGenerated) {
      setConfirmStoryboardOpen(true);
      return;
    }
    onStartStoryboard?.();
  };

  // 判断是否显示 loading / 错误态
  const allEmpty = (!externalChars || externalChars.length === 0) && (!externalScenes || externalScenes.length === 0) && (!externalProps || externalProps.length === 0);
  const showLoading = isExtracting;
  const showDataLoading = subjectsLoading && allEmpty && !showLoading;
  const showError = !!extractError && !subjectsLoading && allEmpty;

  if (showLoading) {
    return <SubjectExtractionLoading message={subjectExtractionStatusMessage || SUBJECT_LOADING_TEXTS[loadingTextIndex]} />;
  }

  if (showDataLoading) {
    return <SubjectDataLoading />;
  }

  if (showError) {
    return <SubjectExtractionError
      loading={isExtracting}
      onRetry={() => {
        setIsRetryingExtraction(true);
        const retry = onRetryExtractSubjects || onExtractSubjects;
        Promise.resolve(retry?.()).finally(() => setIsRetryingExtraction(false));
      }}
    />;
  }

  return (
    <SingleGeneration.Provider value={startSingle}>
    <SubjectWorkspace
      projectName={projectName}
      activeTab={activeTab}
      counts={counts}
      subjectListRef={subjectListRef}
      onBack={onBack}
      onAddSubject={handleAdd}
      onBatchGenerate={() => setBatchGenOpen(true)}
      onStartStoryboard={handleStartStoryboardRequest}
      isSeedanceCertificationMode={isSeedanceCertificationMode}
      onEnterSeedanceCertification={() => setIsSeedanceCertificationMode(true)}
      onExitSeedanceCertification={() => setIsSeedanceCertificationMode(false)}
      onTabChange={(tab) => {
        setIsSeedanceCertificationMode(false);
        setActiveTab(tab);
        setSelectedChar(null);
        setSelectedScene(null);
        setSelectedProp(null);
      }}
      gridProps={{
        activeTab, chars, scenes, props, charVoices, charVoiceNames, voiceList, selectedChar, selectedScene, selectedProp,
        voiceListError,
        resolveVoicePreview: apiResolveVoicePreview,
        onVoicePreviewError: message => showGlobalToast(message, 'error'),
        batchLoadingSubjects, charsLoadError, scenesLoadError, propsLoadError,
        onRetryChars, onRetryScenes, onRetryProps, onVoiceClick: setVoiceModalChar,
        onVoiceRemove: handleRemoveSubjectVoice,
        onSelect: (tab, item) => {
          if (tab === 'char') setSelectedChar(item);
          else if (tab === 'scene') setSelectedScene(item);
          else setSelectedProp(item);
        },
        onDownloadImage: handleDownloadSubjectImage, onDeleteSubject: handleDeleteSubject, onAdd: handleAdd,
        emptyIcons: SubjectEmptyIcons, sentinelRef: subjectSentinelRef,
        loadingMore: subjectsLoading,
        hasMore: (activeTab === 'char' && hasMoreChars) || (activeTab === 'scene' && hasMoreScenes) || (activeTab === 'prop' && hasMoreProps),
        certificationMode: isSeedanceCertificationMode,
        certificationBySubject,
        certificationGroups,
        onCertificationClick: handleCertificationGroupSelect,
        onCertificationCreateGroup: onGoToSeedanceLiveMaterials,
        showCertificationBanner,
        onCloseCertificationBanner: () => {
          setShowCertificationBanner(false);
          try {
            localStorage.setItem('miioo:subject:seedance-certification-banner-dismissed', 'true');
          } catch {
            // 本地缓存不可用时仍允许本次关闭。
          }
        },
      }}
    >
      {/* edit panel */}
      <SubjectEditorSlot
        EditorComponent={EditSubjectPanel}
        projectId={projectId}
        subject={selectedChar}
        ownerId={ownerId}
        tabLabel="角色"
        refreshToken={subjectDetailRefreshToken}
        isBatchLoading={!!batchLoadingSubjects[selectedChar?.id]}
        onClose={() => setSelectedChar(null)}
        onCommit={async (draft, fields, isCurrent) => {
          if (!selectedChar) return;
          const payload = {};
          if (fields.has('name')) payload.name = draft.name;
          if (fields.has('description')) payload.description = draft.description;
          if (fields.has('prompt')) payload.prompt = draft.prompt;
          if (fields.has('genConfig')) payload.gen_config = draft.genConfig;
          if (Object.keys(payload).length === 0) return;
          if (!isCurrent()) return;
          await apiUpdateSubject(projectId, selectedChar.id, payload);
          if (!isCurrent()) return;
          const patch = { ...payload };
          if (fields.has('description')) { patch.desc = payload.description; delete patch.description; }
          setChars((prev) => isCurrent() ? prev.map((c) => c.id === selectedChar.id ? { ...c, ...patch } : c) : prev);
          setSelectedChar((prev) => isCurrent() && prev?.id === selectedChar.id ? { ...prev, ...patch } : prev);
        }}
        onCoverChange={imageUrl => {
          if (!selectedChar) return;
          const fullUrl = normalizeImageUrl(imageUrl);
          setChars((prev) => prev.map((c) => c.id === selectedChar.id ? { ...c, imageUrl: fullUrl, ...(!imageUrl && { primaryCandidateId: null, primary_image_url: null }) } : c));
        }}
      />
      <SubjectEditorSlot
        EditorComponent={EditSubjectPanel}
        projectId={projectId}
        subject={selectedScene}
        ownerId={ownerId}
        tabLabel="场景"
        refreshToken={subjectDetailRefreshToken}
        isBatchLoading={!!batchLoadingSubjects[selectedScene?.id]}
        onClose={() => setSelectedScene(null)}
        onCommit={async (draft, fields, isCurrent) => {
          if (!selectedScene) return;
          const payload = {};
          if (fields.has('name')) payload.name = draft.name;
          if (fields.has('description')) payload.description = draft.description;
          if (fields.has('prompt')) payload.prompt = draft.prompt;
          if (fields.has('genConfig')) payload.gen_config = draft.genConfig;
          if (Object.keys(payload).length === 0) return;
          if (!isCurrent()) return;
          await apiUpdateSubject(projectId, selectedScene.id, payload);
          if (!isCurrent()) return;
          const patch = { ...payload };
          if (fields.has('description')) { patch.desc = payload.description; delete patch.description; }
          setScenes((prev) => isCurrent() ? prev.map((s) => s.id === selectedScene.id ? { ...s, ...patch } : s) : prev);
          setSelectedScene((prev) => isCurrent() && prev?.id === selectedScene.id ? { ...prev, ...patch } : prev);
        }}
        onCoverChange={imageUrl => {
          if (!selectedScene) return;
          const fullUrl = normalizeImageUrl(imageUrl);
          setScenes((prev) => prev.map((s) => s.id === selectedScene.id ? { ...s, imageUrl: fullUrl, ...(!imageUrl && { primaryCandidateId: null, primary_image_url: null }) } : s));
        }}
      />
      <SubjectEditorSlot
        EditorComponent={EditSubjectPanel}
        projectId={projectId}
        subject={selectedProp}
        ownerId={ownerId}
        tabLabel="道具"
        refreshToken={subjectDetailRefreshToken}
        isBatchLoading={!!batchLoadingSubjects[selectedProp?.id]}
        onClose={() => setSelectedProp(null)}
        onCommit={async (draft, fields, isCurrent) => {
          if (!selectedProp) return;
          const payload = {};
          if (fields.has('name')) payload.name = draft.name;
          if (fields.has('description')) payload.description = draft.description;
          if (fields.has('prompt')) payload.prompt = draft.prompt;
          if (fields.has('genConfig')) payload.gen_config = draft.genConfig;
          if (Object.keys(payload).length === 0) return;
          if (!isCurrent()) return;
          await apiUpdateSubject(projectId, selectedProp.id, payload);
          if (!isCurrent()) return;
          const patch = { ...payload };
          if (fields.has('description')) { patch.desc = payload.description; delete patch.description; }
          setProps((prev) => isCurrent() ? prev.map((p) => p.id === selectedProp.id ? { ...p, ...patch } : p) : prev);
          setSelectedProp((prev) => isCurrent() && prev?.id === selectedProp.id ? { ...prev, ...patch } : prev);
        }}
        onCoverChange={imageUrl => {
          if (!selectedProp) return;
          const fullUrl = normalizeImageUrl(imageUrl);
          setProps((prev) => prev.map((p) => p.id === selectedProp.id ? { ...p, imageUrl: fullUrl, ...(!imageUrl && { primaryCandidateId: null, primary_image_url: null }) } : p));
        }}
      />

      {/* voice select modal */}
      {voiceModalChar && (
        <DubbingVoiceModal
          open
          currentVoice={charVoices[voiceModalChar.id]}
          onClose={() => setVoiceModalChar(null)}
          showToast={(type, message) => showBatchToast(message, type)}
          onConfirm={async (voiceId, voiceName, _activeTab, _source, selectedVoice) => {
            const normalizedVoiceId = voiceId || null;
            const subjectId = voiceModalChar.id;
            const operation = beginVoiceOperation(subjectId);
            if (!operation) return false;
            try {
              await apiUpdateSubject(projectId, subjectId, { voice_id: normalizedVoiceId });
              if (!operation.isCurrent()) return false;
              setCharVoices((prev) => operation.isCurrent() ? { ...prev, [subjectId]: normalizedVoiceId } : prev);
              setCharVoiceNames((prev) => operation.isCurrent() ? { ...prev, [subjectId]: voiceName || normalizedVoiceId } : prev);
              // 同步更新本地角色卡片，避免保存后等待主体列表刷新。
              setChars((prev) => operation.isCurrent() ? prev.map((c) => c.id === subjectId
                ? { ...c, voiceRef: normalizedVoiceId, voice_id: normalizedVoiceId, voice_name: voiceName ?? null, voice_preview_url: selectedVoice?.audioUrl ?? null }
                : c) : prev);
              setVoiceModalChar((prev) => operation.isCurrent() && prev === voiceModalChar ? null : prev);
              showBatchToast('音色保存成功', 'success');
              return true;
            } catch (err) {
              if (!operation.isCurrent()) return false;
              console.error('[SubjectPage] 更新主体音色失败:', err);
              showBatchToast(err?.message || '音色保存失败，请重试', 'error');
              return false;
            } finally {
              operation.finish();
            }
          }}
        />
      )}

      <BatchGenerateModal
        open={batchGenOpen}
        onClose={() => setBatchGenOpen(false)}
        onConfirm={handleBatchGenerate}
        isSelectionBusy={onlyUndrafted => planSubjectBatches(activeTab === 'char' ? chars : activeTab === 'scene' ? scenes : props, onlyUndrafted)
          .some(ids => ids.some(id => batchLoadingSubjects[id]))}
        activeTab={activeTab}
      />

      {confirmation && confirmation.projectId === projectId && confirmation.ownerId === ownerId && (
        <ConfirmDialog
          manageFocus
          title={confirmation.type === 'batch-subject' ? '继续原批量生图请求？' : '继续原单主体生图请求？'}
          description="受理结果未知，继续原请求可能首次产生生成费用"
          confirmText="继续原请求"
          onCancel={() => setConfirmation(null)}
          onConfirm={() => {
            setConfirmation(null);
            if (confirmation.type === 'batch-subject') void handleBatchGenerate(confirmation.input, confirmation);
            else void startSingle(confirmation.subjectId, null, confirmation);
          }}
        />
      )}

      {confirmStoryboardOpen && (
        <ConfirmStoryboardModal
          onConfirm={async () => {
            setConfirmStoryboardOpen(false);
            await onRegenerateStoryboard?.();
          }}
          onCancel={() => setConfirmStoryboardOpen(false)}
        />
      )}


    </SubjectWorkspace>
    </SingleGeneration.Provider>
  );
}
