/**
 * @file Home.jsx
 * @structure-index
 *
 * ─── 全局常量 & 配置 ───────────────────────────────────────────────
 *   页面业务模块懒加载                                          L177–L186
 *   NAV_ITEMS / BOTTOM_NAV_ITEMS                                  components/home/HomeNavigationConfig.jsx
 *   STEP_TABS / WorkflowStepTabs                                components/home/WorkflowStepTabs.jsx
 *
 * ─── 原子 UI 组件 ────────────────────────────────────────────────
 *   HomeSloganText / HomeLogo / HomeBackground / HomeHeader components/home
 *   QRCodePopup / MoreOptionsMenu                                components/home/HomeBottomMenus.jsx
 *   CreationManualButton / LoginButton                          components/home/HomeHeaderActions.jsx
 *   WorkflowHeadbar / ApiConfigBubble / HomeNavigationRail      components/home/
 *
 * ─── 工具函数 ───────────────────────────────────────────────────
 *   groupSubjects(items) 主体列表按类型分组和标准化                      utils/subjectAdapter.js
 *   normalizeProjectList(data) 项目字段兼容与排序                 utils/projectAdapter.js
 *   buildEpisodeStatusMap(overview, episodes) 剧集完成状态适配     utils/episodeStatusAdapter.js
 *
 *   工作区路由与地址更新                                      L195 / L205 / L229 / L241
 *   按账号和项目读写、清理主体提取记录                          L248 / L252 / L272 / L277
 *   readUnlockedSteps                                            L282
 *
 * ─── 主页面入口 ─────────────────────────────────────────────────
 *   export default function Home()                               L294
 *     ├─ [状态] 项目保存队列、详情请求、正式分集                    L295 / L305 / L307
 *     │         导航、账号及项目列表                               L322 / L354 / L372
 *     │         主体读取、提取、剧本草稿和提取意图                   L417 / L455 / L470 / L501
 *     │         当前项目提取记录、失败和运行态                       L524 / L526 / L528
 *     ├─ [函数] readProjects / showToast / handleLogout           L389 / L531 / L602
 *     │         loadProjectDetails / restoreAuth                 L668 / L912
 *     │         handleUnlockStep / 正式分集筛选 / handleStartEpisodeEdit  L1033 / L1043 / L1052
 *     │         refreshSubjects / retrySubjects                  L421 / L450
 *     │         handleExtractSubjects / pollScriptTask / 刷新正式分集  L1083 / L1117 / L1251
 *     │         handleGenerateStoryboards / 重新分镜                 L1321 / L1567
 *     │         handleNavChange / handleGuestNavigation / bottomNavItems / handleBottomNavChange / handleProjectCreated
 *                                                               L1633 / L1650 / L1668 / L1684 / L1700
 *     ├─ [副作用] 账号切换、存储用量刷新与订阅清理                  L489 / L551
 *     │           项目、步骤、导航与解锁状态持久化                    L629 / L643 / L650 / L660
 *     │           项目恢复、历史导航、鉴权与会话监听                   L827 / L849 / L950 / L953
 *     │           项目列表、主体缓存、登出与删除同步                     L971 / L984 / L994
 *     │           剧本页接续提取、分镜恢复与主体失败恢复               L1314 / L1586 / L1604
 *     └─ [渲染] 页面组合 / 画布项目列表 / GlobalSettings / SubjectPage / 公告
 *                                                               L1749 / L1841 / L1916 / L1996 / L2136
 *
 * ─── 更新记录：2026-10-20 存储损坏不视为空；保存、清理异常统一捕获，失败重试纳入统一链 ───
 *   2026-09-22  新增独立画布列表入口；超长入口保留认证、历史与任务恢复集中编排，本次只接路由，验证导航及刷新，不迁移生成流程
 *   2026-09-18  删除已无运行时引用的旧首页 Toast 展示；反馈统一由 GlobalToast 承接
 *   2026-08-12  智能分镜生成任务轮询超时由 500 秒调整为 3000 秒
 *   2026-08-19  主动退出与鉴权失效时清空创作提示词和参考素材草稿
 *   2026-07-16  修复商务合作二维码定位、无 token 初始化和微信回调错误引用；GlobalSettings 按项目 ID 重建草稿
 *   2026-07-15  修正懒加载、Suspense、主入口状态/函数/副作用的实际结构索引行号
 *   2026-07-15  页面级业务模块改为懒加载
 *   2026-07-15  校正标语动画副作用和懒加载常量的结构索引行号
 *   2026-07-16  迁移 Home 导航与背景视频静态配置至 components/home/HomeNavigationConfig.jsx；页面继续负责导航状态和副作用
 *   2026-07-16  迁移首页品牌 Logo 至 components/home/HomeLogo.jsx；页面继续负责返回首页状态变更
 *   2026-07-16  迁移首页背景视频和底色展示至 components/home/HomeBackground.jsx；页面继续负责视频切换副作用
 *   2026-07-16  迁移无项目头部组合至 components/home/HomeHeader.jsx；页面继续负责认证状态和回调
 *   2026-07-16  迁移 buildEpisodeStatusMap 至 utils/episodeStatusAdapter.js；首页继续负责概览请求和状态写回
 *   2026-07-16  迁移 normalizeProjectList 至 utils/projectAdapter.js；首页继续负责项目请求和状态写回
 *   2026-07-16  迁移 normalizeSubjects 至 utils/subjectAdapter.js；首页继续负责缓存、分页和状态写回
 *   2026-07-16  依据当前代码重新核对首页入口、常量、副作用和渲染区结构索引
 *   2026-07-16  首页标语和开始创作按钮迁移至 components/home，并重新核对真实行号
 *   2026-07-16  迁移底部二维码与更多选项菜单至 components/home/HomeBottomMenus.jsx；页面保留水印设置回调和导航副作用
 *   2026-07-17  迁移 CreationManualButton / LoginButton 至 components/home/HomeHeaderActions.jsx；认证回调仍由页面显式传入
 *   2026-07-16  迁移 WorkflowStepTabs 及 STEP_TABS 配置至 components/home/WorkflowStepTabs.jsx；页面仍负责步骤状态和切换回调
 *   2026-07-16  迁移 WorkflowHeadbar 至 components/home/WorkflowHeadbar.jsx；认证和工作流回调通过显式 props 传递；补齐管理员入口回调
 *   2026-07-16  迁移 API 配置提示气泡至 components/home/ApiConfigBubble.jsx；页面仅负责显示条件和底部导航动作
 *   2026-07-16  迁移首页 Toast 展示；后续改由全局 GlobalToast 承接
 *   2026-07-17  迁移首页主导航与底部快捷导航布局至 components/home/HomeNavigationRail.jsx；页面继续负责导航状态和回调
 *   2026-07-22  主体生成改为发布结构、检查存储用量并轮询剧本任务；完成后强制刷新主体列表并兼容嵌套响应
 *   2026-07-23  持久化主体抽取两阶段任务，刷新浏览器后恢复轮询和加载动画
 *   2026-07-27  主体抽取加载文案优先读取任务轮询 status_message，固定文案作为兜底
 *   2026-09-01  主体抽取运行锁、加载态和错误态按项目隔离，避免跨项目污染
 *   2026-07-24  持久化分镜生成任务，支持刷新/返回后恢复轮询及失败重试
 *   2026-07-30  覆盖重抽任务提交后立即查询任务状态，并统一兼容嵌套任务 ID
 *   2026-07-06  新增 subject cache 订阅 useEffect，实时同步 sharedChars/sharedScenes/sharedProps
 *   2026-07-31  主体缓存订阅接受空列表结果，确保主体音色解绑状态不会被旧缓存保留
 *   2026-07-28  剧集进度改按工作流解锁状态展示，视频生成数量不再等同于“剪辑中”
 *   2026-09-02  修复项目详情 URL 刷新时解析失败及异步加载期间被覆盖的问题
 *   2026-07-28  接入存储空间展示、容量提醒、资产库跳转及写入后的全满警告
 *   2026-08-04  同一项目在主体页与分镜页之间切换时复用分镜缓存，避免无条件清理后重复请求
 *   2026-08-04  资产概况剧本进度卡片跳转到对应分集分镜
 *   2026-07-31  项目列表加载动画占满内容区并垂直、水平居中显示
 *   2026-07-01  初始结构索引建立
 *   2026-10-09  合并 V1.5 画布与剪辑入口，保留双方业务接线并校正结构索引
 *   2026-10-12  同步 V1.5 最新画布导航，保留剪辑入口并校正合并后的索引
 *   2026-10-15  合并远程剪辑模块，保留本地主体请求保护、公告及画布接线；校正结构索引
 *   2026-10-22  剧本进度按显示状态跳转，剪辑中进入草稿列表并携带分集；保持页面业务编排边界。
 *   2026-11-23  列表加载统一青色圆点，首屏居中、追加置底。
 * 2026-12-21 账户菜单共享存储用量，按会话和资产变动刷新。
 * 2026-12-15 主体任务修复：抽取与恢复；严格结束判定轮询。partial 读取结果，unknown 暂停保留；页面继续集中编排会话和列表归属。
 * 2026-12-10 首次启动等待项目列表及详情恢复；模块等待接入统一品牌动画，后续局部加载不变。
 * 第 01 批：Cookie 恢复 restoreAuth、跨标签通知和退出失败反馈；保留页面级认证与任务编排，待用户手验。
 * 画布项目列表，归档和永久删除共用项目卡片确认，认证与路由仍由首页编排。
 * 2026-11-23 剪辑独立保存服务器确认的分集列表，避免剧本结构恢复覆盖或阻止进度确认。
 * 2026-11-03 剪辑只依赖当前项目分集读取成功，其他请求错误不再锁住入口；页面保留请求编排。
 *   2026-10-30 登录启动复用当前凭证，取消开页时两次主动刷新；过期由请求层处理。
 *   2026-10-28 主体页账号接线：SubjectPage，传入当前登录账号，按项目及账号重建生成会话。
 *   2026-10-26 微信回调：内嵌窗口仅发送会话通知；顶层登录/绑定显式编排，保留页面认证副作用。
 *   2026-10-21 正式项目入口由 UseCanvasProjects 编排；账号变化同步重置创作 Store，认证与恢复编排仍保留首页。
 *   2026-10-19：缓存无分页元信息，仅作为刷新信号；解锁探测绕过缓存，页面保留认证、缓存与请求编排，不因规模移动副作用。
 *   2026-10-12：登录用户确认后恢复已受理的视频编辑任务；保留认证与恢复的页面编排边界。
 *   2026-10-13：公告提醒 主动查看全部进入消息中心系统页签；按用户隔离已读状态。
 *   2026-10-14：画布内部切换路由；仅增加导航接线，认证、缓存和任务恢复仍保留页面编排。
 *   2026-10-14：项目保存队列；按项目隔离保存回写，页面继续保留请求编排。
 *   2026-12-10  发布剧本接受同步 published 回执，任务恢复编排仍集中在页面。
 *   2026-10-09  画布项目菜单返回自由画布列表，保留品牌图标返回首页。
 *   2026-12-24  初次鉴权落定 L355 后挂载画布 L1733，保留首页的账号与路由编排，核验首屏与换号。
 *   2026-12-24  由正式分集和提取记录驱动编排页，区分拒单与提交结果未知。会话、任务恢复和列表刷新集中编排，核验重试和跨项目回写。游客预览复用项目列表和导航，登录后由创作页按账号挂载。
 */
import { subscribeAssetChanges } from '../utils/assetManagementEvents.js';
import { creationConversationTransport } from '../api/CreationConversationHttp';
import { recoverStoryboardGeneration } from '../api/StoryboardGenerationV1.js';
import useHomeRecentProjects from '../components/home/useHomeRecentProjects';
import { apiStartEpisodeEditing } from '../api/EpisodeEditing';
import { prepareOnlineEditing } from '../api/CompositionDraftCreation';
import { resolveEpisodeSteps, isEpisodeEditingUnlocked } from '../utils/EpisodeEditingProgress';
import { lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import useStoryboardGenerationScope from '../hooks/useStoryboardGenerationScope';
import { apiGetProjects, apiUpdateProject, apiCopyProject, apiDeleteProject, apiGetProject, apiGetProjectOverview } from '../api/project';
import { useCanvasProjects } from '../components/canvas/UseCanvasProjects';
import { getToken, getAuthSessionGeneration, getAuthSessionUserId } from '../api/request';
import { clearTokens, apiLogout } from '../api/auth';
import { apiListProviders } from '../api/config';
import { apiAcknowledgeStorageReminder, apiGetCurrentUser, apiGetNotifications, apiGetStorageUsage } from '../api/user';
import { apiGetSubjects, apiGetEpisodes, apiGetScriptWorkspace, apiGetScriptStructure, apiFinalizeScriptWorkspace, apiPublishScriptStructure, apiExtractSubjectsByEpisodes, apiGetScriptTask } from '../api/subject';
import { apiGetStoryboards, apiGenerateStoryboardsFromFinalScript, apiGenerateStoryboardsFromEpisode, apiGetTask } from '../api/storyboard';
import { invalidate } from '../utils/cache';
import { useCreationStore } from '../stores/creationStore';
import { recoverVideoEdits, useVideoEditStore } from '../stores/videoEditStore';
import { normalizeImageUrl } from '../utils/imageUrl';
import { groupSubjects } from '../utils/subjectAdapter';
import { normalizeProjectList } from '../utils/projectAdapter';
import { createProjectSaveQueue, applyProjectSave } from '../utils/ProjectSaveQueue';
import { createProjectRouteRestore } from '../utils/ProjectRouteRestore';
import RemoteReadStatus from '../components/feedback/RemoteReadStatus';
import { buildEpisodeStatusMap } from '../utils/episodeStatusAdapter';
import {
  getStoryboardTaskErrorMessage,
  getStoryboardTaskId,
  getStoryboardTaskStatus,
  getStoryboardTaskStatusMessage,
  isStoryboardTaskInProgress,
} from '../utils/storyboardTaskAdapter';
import { subscribe, peekCache } from '../utils/cache';
import { K, MEDIUM } from '../utils/cacheKeys';
import LoginModal from '../components/LoginModal';
import ApiConfigModal from '../components/ApiConfigModal';
import NoModelNotice from '../components/NoModelNotice';
import ProfileModal from '../components/ProfileModal';
import StorageUsageReminderModal from '../components/StorageUsageReminderModal';
import NewProjectModal from '../components/NewProjectModal';
import WatermarkSettingsModal from '../components/WatermarkSettingsModal';
import NotificationCenterModal from '../components/NotificationCenterModal';
import SystemAnnouncementModal from '../components/announcements/SystemAnnouncementModal';
import DotsLoading from '../components/DotsLoading';
import { StartupSuspense as Suspense } from '../components/feedback/AppStartupLoading';
import { useStartupLoading } from '../components/feedback/UseStartupLoading';
import PageErrorBoundary from '../components/feedback/PageErrorBoundary';
import { showGlobalToast } from '../stores/toastStore';
import { classifySubjectExtractionTask } from '../utils/SubjectExtractionTask.js';
import { clearCreationDrafts } from '../components/creation/CreationDraftStorage';
import { NAV_ITEMS, BOTTOM_NAV_ITEMS } from '../components/home/HomeNavigationConfig';
import {
  MoreOptionsMenu,
  WorkflowHeadbar,
  ApiConfigBubble,
  HomeBackground,
  HomeHeader,
  HomeNavigationRail,
} from '../components/home';
import CanvasPage from './CanvasPage';
import { createStoryboardGenerationPersistence } from '../utils/StoryboardGenerationPersistence';

const ProjectList = lazy(() => import('./ProjectList'));
const GuestExample = lazy(() => import('../components/home/GuestExample'));
const GlobalSettings = lazy(() => import('./GlobalSettings'));
const SubjectPage = lazy(() => import('./SubjectPage'));
const StoryboardPage = lazy(() => import('./StoryboardPage'));
const EditPage = lazy(() => import('./EditPage'));
const AssetsPage = lazy(() => import('./AssetsPage'));
const HomeComparisonContent = lazy(() => import('../components/home/HomeComparisonContent'));
const CreationPage = lazy(() => import('./CreationPage'));
const guestPages = { ProjectList, CanvasView: CanvasPage, StoryView: StoryboardPage, GlobalSettings, Editor: lazy(() => import('./CompositionEditorPage')) };
const SUBJECT_EXTRACTION_TASK_KEY_PREFIX = 'miioo:pending_subject_extraction:';
const {
  supersede: supersedePendingStoryboardGeneration,
  read: readPendingStoryboardGeneration,
  write: writePendingStoryboardGeneration,
  clear: clearPendingStoryboardGeneration,
} = createStoryboardGenerationPersistence(() => localStorage);

const STEP_PATHS = {
  global: 'overview',
  script: 'script',
  subject: 'subjects',
  storyboard: 'storyboard',
  edit: 'edit',
};

const PATH_STEPS = Object.fromEntries(Object.entries(STEP_PATHS).map(([step, path]) => [path, step]));

function readWorkspaceRoute() {
  const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
  if (pathname === '/') return { key: 'home' };
  if (pathname === '/workspace/home-b') return { key: 'home' };
  if (pathname === '/workspace/project') return { key: 'project' };
  if (pathname === '/workspace/canvas') return { key: 'canvas' };
  const canvasMatch = pathname.match(/^\/workspace\/canvas\/([^/]+)$/);
  if (canvasMatch) return { key: 'canvas-detail', canvasId: decodeURIComponent(canvasMatch[1]) };
  if (pathname === '/workspace/create') return { key: 'create' };
  if (pathname === '/workspace/assets') return { key: 'assets' };

  // 详情页历史上已写入 /project/:id/:step，兼容旧的 /workspace/project/:id/:step。
  const match = pathname.match(/^\/(?:workspace\/)?project\/([^/]+)(?:\/(edit)\/editor|\/([^/]+))?$/);
  if (match && match[1]) {
    return {
      key: 'project',
      projectId: decodeURIComponent(match[1]),
      step: PATH_STEPS[match[2] || match[3]] || 'script',
    };
  }

  return { key: 'home' };
}

function workspacePath({ key, projectId, canvasId, step }) {
  if (key === 'project' && projectId) {
    return `/project/${encodeURIComponent(projectId)}/${STEP_PATHS[step] || STEP_PATHS.script}`;
  }
  if (key === 'project') return '/workspace/project';
  if (key === 'canvas') return '/workspace/canvas';
  if (key === 'canvas-detail' && canvasId) return `/workspace/canvas/${encodeURIComponent(canvasId)}`;
  if (key === 'create') return '/workspace/create';
  if (key === 'assets') return '/workspace/assets';
  return '/';
}

function updateWorkspaceUrl(route, { replace = false } = {}) {
  const nextPath = workspacePath(route);
  if (route.step === 'edit' && window.location.pathname.replace(/\/+$/, '') === `${nextPath}/editor`) return;
  if (window.location.pathname === nextPath) return;
  window.history[replace ? 'replaceState' : 'pushState']({}, '', nextPath);
}

function getSubjectExtractionTaskKey(projectId, ownerId) {
  return `${SUBJECT_EXTRACTION_TASK_KEY_PREFIX}${ownerId ? `${encodeURIComponent(ownerId)}:` : ''}${projectId}`;
}

function readPendingSubjectExtraction(projectId, ownerId) {
  if (!projectId || !ownerId) return null;
  try {
    const raw = localStorage.getItem(getSubjectExtractionTaskKey(projectId, ownerId));
    if (raw) {
      const saved = JSON.parse(raw);
      if (!saved || saved.ownerId !== ownerId || saved.projectId !== projectId
        || (!['failed', 'unknown', 'submitting'].includes(saved.status)
          && (!saved.taskId || !['publish', 'subject', 'results'].includes(saved.phase)))) {
        return { status: 'unknown', error: '抽取记录不完整，请先确认原任务状态，暂不重复提交' };
      }
      return saved;
    }
    const legacy = localStorage.getItem(getSubjectExtractionTaskKey(projectId));
    return legacy ? { status: 'unknown', error: '发现归属不明的历史抽取记录，请先确认原任务状态，暂不重复提交' } : null;
  } catch {
    return { status: 'unknown', error: '无法读取抽取记录，请先确认原任务状态，暂不重复提交' };
  }
}

function writePendingSubjectExtraction(projectId, ownerId, value) {
  if (!projectId || !ownerId || !value) return;
  localStorage.setItem(getSubjectExtractionTaskKey(projectId, ownerId), JSON.stringify({ ...value, ownerId, projectId }));
}

function clearPendingSubjectExtraction(projectId, ownerId) {
  if (!projectId || !ownerId) return;
  localStorage.removeItem(getSubjectExtractionTaskKey(projectId, ownerId));
}

function readUnlockedSteps(projectId) {
  if (!projectId) return new Set();
  try {
    const raw = localStorage.getItem(`miioo_unlocked_steps_${projectId}`);
    const value = raw ? JSON.parse(raw) : [];
    return new Set((Array.isArray(value) ? value : []).filter(step => step !== 'edit'));
  } catch {
    localStorage.removeItem(`miioo_unlocked_steps_${projectId}`);
    return new Set();
  }
}

export default function Home() {
  const [enqueueProjectSave] = useState(createProjectSaveQueue);
  const initialRoute = readWorkspaceRoute();
  const [projectRouteRestore] = useState(() => createProjectRouteRestore(
    initialRoute, localStorage, getAuthSessionGeneration(), getAuthSessionUserId(),
  ));
  const routeSyncReadyRef = useRef(false);
  const projectDetailVersion = useRef(0);
  const projectDetailOwner = useRef(null);
  const scriptEditVersion = useRef(0);
  const episodeEditPending = useRef(new Set());
  const [projectRead, setProjectRead] = useState(null);
  const [episodesReadProjectId, setEpisodesReadProjectId] = useState(null);
  const [confirmedEditingEpisodes, setConfirmedEditingEpisodes] = useState([]);
  const [isLoadingProject, setIsLoadingProject] = useState(false);
  const cancelProjectRead = useCallback(() => {
    projectDetailVersion.current++;
    projectDetailOwner.current = null;
    setEpisodesReadProjectId(null);
    setConfirmedEditingEpisodes([]);
    setProjectRead(null);
    setIsLoadingProject(false);
  }, []);
  useEffect(() => () => {
    projectDetailVersion.current++;
    projectDetailOwner.current = null;
  }, []);
  const [homeCreationRequest, setHomeCreationRequest] = useState(null);
  const [activeKey, setActiveKeyState] = useState(() => {
    if (initialRoute.key !== 'home') return initialRoute.key;
    // 只有明确保存了非 home 的 activeKey 才恢复，否则默认 home
    const savedKey = localStorage.getItem('miioo_active_key');
    return ['project', 'canvas', 'create', 'assets'].includes(savedKey) ? savedKey : 'home';
  });
  const [guestExample, setGuestExample] = useState(null);
  const setActiveKey = useCallback((key) => {
    projectRouteRestore.cancel();
    cancelProjectRead();
    setGuestExample(null);
    setActiveKeyState(key);
  }, [projectRouteRestore, cancelProjectRead]);
  const [assetsEntry, setAssetsEntry] = useState(() => {
    const query = new URLSearchParams(window.location.search);
    const module = initialRoute.key === 'assets' ? (query.get('module') || 'history') : 'history';
    return { module, seedanceTab: module === 'seedance' && query.get('seedanceTab') === 'real' ? 'real' : 'virtual' };
  });
  const [bottomActiveKey, setBottomActiveKey] = useState(null);
  const [loginOpen, setLoginOpen] = useState(() => (
    new URLSearchParams(window.location.search).get('login') === '1' && !getToken()
  ));
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('login')) return;
    url.searchParams.delete('login');
    window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
  }, []);
  const [apiConfigOpen, setApiConfigOpen] = useState(false);
  const [noModelNoticeOpen, setNoModelNoticeOpen] = useState(false);
  const [notificationCenterOpen, setNotificationCenterOpen] = useState(false);
  // 检查登录凭证，退出登录后显示未登录状态
  const [isLoggedIn, setIsLoggedIn] = useState(getToken());
  const [authSettled, setAuthSettled] = useState(getToken());
  const previewHistory = useRef(false);
  function openGuestExample(card) {
    if (!isLoggedIn && !previewHistory.current) {
      window.history.pushState({ guestSlot: card.slot }, '', window.location.href);
      previewHistory.current = true;
    }
    setGuestExample(card);
  }
  function closeGuestExample() {
    if (previewHistory.current && window.history.state?.guestSlot) window.history.back();
    else setGuestExample(null);
  }
  const [apiConfigured, setApiConfigured] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [watermarkSettingsOpen, setWatermarkSettingsOpen] = useState(false);
  const [projects, setProjects] = useState([]);
  const [canvasRouteId, setCanvasRouteId] = useState(initialRoute.canvasId || null);
  const canvasProjects = useCanvasProjects({
    context: canvasRouteId || activeKey,
    active: activeKey === 'canvas', isLoggedIn,
    onLogin: () => setLoginOpen(true),
    onOpen: (id) => {
      setCanvasRouteId(id);
      setActiveKey('canvas-detail');
      updateWorkspaceUrl({ key: 'canvas-detail', canvasId: id });
    },
  });
  const [activeProject, setActiveProject] = useState(null);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [projectsError, setProjectsError] = useState('');
  const projectListVersion = useRef(0);
  const [projectListSession, setProjectListSession] = useState(null);
  const readProjects = useCallback(async () => {
    const version = ++projectListVersion.current;
    const session = getAuthSessionGeneration();
    const isCurrent = () => version === projectListVersion.current && session === getAuthSessionGeneration();
    if (!getToken()) return null;
    setProjectsLoaded(false);
    setProjectsError('');
    try {
      const normalized = normalizeProjectList(await apiGetProjects());
      if (!isCurrent()) return null;
      setProjects(normalized.filter((project) => project.project_type !== 'canvas'));
      setProjectListSession(session);
      return normalized;
    } catch {
      if (isCurrent()) setProjectsError('项目列表读取失败，请重试');
      return null;
    } finally {
      if (isCurrent()) setProjectsLoaded(true);
    }
  }, []);
  useEffect(() => () => { projectListVersion.current++; }, []);
  const [activeStep, setActiveStep] = useState(initialRoute.step || 'script'); // loadProjectDetails 会按项目恢复正确步骤
  const [subjectInitialTab, setSubjectInitialTab] = useState('char');
  const [sharedChars, setSharedChars] = useState(null);
  const [sharedScenes, setSharedScenes] = useState(null);
  const [sharedProps, setSharedProps] = useState(null);
  // Tracks which non-alwaysEnabled steps have ever had content — once unlocked, stays unlocked
  const [unlockedSteps, setUnlockedSteps] = useState(new Set());
  const [subjectRead, setSubjectRead] = useState({ loading: false, error: false });
  const subjectRequestVersion = useRef(0);
  const subjectInFlight = useRef(false);
  // 详情、删除和抽取结果共用一个全量列表。新读替换旧读，失败时保留上次成功的卡片。
  const refreshSubjects = useCallback(async (projectId, session, requirePublished = false) => {
    const ownsProject = () => getAuthSessionGeneration() === session && Boolean(getToken())
      && projectDetailOwner.current?.id === projectId && projectDetailOwner.current?.session === session;
    if (!ownsProject()) return;
    const version = ++subjectRequestVersion.current;
    const current = () => subjectRequestVersion.current === version && ownsProject();
    subjectInFlight.current = true;
    setSubjectRead({ loading: true, error: false });
    try {
      const items = await apiGetSubjects(projectId);
      if (!current()) return;
      if (requirePublished && items.length === 0) {
        throw new Error('主体抽取任务已完成，但暂未读取到主体数据，请稍后重试');
      }
      const groups = groupSubjects(items);
      setSharedChars(groups.chars);
      setSharedScenes(groups.scenes);
      setSharedProps(groups.props);
      if (items.length > 0) setUnlockedSteps(prev => new Set([...prev, 'subject']));
      setSubjectRead({ loading: false, error: false });
      return true;
    } catch (error) {
      if (!current()) return;
      setSubjectRead({ loading: false, error: true });
      throw error;
    } finally {
      if (subjectRequestVersion.current === version) subjectInFlight.current = false;
    }
  }, []);
  const retrySubjects = () => {
    if (subjectInFlight.current || !activeProject?.id) return;
    return refreshSubjects(activeProject.id, getAuthSessionGeneration())
      .catch(error => console.error('重试主体列表失败', error));
  };
  const [extractErrorByProject, setExtractErrorByProject] = useState({});
  const [subjectExtractionByProject, setSubjectExtractionByProject] = useState({});
  const [subjectExtractionStatusByProject, setSubjectExtractionStatusByProject] = useState({});
  const [generateError, setGenerateError] = useState(null);
  const [generateErrorProjectId, setGenerateErrorProjectId] = useState(null);
  const [isGeneratingStoryboards, setIsGeneratingStoryboards] = useState(false);
  const [completedEpisodesCount, setCompletedEpisodesCount] = useState(0);
  const [storyboardStatusMessage, setStoryboardStatusMessage] = useState('');
  const generatingStoryboardsRef = useRef(false); // 同步锁，防止并发调用
  const extractingSubjectsRef = useRef({}); // 按项目保存运行会话，旧会话不能释放新锁
  const extractionMountedRef = useRef(true);
  useEffect(() => {
    extractionMountedRef.current = true;
    return () => { extractionMountedRef.current = false; };
  }, []);
  const [scriptEpisodes, setScriptEpisodes] = useState([]);
  const [scriptPhase, setScriptPhase] = useState('initial');
  const [scriptHasStarted, setScriptHasStarted] = useState(false);
  const [scriptContent, setScriptContent] = useState('');
  const handleScriptContentChange = useCallback((value) => {
    scriptEditVersion.current++;
    setScriptContent(value);
  }, []);
  const handleScriptEpisodesChange = useCallback((value) => {
    scriptEditVersion.current++;
    setScriptEpisodes(value);
  }, []);
  const [scriptDraftContent, setScriptDraftContent] = useState('');
  const [episodeStatuses, setEpisodeStatuses] = useState({});
  const [editEntry, setEditEntry] = useState(null);
  const [storyboardReload, setStoryboardReload] = useState(0);
  const [storyboardInitialEpisodeIndex, setStoryboardInitialEpisodeIndex] = useState(null);
  const [currentUser, setCurrentUser] = useState({});
  const homeRecentProjects = useHomeRecentProjects({ active: activeKey === 'home' && !canvasRouteId, ownerId: isLoggedIn ? currentUser.id : null });
  useLayoutEffect(() => {
    useCreationStore.getState().setAccount(isLoggedIn ? currentUser.id : null);
  }, [isLoggedIn, currentUser.id]);
  useEffect(() => {
    if (isLoggedIn && currentUser.id) recoverVideoEdits(currentUser.id);
    else useVideoEditStore.setState({ ownerId: null });
  }, [isLoggedIn, currentUser.id]);
  const [storageUsage, setStorageUsage] = useState(null);
  const [storageError, setStorageError] = useState('');
  const storageRead = useRef(0);
  const [storageReminder, setStorageReminder] = useState(null);
  const acknowledgedStorageReminderRef = useRef(null);
  const [forceExtract, setForceExtract] = useState(false);
  const [, setNotifications] = useState([]);

  // 同步跟踪当前项目 ID
  useEffect(() => {
    currentProjectIdRef.current = activeProject?.id || null;
  }, [activeProject?.id]);
  const currentProjectIdRef = useRef(null);  // 同步跟踪当前项目
  const activeProjectIdForExtraction = activeProject?.id;
  const activeProjectNameForExtraction = activeProject?.name;
  const extractionOwnerId = isLoggedIn ? currentUser.id : null;
  const captureStoryboardScope = useStoryboardGenerationScope(extractionOwnerId, activeProject?.id, 'project');
  useLayoutEffect(() => {
    generatingStoryboardsRef.current = false;
    const frame = requestAnimationFrame(() => {
      if (generatingStoryboardsRef.current) return;
      setIsGeneratingStoryboards(false);
      setGenerateError(null);
      setGenerateErrorProjectId(null);
      setStoryboardStatusMessage('');
    });
    return () => cancelAnimationFrame(frame);
  }, [activeProject?.id, extractionOwnerId]);
  const activePendingExtraction = readPendingSubjectExtraction(activeProject?.id, extractionOwnerId);
  const activeExtractError = extractErrorByProject[activeProject?.id] || null;
  const hasPendingExtractionFailure = activePendingExtraction?.status === 'failed' || Boolean(activeExtractError);
  const resumeExtraction = !activePendingExtraction?.status && Boolean(activePendingExtraction?.taskId);
  const isExtractingSubjects = subjectExtractionByProject[activeProject?.id] === getAuthSessionGeneration() || resumeExtraction;
  const activeSubjectExtractionStatusMessage = subjectExtractionStatusByProject[activeProject?.id] || '';

  const showToast = useCallback((msg, type = 'warning', options) => {
    showGlobalToast(msg, type, options);
  }, []);

  const refreshStorageUsage = useCallback(async () => {
    if (!getToken()) return null;
    const generation = getAuthSessionGeneration();
    const read = ++storageRead.current;
    try {
      const usage = await apiGetStorageUsage();
      if (generation !== getAuthSessionGeneration() || read !== storageRead.current) return null;
      setStorageError('');
      setStorageUsage(usage);
      return usage;
    } catch {
      if (generation === getAuthSessionGeneration() && read === storageRead.current) setStorageError('用量读取失败');
      return null;
    }
  }, []);

  useEffect(() => {
    if (!isLoggedIn || !currentUser.id) return;
    let timer;
    const unsubscribe = subscribeAssetChanges(() => {
      clearTimeout(timer);
      timer = setTimeout(refreshStorageUsage, 150);
    });
    return () => { clearTimeout(timer); unsubscribe(); };
  }, [isLoggedIn, currentUser.id, refreshStorageUsage]);

  const getStorageReminderType = useCallback((usage) => {
    if (!usage) return null;
    if (usage.status === 'full') return 'full';
    if (usage.status === 'warning') return 'threshold';
    return null;
  }, []);

  const closeStorageReminder = useCallback(async () => {
    setStorageReminder(null);
  }, []);

  const manageStorageAssets = useCallback(() => {
    setStorageReminder(null);
    setActiveKey('assets');
    setActiveProject(null);
    localStorage.removeItem('miioo_active_project_id');
    localStorage.removeItem('miioo_active_step');
    localStorage.removeItem('miioo_active_key');
  }, [setActiveKey]);

  useEffect(() => {
    const type = getStorageReminderType(storageUsage);
    const version = storageUsage?.reminderVersion;
    if (!type || !storageUsage?.thresholdReminderPending || !version || acknowledgedStorageReminderRef.current === version) return;
    setStorageReminder(type);
    acknowledgedStorageReminderRef.current = version;
    apiAcknowledgeStorageReminder(version).catch(() => {
      acknowledgedStorageReminderRef.current = null;
    });
  }, [getStorageReminderType, storageUsage]);

  useEffect(() => {
    const handleStorageWrite = async () => {
      await refreshStorageUsage();
      // 提醒由服务端版本和 pending 标记统一控制，写入回调只刷新计量。
    };
    window.addEventListener('storage:write-success', handleStorageWrite);
    return () => window.removeEventListener('storage:write-success', handleStorageWrite);
  }, [refreshStorageUsage]);

  // 统一的退出登录处理函数
  const handleLogout = async () => {
    projectRouteRestore.cancel();
    cancelProjectRead();
    try {
      // 调用后端退出登录接口
      await apiLogout();
    } catch (error) {
      showGlobalToast(error.message || '退出失败，请重试', 'error');
      return;
    }

    // 清除登录凭证
    clearTokens();
    await clearCreationDrafts();

    // 只清除当前会话状态，保留项目数据和解锁状态供下次登录使用
    localStorage.removeItem('miioo_active_project_id');
    localStorage.removeItem('miioo_active_step');
    localStorage.removeItem('miioo_active_key');

    // 强制刷新页面并跳转到首页
    // 使用 location.replace 而不是 location.href，确保不会留在历史记录中
    window.location.replace('/');
  };

  // 监听项目切换并保存 ID（仅在有→无切换时清除，初始化/null→null 不操作）
  const prevProjectIdRef = useRef();
  useEffect(() => {
    const prevId = prevProjectIdRef.current;
    const currentId = activeProject?.id;
    if (currentId) {
      localStorage.setItem('miioo_active_project_id', currentId);
    } else if (prevId) {
      // 之前有项目，现在没了 → 用户主动退出项目
      localStorage.removeItem('miioo_active_project_id');
    }
    // 初始化时 prevId=undefined, currentId=undefined → 什么都不做
    prevProjectIdRef.current = currentId;
  }, [activeProject?.id]);

  // 监听步骤切换并保存（按项目 ID 单独存储，避免不同项目间互相污染）
  useEffect(() => {
    if (activeProject?.id) {
      localStorage.setItem(`miioo_active_step_${activeProject.id}`, activeStep);
    }
  }, [activeStep, activeProject?.id]);

  // 监听 activeKey 变化并保存
  useEffect(() => {
    if (activeKey !== 'home' && activeKey !== 'canvas-detail') {
      localStorage.setItem('miioo_active_key', activeKey);
    } else {
      // 回到首页时清除缓存，确保刷新不会跳转
      localStorage.removeItem('miioo_active_key');
    }
  }, [activeKey]);

  // 监听解锁状态变化并保存（按项目 ID）
  useEffect(() => {
    if (activeProject?.id && unlockedSteps.size > 0) {
      const key = `miioo_unlocked_steps_${activeProject.id}`;
      localStorage.setItem(key, JSON.stringify([...unlockedSteps]));
    }
  }, [unlockedSteps, activeProject?.id]);

  // 统一的项目数据加载函数
  const loadProjectDetails = async (projectId, requestedStep = null) => {
    projectRouteRestore.cancel();
    subjectRequestVersion.current++;
    subjectInFlight.current = false;
    const version = ++projectDetailVersion.current;
    const session = getAuthSessionGeneration();
    const isCurrent = () => version === projectDetailVersion.current && session === getAuthSessionGeneration();
    const scriptVersion = scriptEditVersion.current;
    const sameProject = projectDetailOwner.current?.id === projectId && projectDetailOwner.current?.session === session;
    projectDetailOwner.current = { id: projectId, session };
    setProjectRead({ projectId, requestedStep, loading: true, error: '' });
    setEpisodesReadProjectId(null);
    setConfirmedEditingEpisodes([]);
    setIsLoadingProject(!sameProject);
    if (!sameProject) setSubjectRead({ loading: true, error: false });
    // 每次进入项目时主动失效 episodes 和 overview 缓存，确保拿到后端最新数据
    invalidate(K.episodes(projectId));
    invalidate(K.projectOverview(projectId));
    try {
      // 0. 切换项目前先清空旧项目所有数据状态，避免闪现旧数据
      if (!sameProject) {
      setActiveProject(null);
      setActiveStep(requestedStep || 'script');
      setStoryboardInitialEpisodeIndex(null);
      setScriptContent('');
      setScriptEpisodes([]);
      setScriptPhase('initial');
      setScriptHasStarted(false);
      setForceExtract(false);
      setSharedChars([]);
      setSharedScenes([]);
      setSharedProps([]);
      setEpisodeStatuses({});
      setUnlockedSteps(new Set());
      setExtractErrorByProject((prev) => {
        const next = { ...prev };
        delete next[projectId];
        return next;
      });
      if (generateErrorProjectId !== projectId) {
        setGenerateError(null);
        setGenerateErrorProjectId(null);
      }
      setSubjectInitialTab('char');
      }

      // ── 缓存快速路径：如果核心数据都有缓存，立即填充并关掉 loading ──────────
      const cachedProject = peekCache(K.project(projectId), MEDIUM.CONTENT);
      const cachedEpisodes = peekCache(K.episodes(projectId), MEDIUM.CONTENT);
      const cachedScript = peekCache(K.script(projectId), MEDIUM.CONTENT);
      if (!sameProject && cachedProject && cachedEpisodes) {
        // 从缓存填充状态，立即关掉 loading → StoryboardPage 秒挂载
        setActiveProject(cachedProject);
        setScriptEpisodes(cachedEpisodes);
        if (cachedScript) {
          const scriptContent = cachedScript.script?.content || cachedScript.content || '';
          setScriptContent(scriptContent);
          setScriptPhase(scriptContent ? 'view' : 'initial');
          setScriptHasStarted(!!scriptContent);
        }
        // 恢复步骤
        const savedStep = requestedStep || localStorage.getItem(`miioo_active_step_${projectId}`);
        setActiveStep(savedStep || 'script');
        const cachedUnlockedSteps = readUnlockedSteps(projectId);
        setUnlockedSteps(cachedUnlockedSteps);
        // 立即关掉 loading，让 StoryboardPage 先渲染缓存数据
        setIsLoadingProject(false);
        // 后台继续刷新（不阻塞 UI）
      }
      // ── 结束缓存快速路径 ────────────────────────────────────────────────────
      // 1. 加载项目基本信息
      const projectData = await apiGetProject(projectId);
      if (!isCurrent()) return;
      setActiveProject(projectData);

      // 2. 恢复步骤解锁状态（从 localStorage，按项目 ID）
      const restoredUnlockedSteps = readUnlockedSteps(projectId);
      setUnlockedSteps(restoredUnlockedSteps);

      // 恢复当前步骤（按项目 ID，新项目默认回到 script）
      // 注意：不使用全局 miioo_active_step，避免不同项目间互相污染
      const savedStep = requestedStep || localStorage.getItem(`miioo_active_step_${projectId}`);
      setActiveStep(savedStep || 'script');

      // 3. 并行加载所有数据
      const [scriptData, subjectsLoaded, episodesData, overviewData] = await Promise.all([
        apiGetScriptWorkspace(projectId).catch(err => {
          console.error('加载剧本数据失败:', err);
          return null;
        }),
        refreshSubjects(projectId, session).catch(error => {
          console.error('加载主体列表失败', error);
          return false;
        }),
        apiGetEpisodes(projectId).catch(() => null),
        apiGetProjectOverview(projectId).catch(() => null),
      ]);
      if (!isCurrent()) return;
      if (!scriptData || !episodesData || !overviewData || subjectsLoaded === false) {
        setProjectRead({ projectId, requestedStep, loading: false, error: '部分项目数据读取失败，已保留读取成功或已有的内容，请重试' });
      }

      // 列表或封面签名失败时，已有主体的项目仍可进入主体页重试。
      if (subjectsLoaded === false && overviewData?.media.subjects.length) {
        setUnlockedSteps(prev => new Set([...prev, 'subject']));
      }
      // 4. 更新状态
      const scriptUnchanged = scriptVersion === scriptEditVersion.current;
      if (scriptData && scriptUnchanged) {
      const scriptContent = scriptData.script?.content || scriptData.content || '';
      setScriptContent(scriptContent);
      setScriptPhase(scriptContent ? 'view' : 'initial');
      setScriptHasStarted(!!scriptContent);
      }
      if (episodesData) {
        // 剧本结构恢复或编辑不能阻止服务器进度确认，也不能覆盖剪辑访问依据。
        setConfirmedEditingEpisodes(episodesData);
        setEpisodesReadProjectId(projectId);
        if (scriptUnchanged) setScriptEpisodes(episodesData);
      }

      // 从后端数据中提取剧集状态，纯转换交给适配工具。
      const statusMap = overviewData && episodesData ? buildEpisodeStatusMap(overviewData, episodesData) : {};
      if (Object.keys(statusMap).length > 0) setEpisodeStatuses(statusMap);

      // 5. 加载分镜数据（需要剧集 ID）并用最新 episodesData 的 ID 写入缓存
      if (Array.isArray(episodesData) && episodesData.length > 0) {
        // 首页只需要判断是否存在分镜来解锁步骤，不需要预加载整集生成参数。
        // 分镜页进入后再按分页请求当前集数据，避免首页一次写入最多 200 条完整分镜。
        const storyboardsData = await apiGetStoryboards(projectId, {
          episode_id: episodesData[0].id,
          limit: 10,
          include_gen_params: false,
        }).catch((error) => {
          console.warn('[Home] 预加载分镜失败，继续打开项目页面:', error);
          return null;
        });
        if (!isCurrent()) return;
        if (!storyboardsData) setProjectRead({ projectId, requestedStep, loading: false, error: '分镜步骤状态读取失败，请重试' });

        // 根据分镜数据判断是否解锁分镜步骤
        if (storyboardsData?.length > 0) {
          setUnlockedSteps(prev => new Set([...prev, 'storyboard']));
        }
      }

    } catch (error) {
      if (!isCurrent()) return;
      console.error('加载项目详情失败:', error);
      setProjectRead({ projectId, requestedStep, loading: false, error: '项目详情读取失败，请重试' });
    } finally {
      if (isCurrent()) {
        setIsLoadingProject(false);
        setProjectRead((prev) => prev ? { ...prev, loading: false } : prev);
      }
    }
  };

  // 首次读取与失败重试均可恢复；主动导航、打开项目或退出会取消目标。
  useEffect(() => {
    if (!projectsLoaded || projectsError || !getToken() || projectListSession !== getAuthSessionGeneration()) return;
    // 等当前列表提交完成再消费恢复目标；卸载、切换账号或列表刷新时放弃旧回调。
    let disposed = false;
    queueMicrotask(() => {
      if (disposed || projectListSession !== getAuthSessionGeneration() || !getToken()) return;
      const target = projectRouteRestore.consume(projects, getAuthSessionGeneration());
      if (!target) return;
      if (target.exists) {
        void loadProjectDetails(target.projectId, target.step);
      } else {
        localStorage.removeItem('miioo_active_project_id');
        localStorage.removeItem('miioo_active_step');
        localStorage.removeItem('miioo_active_key');
      }
    });
    return () => { disposed = true; };
    // 只由列表读取状态驱动；目标在调用详情前消费，避免详情状态更新重复恢复。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projects, projectsLoaded, projectsError, projectRouteRestore, projectListSession]);

  // 工作台采用轻量 History 路由，保留现有页面状态和登录边界。
  useEffect(() => {
    const handlePopState = () => {
      if (previewHistory.current) {
        previewHistory.current = false;
        setGuestExample(null);
        return;
      }
      const route = readWorkspaceRoute();
      if (route.key === 'assets' && new URLSearchParams(window.location.search).get('module') === 'creative') {
        setAssetsEntry({ module: 'history', seedanceTab: 'virtual', requestId: Date.now() });
      }
      setActiveKey(route.key);
      if (route.key === 'project' && route.projectId) {
        setActiveProject(null);
        setActiveStep(route.step || 'script');
        loadProjectDetails(route.projectId, route.step || 'script');
        return;
      }
      if (route.key === 'canvas-detail') {
        setCanvasRouteId(route.canvasId || null);
        return;
      }
      setCanvasRouteId(null);
      setActiveProject(null);
      if (route.key !== 'project') setActiveStep('script');
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
    // loadProjectDetails intentionally uses the current page closure and is not recreated for route events.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!routeSyncReadyRef.current) {
      routeSyncReadyRef.current = true;
      return;
    }
    if (canvasRouteId) {
      const currentRoute = readWorkspaceRoute();
      if (currentRoute.key !== 'canvas-detail' || currentRoute.canvasId !== canvasRouteId) {
        updateWorkspaceUrl({ key: 'canvas-detail', canvasId: canvasRouteId });
      }
      return;
    }
    if (activeKey === 'canvas-detail') return;
    if (activeKey === 'project') {
      // 项目详情正在异步恢复时，保留地址栏中已经解析出的详情 URL，
      // 避免 activeProject 尚未到达时先被改写成项目列表地址。
      const currentRoute = readWorkspaceRoute();
      if (!activeProject?.id && currentRoute.key === 'project' && currentRoute.projectId) return;
      if (activeProject?.id) {
        updateWorkspaceUrl({ key: activeKey, projectId: activeProject.id, step: activeStep });
      } else {
        updateWorkspaceUrl({ key: activeKey });
      }
      return;
    }
    updateWorkspaceUrl({ key: activeKey });
  }, [activeKey, activeProject?.id, activeStep, canvasRouteId]);

  const authReadVersion = useRef(0);
  useEffect(() => () => { authReadVersion.current++; }, []);
  const restoreAuth = useCallback(async ({ retry = true } = {}) => {
    const version = ++authReadVersion.current;
    try {
      let user;
      for (let attempt = 0; attempt < (retry ? 3 : 1); attempt++) {
        try { user = await apiGetCurrentUser(); break; }
        catch (error) {
          if (!(error?.isNetworkError || error?.status >= 500) || attempt === (retry ? 2 : 0)) throw error;
          await new Promise(resolve => setTimeout(resolve, 1500 * (attempt + 1)));
        }
      }
      if (version !== authReadVersion.current || (user && user.id !== getAuthSessionUserId())) return;
      if (!user) {
        setIsLoggedIn(false); setCurrentUser({}); setProjects([]); setProjectsLoaded(true); setProjectListSession(null);
        return;
      }
      // Cookie 会话恢复会推进代次；项目列表读取前先让待恢复路由跟随已确认的新会话。
      projectRouteRestore.adoptSession(getAuthSessionGeneration(), getAuthSessionUserId());
      setIsLoggedIn(true);
      setCurrentUser({ ...user, avatar_url: normalizeImageUrl(user.avatar_url) ?? '' });
      refreshStorageUsage();
      void readProjects();
      const ownerGeneration = getAuthSessionGeneration();
      apiGetNotifications().then(data => { if (ownerGeneration === getAuthSessionGeneration()) setNotifications(data); }).catch(() => {});
      apiListProviders().then(data => {
        if (ownerGeneration === getAuthSessionGeneration() && (Array.isArray(data) ? data : data?.providers || []).length) setApiConfigured(true);
      }).catch(() => {});
    } catch (error) {
      if (version !== authReadVersion.current || error.name === 'AbortError') return;
      if (error?.isNetworkError || error?.status >= 500) {
        setProjectsError('暂时无法验证登录状态，请重试读取项目'); setProjectsLoaded(true); return;
      }
      setIsLoggedIn(false); setCurrentUser({}); setProjects([]); setProjectsLoaded(true);
    } finally {
      if (version === authReadVersion.current) setAuthSettled(true);
    }
  }, [projectRouteRestore, readProjects, refreshStorageUsage]);

  useEffect(() => {
    Promise.resolve().then(() => restoreAuth());
  }, [restoreAuth]);
  useEffect(() => {
    const handleSessionChange = () => {
      if (!getToken()) {
        authReadVersion.current++;
        cancelProjectRead(); projectListVersion.current++;
        setCurrentUser({}); setIsLoggedIn(false); setProjects([]); setActiveProject(null);
        setSharedChars([]); setSharedScenes([]); setSharedProps([]); setApiConfigured(false);
        setStorageUsage(null); setNotifications([]); setProfileOpen(false); setApiConfigOpen(false);
      }
      void restoreAuth();
    };
    window.addEventListener('auth:shared-cookie-changed', handleSessionChange);
    return () => {
      window.removeEventListener('auth:shared-cookie-changed', handleSessionChange);
    };
  }, [restoreAuth, cancelProjectRead]);

  // 订阅项目列表后台更新
  useEffect(() => {
    if (projectListSession !== getAuthSessionGeneration()) return;
    const unsubscribe = subscribe(K.projects(), (data) => {
      if (!getToken() || projectListSession !== getAuthSessionGeneration()) return;
      if (Array.isArray(data)) {
        const normalized = normalizeProjectList(data);
        setProjects(normalized.filter((project) => project.project_type !== 'canvas'));
      }
    });
    return unsubscribe;
  }, [projectListSession]);

  // 订阅主体缓存更新 —— 当 SubjectPage 修改主体（如更换定稿图）后，分镜页面自动同步最新参考图
  useEffect(() => {
    if (!activeProject?.id) return;
    const pid = activeProject.id;
    const session = getAuthSessionGeneration();
    const unsubs = ['character', 'scene', 'prop'].map(type => subscribe(K.subjects(pid, type), () => {
      refreshSubjects(pid, session).catch(error => console.error('刷新主体列表失败', error));
    }));
    return () => unsubs.forEach(fn => fn());
  }, [activeProject?.id, refreshSubjects]);

  useEffect(() => {
    const handleForceLogout = () => {
      projectRouteRestore.cancel();
      cancelProjectRead();
      projectListVersion.current++;
      setActiveProject(null);
      setSharedChars([]);
      setSharedScenes([]);
      setSharedProps([]);
      setProjects([]);
      setProjectsError('');
      setProjectsLoaded(true);
      void clearCreationDrafts();
      setIsLoggedIn(false);
      setApiConfigured(false);
      setApiConfigOpen(false);
      setNoModelNoticeOpen(false);
      setLoginOpen(true);
    };

    const handleProjectAssetsDeleted = (event) => {
      const projectId = event?.detail?.projectId;
      if (!projectId || projectId !== activeProject?.id) return;

      // 删除返回前若已切回分镜，重建页面以丢弃旧请求和旧镜头。
      if (event.detail.subjectId) setStoryboardReload(value => value + 1);

      refreshSubjects(projectId, getAuthSessionGeneration())
        .catch(error => console.error('资产删除后刷新主体数据失败', error));
    };

    window.addEventListener('auth:logout', handleForceLogout);
    window.addEventListener('project-assets:deleted', handleProjectAssetsDeleted);
    return () => {
      window.removeEventListener('auth:logout', handleForceLogout);
      window.removeEventListener('project-assets:deleted', handleProjectAssetsDeleted);
    };
  }, [activeProject?.id, projectRouteRestore, cancelProjectRead, refreshSubjects]);

  const handleUnlockStep = (stepKey) => {
    if (stepKey === 'edit') return;
    setUnlockedSteps((prev) => {
      if (prev.has(stepKey)) return prev;
      const next = new Set(prev);
      next.add(stepKey);
      return next;
    });
  };

  const editingEpisodes = episodesReadProjectId && episodesReadProjectId === activeProject?.id ? confirmedEditingEpisodes : [];
  const effectiveUnlockedSteps = resolveEpisodeSteps(unlockedSteps, editingEpisodes);
  const displayEpisodeStatuses = useMemo(() => buildEpisodeStatusMap({
    episode_progress: scriptEpisodes.map((episode, index) => ({
      episode_id: episode.id,
      storyboard_count: ['storyboarded', 'generated', 'edited'].includes(episodeStatuses[index]) ? 1 : 0,
    })),
  }, scriptEpisodes), [episodeStatuses, scriptEpisodes]);

  const handleStartEpisodeEdit = async (episodeId) => {
    const projectId = activeProject?.id;
    const session = getAuthSessionGeneration();
    const version = projectDetailVersion.current;
    const isCurrent = () => session === getAuthSessionGeneration() && version === projectDetailVersion.current
      && projectDetailOwner.current?.id === projectId;
    const requestKey = String(projectId) + ':' + String(episodeId);
    if (episodeEditPending.current.has(requestKey)) return;
    episodeEditPending.current.add(requestKey);
    try {
      const updated = await apiStartEpisodeEditing(projectId, episodeId);
      if (!isCurrent()) return;
      setScriptEpisodes(previous => previous.map(episode => String(episode.id) === String(updated.id) ? { ...episode, ...updated } : episode));
      setConfirmedEditingEpisodes(previous => previous.some(episode => String(episode.id) === String(updated.id))
        ? previous.map(episode => String(episode.id) === String(updated.id) ? { ...episode, ...updated } : episode)
        : [...previous, updated]);
      setEpisodesReadProjectId(projectId);
      const { draft, skipped } = await prepareOnlineEditing(projectId, episodeId);
      if (!isCurrent()) return;
      const query = new URLSearchParams({ episode_id: episodeId });
      if (draft?.id) query.set('comp_id', draft.id);
      window.history.pushState({}, '', '/project/' + encodeURIComponent(projectId) + '/edit' + (draft?.id ? '/editor' : '') + '?' + query);
      setEditEntry({ projectId, episodeId });
      setActiveStep('edit');
      if (skipped) showToast('部分定稿视频缺少有效资产或时长，未自动加入轨道', 'warning');
    } finally {
      episodeEditPending.current.delete(requestKey);
    }
  };

  // 提取主体回调（由 SubjectPage 在挂载时调用）：发布结构、提交主体抽取并轮询任务
  const handleExtractSubjects = useCallback(async () => {
    const projectId = activeProjectIdForExtraction;
    const extractionSession = getAuthSessionGeneration();
    const ownerId = extractionOwnerId;
    if (!projectId || !ownerId || !getToken()) return;
    if (extractingSubjectsRef.current[projectId]?.session === extractionSession) return;
    const run = { session: extractionSession };
    extractingSubjectsRef.current[projectId] = run;
    const isCurrent = () => extractionMountedRef.current && getAuthSessionGeneration() === extractionSession
      && Boolean(getToken()) && extractingSubjectsRef.current[projectId] === run;
    const isActiveProject = () => currentProjectIdRef.current === projectId
      && projectDetailOwner.current?.id === projectId && projectDetailOwner.current.session === extractionSession;
    const assertCurrent = () => { if (!isCurrent()) throw new Error('抽取会话已结束'); };
    const savePending = (value) => {
      assertCurrent();
      writePendingSubjectExtraction(projectId, ownerId, value);
    };
    setSubjectExtractionByProject((prev) => ({ ...prev, [projectId]: extractionSession }));
    const projectName = activeProjectNameForExtraction || projectId;
    setExtractErrorByProject((prev) => {
      const next = { ...prev };
      delete next[projectId];
      return next;
    });
    try {
      const storedPendingExtraction = readPendingSubjectExtraction(projectId, ownerId);
      if (['unknown', 'submitting'].includes(storedPendingExtraction?.status)) {
        throw new Error(storedPendingExtraction.error || '提交结果待确认，请先确认原任务状态，暂不重复提交');
      }
      const pendingExtraction = storedPendingExtraction?.status === 'failed' ? null : storedPendingExtraction;
      let outcomeNotice = pendingExtraction?.outcomeNotice || '';
      const getTaskStatusMessage = (task) => (
        task?.status_message || task?.statusMessage || task?.params?.status_message || ''
      );
      const pollScriptTask = async (initialTask, taskId, timeoutMessage, allowPartial = false) => {
        const deadline = Date.now() + 10 * 60 * 1000;
        let task = initialTask?.status ? initialTask : await apiGetScriptTask(projectId, taskId);
        let failures = 0;
        let statusMessage = getTaskStatusMessage(task) || pendingExtraction?.statusMessage || '';
        setSubjectExtractionStatusByProject((prev) => ({ ...prev, [projectId]: statusMessage }));
        while (Date.now() < deadline) {
          assertCurrent();
          const responseId = task?.task_id || task?.taskId || task?.id;
          if ((responseId && responseId !== taskId)
            || (task?.projectId && task.projectId !== projectId)
            || (task?.project_id && task.project_id !== projectId)) {
            throw new Error('主体任务响应归属不一致，已暂停查询，不会自动重新抽取');
          }
          const outcome = classifySubjectExtractionTask(task, { allowPartial });
          if (['success', 'partial'].includes(outcome.kind)) return outcome;
          if (outcome.kind !== 'running') {
            const error = new Error(outcome.message);
            error.taskTerminal = outcome.kind === 'failure';
            throw error;
          }
          await new Promise(resolve => setTimeout(resolve, 2500));
          assertCurrent();
          try {
            task = await apiGetScriptTask(projectId, taskId);
            assertCurrent();
            failures = 0;
          } catch (error) {
            assertCurrent();
            failures += 1;
            if (failures >= 3) throw new Error('网络持续异常，已暂停查询；重试将继续查询原任务', { cause: error });
            continue;
          }
          const nextStatusMessage = getTaskStatusMessage(task);
          if (nextStatusMessage) {
            statusMessage = nextStatusMessage;
            setSubjectExtractionStatusByProject((prev) => ({ ...prev, [projectId]: statusMessage }));
          }
          if (statusMessage) {
            savePending({
              ...(readPendingSubjectExtraction(projectId, ownerId) || {}),
              statusMessage,
            });
          }
        }
        throw new Error(timeoutMessage);
      };

      // 发布接口要求并发校验当前结构版本；主体页可能在剧本页打开后才进入，
      // 因此这里必须绕过缓存读取最新 revision，不能使用 null。
      let structureRevision = pendingExtraction?.sourceRevision;
      if (!pendingExtraction || pendingExtraction.phase === 'publish') {
        if (!pendingExtraction?.taskId) {
          const latestStructure = await apiGetScriptStructure(projectId);
          assertCurrent();
          structureRevision = latestStructure?.revision;
        }
        if (!Number.isSafeInteger(structureRevision)) {
          throw new Error('未读取到剧本结构版本，请先返回剧本页刷新后重试');
        }

        if (!pendingExtraction?.taskId) savePending({ phase: 'publish', status: 'submitting', sourceRevision: structureRevision, createdAt: Date.now() });
        const taskResponse = pendingExtraction?.taskId
          ? await apiGetScriptTask(projectId, pendingExtraction.taskId)
          : await apiPublishScriptStructure(projectId, {
            expected_revision: structureRevision,
            base_revision: structureRevision,
            publish_target: ['episodes'],
          });
        assertCurrent();
        const taskId = taskResponse?.task_id || taskResponse?.taskId || pendingExtraction?.taskId;
        if (taskId) {
          savePending({
            phase: 'publish',
            taskId,
            sourceRevision: structureRevision,
            statusMessage: getTaskStatusMessage(taskResponse),
            createdAt: Date.now(),
          });
        } else if (taskResponse?.stage === 'published' || taskResponse?.publishSkipped) {
          clearPendingSubjectExtraction(projectId, ownerId);
        } else {
          throw new Error('发布剧本结构结果尚未确认');
        }

        const storageUsage = await apiGetStorageUsage();
        assertCurrent();
        if (storageUsage?.writeBlocked) {
          throw new Error('当前存储空间不足，无法生成主体，请先清理项目资产');
        }
        if (taskId) await pollScriptTask(taskResponse, taskId, '剧本发布任务超时，请稍后重试');
      }

      assertCurrent();
      if (pendingExtraction?.phase !== 'results') {
        if (pendingExtraction?.phase !== 'subject') savePending({ phase: 'subject', status: 'submitting', sourceRevision: structureRevision, createdAt: Date.now() });
        const subjectTaskResponse = pendingExtraction?.phase === 'subject'
          ? await apiGetScriptTask(projectId, pendingExtraction.taskId)
          : await apiExtractSubjectsByEpisodes(projectId, {
            episode_ids: [],
            source_revision: structureRevision,
            force_retry: true,
          });
        assertCurrent();
        const responseSubjectId = subjectTaskResponse?.task_id || subjectTaskResponse?.taskId || subjectTaskResponse?.id;
        if (pendingExtraction?.phase === 'subject' && responseSubjectId && responseSubjectId !== pendingExtraction.taskId) {
          throw new Error('主体任务响应编号不一致，已暂停查询，不会自动重新抽取');
        }
        const subjectTaskId = subjectTaskResponse?.task_id || subjectTaskResponse?.taskId
          || (pendingExtraction?.phase === 'subject' ? pendingExtraction.taskId : null);
        if (!subjectTaskId) throw new Error('主体抽取接口未返回任务 ID');
        savePending({
          phase: 'subject',
          taskId: subjectTaskId,
          sourceRevision: structureRevision,
          statusMessage: getTaskStatusMessage(subjectTaskResponse),
          createdAt: Date.now(),
        });
        const outcome = await pollScriptTask(subjectTaskResponse, subjectTaskId, '主体抽取任务超时，请稍后刷新主体列表', true);
        outcomeNotice = outcome.kind === 'partial' ? outcome.message : '';
        savePending({ phase: 'results', taskId: subjectTaskId, sourceRevision: structureRevision, outcomeNotice,
          status: 'paused', error: '主体抽取已完成，结果待读取；重试只刷新列表，不会重新抽取', createdAt: Date.now() });
      }

      if (!isCurrent()) return;
      if (!isActiveProject()) {
        showToast(outcomeNotice || `「${projectName}」主体抽取已完成，返回项目后可刷新结果`, outcomeNotice ? 'warning' : 'success', { duration: 8000 });
        return;
      }

      invalidate(K.subjectsPrefix(projectId));
      invalidate(K.projectOverview(projectId));
      invalidate(K.episodes(projectId));
      // 正式分集决定提取状态和剪辑权限。读失败不回退已刷新的主体，也不重新提交。
      const episodes = await apiGetEpisodes(projectId).catch(error => {
        console.error('主体提取完成后刷新正式分集失败', error);
        return null;
      });
      if (!isCurrent() || !isActiveProject()) return;
      if (episodes) {
        setScriptEpisodes(episodes);
        setConfirmedEditingEpisodes(episodes);
        setEpisodesReadProjectId(projectId);
      }
      const refreshed = await refreshSubjects(projectId, extractionSession, !outcomeNotice);
      if (!refreshed || !isCurrent() || !isActiveProject()) return;
      clearPendingSubjectExtraction(projectId, ownerId);
      showToast(outcomeNotice || `「${projectName}」主体抽取完成`, outcomeNotice ? 'warning' : 'success', { duration: 8000 });
    } catch (err) {
      if (!isCurrent()) return;
      console.error('提取主体失败:', err);
      const saved = readPendingSubjectExtraction(projectId, ownerId);
      const rejected = Number.isInteger(err?.status) && err.status >= 400 && err.status < 500 && ![408, 429].includes(err.status);
      const submitting = ['submitting', 'unknown'].includes(saved?.status);
      const unknown = submitting && !rejected;
      const message = unknown
        ? '提交结果待确认，请先确认原任务状态，暂不重复提交'
        : err?.message || '主体抽取失败，请重试';
      try {
        savePending({
          ...saved,
          // 已拿到任务编号后，查询或读取结果的 4xx 不代表原提交被拒。
          status: unknown ? 'unknown' : submitting || err.taskTerminal || !saved?.taskId ? 'failed' : 'paused',
          error: message,
          createdAt: Date.now(),
        });
      } catch (storageError) {
        console.error('保存抽取恢复记录失败:', storageError);
      }
      if (isActiveProject()) {
        setExtractErrorByProject((prev) => ({
          ...prev,
          [projectId]: message,
        }));
        showToast(message, 'error');
      }
    } finally {
      if (!isCurrent()) {
        if (extractingSubjectsRef.current[projectId] === run) delete extractingSubjectsRef.current[projectId];
      } else {
        if (isActiveProject()) setForceExtract(false);
        delete extractingSubjectsRef.current[projectId];
        setSubjectExtractionByProject((prev) => {
          const next = { ...prev };
          delete next[projectId];
          return next;
        });
        setSubjectExtractionStatusByProject((prev) => {
          const next = { ...prev };
          delete next[projectId];
          return next;
        });
      }
    }
  }, [activeProjectIdForExtraction, activeProjectNameForExtraction, extractionOwnerId, showToast, refreshSubjects]);

  // 在剧本页刷新时主体页未挂载。只接续已受理的任务，绝不从这里创建新的提取意图。
  useEffect(() => {
    if (activeKey !== 'project' || activeStep !== 'script' || isLoadingProject || !resumeExtraction) return;
    const pending = readPendingSubjectExtraction(activeProjectIdForExtraction, extractionOwnerId);
    if (pending?.taskId && !pending.status) void handleExtractSubjects();
  }, [activeKey, activeStep, isLoadingProject, resumeExtraction, activeProjectIdForExtraction, extractionOwnerId, handleExtractSubjects]);

  // 智能分镜生成回调（由 StoryboardPage 在挂载时调用）
  const handleGenerateStoryboards = async (submitOverride, retryFailed = false) => {
    const isCurrent = captureStoryboardScope();
    const projectId = activeProject?.id;
    const ownerId = extractionOwnerId;
    if (!isCurrent() || generatingStoryboardsRef.current) return;
    const run = {};
    generatingStoryboardsRef.current = run;
    setIsGeneratingStoryboards(true);
    setCompletedEpisodesCount(0);
    setStoryboardStatusMessage('');
    const pendingGeneration = readPendingStoryboardGeneration(projectId, ownerId);
    let taskId = pendingGeneration?.taskId || null;
    let settled = false;
    let submitted = Boolean(taskId);
    if (['unknown', 'submitting'].includes(pendingGeneration?.status) && !taskId) {
      try {
        if (pendingGeneration.blocked) throw new Error(pendingGeneration.error);
        const recovered = await recoverStoryboardGeneration(projectId);
        if (!isCurrent()) return;
        if (!recovered?.id) {
          if (!submitOverride) throw new Error('旧抽取记录没有可恢复的任务编号。请返回主体页，使用重新抽分镜并确认；旧记录将保留归档');
          supersedePendingStoryboardGeneration(projectId, ownerId);
        } else {
          taskId = recovered.id;
          submitted = true;
          writePendingStoryboardGeneration(projectId, ownerId, { taskId, status: 'running', createdAt: pendingGeneration.createdAt || Date.now() });
        }
      } catch (error) {
        if (isCurrent()) {
          setGenerateError(error.message);
          setGenerateErrorProjectId(projectId);
          setIsGeneratingStoryboards(false);
          generatingStoryboardsRef.current = false;
        }
        return;
      }
    }
    if (pendingGeneration?.status === 'failed' && !submitOverride && !retryFailed) {
      setGenerateError(pendingGeneration.error || '分镜生成失败，请重试');
      setGenerateErrorProjectId(activeProject.id);
      setIsGeneratingStoryboards(false);
      generatingStoryboardsRef.current = false;
      return;
    }
    setGenerateError(null);
    setGenerateErrorProjectId(null);
    try {
      if (pendingGeneration?.status === 'failed' && (submitOverride || retryFailed)) {
        // 清理失败时停止，不能把旧任务当成可重新提交。
        submitted = false;
        clearPendingStoryboardGeneration(projectId, ownerId);
        taskId = null;
      }
      let freshEpisodes = await apiGetEpisodes(projectId);
      if (!isCurrent()) return;
      if (freshEpisodes.length === 0 && scriptContent) {
        const finalizeResult = await apiFinalizeScriptWorkspace(activeProject.id, {
          episode_count: null, model: null,
        });
        if (!isCurrent()) return;
        const finalized = finalizeResult?.items || finalizeResult?.episodes || finalizeResult?.data;
        if (Array.isArray(finalized) && finalized.length > 0) {
          freshEpisodes = finalized;
          setScriptEpisodes(freshEpisodes);
        }
      }

      // episode_number → episode_id 映射，用于按集失效缓存
      const episodeNumberToId = {};
      freshEpisodes.forEach(ep => {
        if (ep.episode_number != null && ep.id) {
          episodeNumberToId[ep.episode_number] = ep.id;
        }
      });

      // 1. 启动任务，拿到 taskId
      if (!taskId && submitOverride && !freshEpisodes[0]?.id) throw new Error('未找到可重新抽取的正式分集');
      if (!taskId) {
        writePendingStoryboardGeneration(projectId, ownerId, { status: 'submitting', createdAt: Date.now() });
        submitted = true;
      }
      const taskResp = taskId
        ? await apiGetTask(taskId, projectId)
        : await (submitOverride ? submitOverride(freshEpisodes) : apiGenerateStoryboardsFromFinalScript(projectId, { first_episode_only: true }));
      taskId = getStoryboardTaskId(taskResp) || taskId;
      const initialStatus = String(getStoryboardTaskStatus(taskResp) || '').toLowerCase();
      if (!taskId && !['completed', 'succeeded', 'success', 'done', 'partial', 'failed', 'error', 'cancelled', 'canceled'].includes(initialStatus)) {
        throw new Error('未获取到任务 ID');
      }
      if (taskId) {
        writePendingStoryboardGeneration(projectId, ownerId, { taskId, status: 'running', createdAt: pendingGeneration?.createdAt || Date.now() });
      }
      if (!isCurrent()) return;
      setStoryboardStatusMessage(getStoryboardTaskStatusMessage(taskResp));

      // 2. 轮询任务，每完成一集立即失效对应缓存，让 StoryboardPage 实时看到结果
      const TIMEOUT_MS = 3000 * 1000; // 3000 秒超时
      const INTERVAL = 3000;
      let finalTask = ['completed', 'succeeded', 'success', 'done', 'partial', 'failed', 'error', 'cancelled', 'canceled'].includes(initialStatus)
        ? taskResp
        : null;
      const notifiedEpisodeNumbers = new Set(); // 已通知过的分集，避免重复失效
      let prevCurrentEpisodeNumber = null; // 上次轮询时的 current_episode_number
      const pollStartTime = Date.now();

      const flushEpisode = (num) => {
        if (!isCurrent()) return;
        if (notifiedEpisodeNumbers.has(num)) return;
        notifiedEpisodeNumbers.add(num);
        setCompletedEpisodesCount(notifiedEpisodeNumbers.size);
        const epId = episodeNumberToId[num];
        if (!epId) return;
        invalidate(K.storyboards(activeProject.id, epId));
        invalidate(K.storyboards(activeProject.id));
        invalidate(K.storyboardPagePrefix(activeProject.id));
        apiGetStoryboards(activeProject.id, {
          episode_id: epId,
          limit: 10,
          include_gen_params: false,
        }).catch(() => {});
      };

      let pollCount = 0;
      while (!finalTask && Date.now() - pollStartTime < TIMEOUT_MS) {
        // 任务提交后先立即查询一次，后续查询再按 3 秒间隔执行。
        if (pollCount > 0) await new Promise(r => setTimeout(r, INTERVAL));
        if (!isCurrent()) return;
        pollCount += 1;
        if (Date.now() - pollStartTime >= TIMEOUT_MS) break;
        const t = await apiGetTask(taskId, projectId);
        if (!isCurrent()) return;
        setStoryboardStatusMessage(getStoryboardTaskStatusMessage(t));

        // 路径1：completed_episode_numbers 字段（后端明确告知哪些集已完成）
        const completedNums = t.completed_episode_numbers || t.params?.completed_episode_numbers;
        if (Array.isArray(completedNums)) {
          completedNums.forEach(num => flushEpisode(num));
        }

        // 路径2：current_episode_number 变化 → 说明上一集已完成
        const currentNum = t.current_episode_number ?? t.params?.current_episode_number;
        if (currentNum != null && prevCurrentEpisodeNumber != null && currentNum !== prevCurrentEpisodeNumber) {
          flushEpisode(prevCurrentEpisodeNumber);
        }
        if (currentNum != null) prevCurrentEpisodeNumber = currentNum;

        // 终态判断
        if (!isStoryboardTaskInProgress(t)) {
          finalTask = t;
          break;
        }
      }

      if (!finalTask) throw new Error('POLL_TIMEOUT');
      const finalStatus = String(getStoryboardTaskStatus(finalTask) || '').toLowerCase();
      if (['failed', 'conflicted', 'error', 'cancelled', 'canceled'].includes(finalStatus)) {
        settled = true;
        const msg = getStoryboardTaskErrorMessage(finalTask) || '分镜生成失败';
        throw new Error(msg);
      }

      // OpenAPI 约定 partial 表示任务已结束但存在失败项。保留已成功结果，
      // 同时把失败数量反馈给用户，避免把部分失败静默当成完全成功。
      const failedCount = Number(finalTask.fail_count || finalTask.failCount || 0);
      if (['partial', 'completed_with_errors', 'completed_with_failures'].includes(finalStatus) && failedCount > 0) {
        settled = true;
        const detail = getStoryboardTaskErrorMessage(finalTask);
        throw new Error(detail || `智能分镜失败，失败 ${failedCount} 集`);
      }

      // 3. 任务完成，重新拉取最新 episodes（后端可能已创建新 UUID）
      if (!['completed', 'succeeded', 'success', 'done', 'partial'].includes(finalStatus)) throw new Error('任务状态尚未确认');
      const latestEpisodes = await apiGetEpisodes(projectId);
      if (!isCurrent()) return;

      // 4. 用最新 episodes 做兜底刷新分镜（确保用正确的 episode ID）
      const finalEpisodes = (Array.isArray(latestEpisodes) && latestEpisodes.length > 0)
        ? latestEpisodes : freshEpisodes;
      // 当前提交约定只处理首集，不能为确认结果扫描全项目所有分集。
      for (const ep of finalEpisodes.slice(0, 1)) {
        if (!ep.id) continue;
        invalidate(K.storyboards(activeProject.id, ep.id));
        invalidate(K.storyboardPagePrefix(activeProject.id));
        await apiGetStoryboards(activeProject.id, {
          episode_id: ep.id,
          limit: 10,
          include_gen_params: false,
        });
        if (!isCurrent()) return;
      }
      invalidate(K.storyboards(activeProject.id));
      invalidate(K.storyboardPagePrefix(activeProject.id));
      if (Array.isArray(latestEpisodes) && latestEpisodes.length > 0) setScriptEpisodes(latestEpisodes);
      clearPendingStoryboardGeneration(projectId, ownerId);

    } catch (err) {
      if (!isCurrent()) return;
      console.error('智能分镜生成失败:', err);
      const status = err?.status;
      if (status >= 400 && status < 500 && ![408,429].includes(status)) settled = true;
      const msg = err?.message || String(err);
      let errorMsg;
      if (msg === 'POLL_TIMEOUT') {
        errorMsg = '分镜查询超时，恢复后将查询原任务，请勿重复生成';
      } else if (status === 502) {
        errorMsg = '服务器繁忙，请稍后重试';
      } else if (status === 504 || msg.includes('timeout') || msg.includes('Timeout') || msg.includes('abort')) {
        errorMsg = '请求超时，请重试！';
      } else if (status === 500) {
        errorMsg = '服务器内部错误，请稍后重试';
      } else if (status === 503) {
        errorMsg = '服务暂时不可用，请稍后重试';
      } else if (msg.includes('Failed to fetch') || msg.includes('NetworkError') || msg.includes('network')) {
        errorMsg = '网络连接失败，请检查网络后重试';
      } else if (msg) {
        errorMsg = `分镜生成失败：${msg}`;
      } else {
        errorMsg = '分镜生成失败，请重试';
      }
      if (submitted && !settled) errorMsg = taskId
        ? '生成结果尚未确认，点击重试将查询原任务，不会重复生成'
        : '提交结果尚未确认，请先核对后台任务，勿重复生成';
      setGenerateError(errorMsg);
      setGenerateErrorProjectId(activeProject?.id);
      if (submitted && !readPendingStoryboardGeneration(projectId, ownerId)?.blocked) {
        try {
          writePendingStoryboardGeneration(projectId, ownerId, { taskId, status: settled ? 'failed' : (taskId ? 'running' : 'unknown'), error: errorMsg, createdAt: Date.now() });
        } catch { showToast('任务记录保存失败，请勿重复生成，先核对后台任务', 'error'); }
      }
      showToast(errorMsg, 'error');
    } finally {
      if (isCurrent() && generatingStoryboardsRef.current === run) {
        const remaining = readPendingStoryboardGeneration(projectId, ownerId);
        setIsGeneratingStoryboards(Boolean(remaining?.taskId && remaining.status === 'running'));
        setStoryboardStatusMessage('');
        generatingStoryboardsRef.current = false;
      }
    }
  };

  const handleRetryGenerateStoryboards = async () => {
    return handleGenerateStoryboards(undefined, true);
  };

  // 主体页确认重新生成后，进入分镜页并通过统一恢复链路提交覆盖任务。
  // 不能复用首次抽分镜接口，否则已有分镜状态会让页面只跳转而不发起重新生成请求。
  const handleRegenerateStoryboardsFromSubject = async () => {
    if (generatingStoryboardsRef.current || !activeProject?.id) return;
    const projectId = activeProject.id;
    const isCurrent = captureStoryboardScope();
    handleUnlockStep('storyboard');
    setStoryboardInitialEpisodeIndex(0);
    setActiveStep('storyboard');
    await handleGenerateStoryboards((freshEpisodes) => {
      if (!isCurrent() || !freshEpisodes[0]?.id) throw new Error('未找到可重新抽取的正式分集');
      return apiGenerateStoryboardsFromEpisode(projectId, {
        episode_id: freshEpisodes[0].id,
        model: null,
        overwrite_existing: true,
        confirm_overwrite: true,
      });
    });
  };

  // 刷新或离开分镜页后，恢复仍在执行的分镜任务；失败快照只恢复失败态，不会重复发起任务。
  useEffect(() => {
    const projectId = activeProject?.id;
    const pending = readPendingStoryboardGeneration(projectId, extractionOwnerId);
    if (!projectId) return;
    if (['failed', 'unknown', 'submitting'].includes(pending?.status)) {
      const frameId = requestAnimationFrame(() => {
        setGenerateError(pending.error || '提交结果尚未确认，请先核对后台任务，勿重复生成');
        setGenerateErrorProjectId(projectId);
        setIsGeneratingStoryboards(false);
      });
      return () => cancelAnimationFrame(frameId);
    }
    if (!pending?.taskId || generatingStoryboardsRef.current) return;
    handleGenerateStoryboards();
    // 仅在项目切换时检查一次，避免状态更新导致重复恢复。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProject?.id, extractionOwnerId]);

  useEffect(() => {
    const projectId = activeProject?.id;
    const pending = readPendingSubjectExtraction(projectId, extractionOwnerId);
    if (!projectId) return;
    if (!['failed', 'paused', 'unknown', 'submitting'].includes(pending?.status)) {
      const frameId = requestAnimationFrame(() => {
        setExtractErrorByProject((prev) => {
          const next = { ...prev };
          delete next[projectId];
          return next;
        });
        setSubjectExtractionStatusByProject((prev) => ({ ...prev, [projectId]: pending?.statusMessage || '' }));
      });
      return () => cancelAnimationFrame(frameId);
    }
    const frameId = requestAnimationFrame(() => {
      setExtractErrorByProject((prev) => ({
        ...prev,
        [projectId]: pending.error || '主体抽取失败，请重试',
      }));
      setSubjectExtractionStatusByProject((prev) => {
        const next = { ...prev };
        delete next[projectId];
        return next;
      });
    });
    return () => cancelAnimationFrame(frameId);
  }, [activeProject?.id, extractionOwnerId]);

  const handleNavChange = (key) => {
    if (key === 'assets') setAssetsEntry({ module: 'history', seedanceTab: 'virtual' });
    setActiveKey(key);
    setCanvasRouteId(null);
    if (key === 'canvas') updateWorkspaceUrl({ key: 'canvas' });
    setActiveProject(null);
    setForceExtract(false);
    localStorage.removeItem('miioo_active_project_id');
    localStorage.removeItem('miioo_active_step');
          localStorage.removeItem('miioo_active_key');

    // 每次切到项目列表都从后端拉取最新数据
    if (key === 'project') {
      readProjects();
    }
  };

  const handleGuestNavigation = key => {
    if (key === activeKey) {
      closeGuestExample();
      return;
    }
    // 用目标页面替换预览记录，避免后退时再次进入空的预览层。
    if (previewHistory.current && window.history.state?.guestSlot) {
      updateWorkspaceUrl({ key }, { replace: true });
    }
    previewHistory.current = false;
    setGuestExample(null);
    handleNavChange(key);
  };

  const handleCreateCanvas = canvasProjects.create;

  const showApiBubble = !guestExample && !apiConfigOpen && (!isLoggedIn || (isLoggedIn && !apiConfigured));

  const bottomNavItems = useMemo(() => BOTTOM_NAV_ITEMS.map((item) => {
    if (item.key === 'menu') {
      return {
        ...item,
        popup: ({ close }) => (
          <MoreOptionsMenu close={close} setWatermarkSettingsOpen={setWatermarkSettingsOpen} />
        ),
      };
    }
    if (item.key !== 'api' || !showApiBubble) return item;
    return {
      ...item,
      bubble: <ApiConfigBubble />,
    };
  }), [showApiBubble, setWatermarkSettingsOpen]);

  const handleBottomNavChange = (key) => {
    if (key === 'api') {
      if (!isLoggedIn) { setLoginOpen(true); return; }
      setBottomActiveKey(null);
      setApiConfigOpen(true);
      return;
    }
    if (key === 'notifications') {
      setBottomActiveKey(null);
      setNotificationCenterOpen(true);
      return;
    }

    setBottomActiveKey((prev) => (prev === key ? null : key));
  };

  const handleProjectCreated = (project) => {
    showToast('项目新建成功', 'success');
    // 新项目插入到列表最前面，统一字段映射：cover_url -> cover
    const normalized = { ...project, cover: project.cover ?? project.cover_url };
    setProjects((prev) => [normalized, ...prev]);
    // 清空旧项目的残留状态，避免闪现旧数据
    setScriptContent('');
    setScriptEpisodes([]);
    setScriptPhase('initial');
    setScriptHasStarted(false);
    setSharedChars([]);
    setSharedScenes([]);
    setSharedProps([]);
    setEpisodeStatuses({});
    setUnlockedSteps(new Set());
    // 直接用创建接口返回的项目数据，无需再调一次 apiGetProject
    setActiveProject(normalized);
    setActiveStep('script');
    setActiveKey('project');
    projectDetailOwner.current = { id: normalized.id, session: getAuthSessionGeneration() };
  };

  // 直接打开画布时首页列表可能不会启动，首屏等待由 CanvasPage 自己管理。
  useStartupLoading(!canvasRouteId && (!projectsLoaded || isLoadingProject || Boolean(projectRead?.loading) || (activeKey === 'canvas' && canvasProjects.loading)));

  // 在 iframe 内（微信 redirect 回调）不渲染完整 UI，只执行 useEffect 回调逻辑
  if (window.self !== window.top) {
    return null;
  }

  if (canvasRouteId) {
    // 首次恢复 Cookie 会推进会话代次，等身份落定后只申请一次编辑权。
    if (!authSettled) return <div role="status" className="grid h-screen place-items-center bg-surface-base text-text-secondary">正在打开画布…</div>;
    return <CanvasPage key={`${canvasRouteId}:${getAuthSessionGeneration()}`} canvasId={canvasRouteId}
      storageUsage={storageUsage} storageError={storageError} onRefreshStorage={refreshStorageUsage}
      onGoToAssets={() => handleNavChange('assets')} onSelectCanvas={(id) => {
      setCanvasRouteId(id);
      updateWorkspaceUrl({ key: 'canvas-detail', canvasId: id });
    }} onCreateProject={handleCreateCanvas} onBackHome={() => {
      setCanvasRouteId(null);
      setActiveKey('home');
      updateWorkspaceUrl({ key: 'home' });
    }} onBackProjects={() => {
      setCanvasRouteId(null);
      setActiveKey('canvas');
      updateWorkspaceUrl({ key: 'canvas' });
    }} />;
  }

  return (
    <div className="[font-synthesis:none] overflow-clip w-screen h-screen relative bg-neutral-400 antialiased">
      <HomeBackground isHome={activeKey === 'home'} />

      <div className="flex flex-col items-start absolute inset-0" style={{ paddingBottom: "0px" }}>
        {/* headbar */}
        {!activeProject ? (
        <HomeHeader
          activeKey={activeKey}
          isLoggedIn={isLoggedIn}
          currentUser={currentUser}
          onLogoClick={() => setActiveKey('home')}
          onLoginClick={() => setLoginOpen(true)}
          onLogout={handleLogout}
          onOpenProfile={() => setProfileOpen(true)}
          storageUsage={storageUsage}
          storageError={storageError} onRefreshStorage={refreshStorageUsage}
          onGoToAssets={() => handleNavChange('assets')}
        />
        ) : (
        <WorkflowHeadbar
          activeStep={activeStep}
          onStepChange={setActiveStep}
          unlockedSteps={effectiveUnlockedSteps}
          isLoggedIn={isLoggedIn}
          currentUser={currentUser}
          onLoginClick={() => setLoginOpen(true)}
          onLogout={handleLogout}
          onOpenProfile={() => setProfileOpen(true)}
          storageUsage={storageUsage}
          storageError={storageError} onRefreshStorage={refreshStorageUsage}
          onGoToAssets={() => handleNavChange('assets')}
          onLogoClick={() => {
            setActiveProject(null);
            setActiveKey('home');
            localStorage.removeItem('miioo_active_project_id');
            localStorage.removeItem('miioo_active_step');
          localStorage.removeItem('miioo_active_key');
          }}
        />
        )}

        {/* body: nav + content */}
        <div className="flex flex-1 min-h-0 overflow-hidden self-stretch w-auto">
          <HomeNavigationRail
            items={NAV_ITEMS}
            activeKey={activeKey}
            onChange={handleNavChange}
            bottomItems={bottomNavItems}
            bottomActiveKey={bottomActiveKey}
            onBottomChange={handleBottomNavChange}
          />

          {/* page content */}
          <Suspense
            fallback={(
              <div className="flex-1 min-h-0 flex items-center justify-center overflow-hidden">
                <DotsLoading size={6} color="#2DC3E1" gap={5} />
              </div>
            )}
          >
            <div
              className="flex-1 min-h-0 overflow-auto relative"
              style={{ overflow: activeKey === 'project' && activeProject && activeStep === 'script' ? 'visible' : undefined }}
            >
            <PageErrorBoundary key={`${activeKey}:${activeProject?.id || 'list'}:${activeStep}`} onRetry={() => {
              if (activeProject?.id) loadProjectDetails(activeProject.id);
            }}>
            {activeKey === 'home' && (
              <HomeComparisonContent recentProjects={homeRecentProjects}
                onOpenProject={(project) => {
                  if (project.official && project.slot) { openGuestExample(project); return; }
                  if (!isLoggedIn) { setLoginOpen(true); return; }
                  if (project.project_type === 'canvas') return canvasProjects.open(project);
                  setActiveKey('project');
                  void loadProjectDetails(project.id);
                }}
                apiConfigured={apiConfigured} onConfigureApi={() => setApiConfigOpen(true)}
                ownerId={isLoggedIn ? currentUser.id : null} isLoggedIn={isLoggedIn}
                onLoginClick={() => setLoginOpen(true)}
                onSubmit={(request) => { setHomeCreationRequest(request); handleNavChange('create'); }}
                onCreateCanvas={handleCreateCanvas}
                onCreateStoryboard={() => {
                  if (!isLoggedIn) { setLoginOpen(true); return; }
                  if (!apiConfigured) { setNoModelNoticeOpen(true); return; }
                  setNewProjectOpen(true);
                }} />
            )}
            {!isLoggedIn && (activeKey === 'canvas' || activeKey === 'project') && (
              <GuestExample key={activeKey} pages={guestPages} listSlot={activeKey === 'canvas' ? 'canvas' : 'drama'} onOpen={openGuestExample} onLogin={() => setLoginOpen(true)} />
            )}
            {isLoggedIn && activeKey === 'canvas' && (
              <ProjectList
                title="画布项目"
                key={'canvas-' + getAuthSessionGeneration()}
                canvasProject
                projects={canvasProjects.items}
                loading={canvasProjects.loading}
                error={canvasProjects.error}
                onRetry={canvasProjects.reload}
                onNewProject={handleCreateCanvas}
                onOpenProject={canvasProjects.open}
                onRenameProject={canvasProjects.rename}
                onCopyProject={canvasProjects.copy}
                onDeleteProject={canvasProjects.remove}
              />
            )}
            {activeKey === 'project' && projectRead?.loading && (
              <RemoteReadStatus loading centered
              />
            )}
            {activeKey === 'project' && isLoadingProject && !projectRead && (
              <div style={{ width: '100%', height: '100%', minHeight: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <DotsLoading size={6} color="#2DC3E1" gap={5} />
              </div>
            )}
            {isLoggedIn && activeKey === 'project' && !activeProject && !isLoadingProject && (
              <ProjectList
                key="project" title="故事板项目"
                projects={projects}
                loading={!projectsLoaded}
                error={projectsError}
                onRetry={readProjects}
                onNewProject={() => {
                  if (!isLoggedIn) { setLoginOpen(true); return; }
                  if (!apiConfigured) { setNoModelNoticeOpen(true); return; }
                  setNewProjectOpen(true);
                }}
                onOpenProject={(p) => {
                  setActiveKey('project');
                  loadProjectDetails(p.id);
                }}
                onRenameProject={(projectId, newName) => {
                  const session = getAuthSessionGeneration();
                  return apiUpdateProject(projectId, { name: newName }).then((saved) => {
                    if (session !== getAuthSessionGeneration()) return;
                    setProjects((prev) => prev.map((p) => (p.id === projectId ? { ...p, name: saved.name, revision: saved.revision } : p)));
                    showToast('项目重命名成功', 'success');
                  });
                }}
                onCopyProject={(project) => {
                  const session = getAuthSessionGeneration();
                  return apiCopyProject(project.id).then((created) => {
                    if (session !== getAuthSessionGeneration()) return;
                    if (!created || !created.id) return;
                    const normalized = { ...created, cover: created.cover ?? created.cover_url };
                    setProjects((prev) => [normalized, ...prev.filter(p => p.id !== normalized.id)]);
                    showToast('项目复制成功', 'success');
                  }).catch(error => {
                    if (session === getAuthSessionGeneration() && error.name !== 'AbortError') showToast(error.message || '复制项目失败', 'error');
                  });
                }}
                onDeleteProject={(projectId) => {
                  const session = getAuthSessionGeneration();
                  return apiDeleteProject(projectId).then(() => {
                    if (session !== getAuthSessionGeneration()) return;
                    setProjects((prev) => prev.filter((p) => p.id !== projectId));
                    showToast('项目删除成功', 'success');
                  }).catch((error) => {
                    if (session === getAuthSessionGeneration() && error.name !== 'AbortError') {
                      showToast(error.message || '删除项目失败，请重试', 'error');
                    }
                  });
                }}
              />
            )}
            {activeKey === 'project' && activeProject && activeStep !== 'subject' && activeStep !== 'storyboard' && activeStep !== 'edit' && (
              <GlobalSettings
                key={`${activeProject.id}:${isLoggedIn ? currentUser.id || '' : ''}`}
                ownerId={isLoggedIn ? currentUser.id : null}
                projectId={activeProject.id}
                projectName={activeProject.name}
                projectDescription={activeProject.description || activeProject.desc}
                projectCoverUrl={activeProject.cover_url || activeProject.cover}
                projectRatio={activeProject.aspect_ratio || activeProject.ratio}
                projectStyle={activeProject.visual_style || activeProject.style}
                projectStyleLabel={activeProject.visual_style_label || activeProject.visualStyleLabel}
                projectStylePrompt={activeProject.visual_style_prompt || activeProject.visualStylePrompt}
                projectCreationType={activeProject.creation_type || activeProject.creation_mode || activeProject.project_type}
                onProjectUpdate={(updates) => {
                  const projectId = activeProject.id;
                  const session = getAuthSessionGeneration();
                  return enqueueProjectSave(projectId, () => {
                    if (session !== getAuthSessionGeneration()) throw new DOMException('登录状态已变化', 'AbortError');
                    return apiUpdateProject(projectId, updates);
                  }).then(() => {
                    if (session !== getAuthSessionGeneration()) return;
                    // 字段映射：cover_url -> cover
                    const mappedUpdates = { ...updates };
                    if (updates.cover_url !== undefined) {
                      mappedUpdates.cover = updates.cover_url;
                      showToast('封面保存成功', 'success');
                    }
                    setActiveProject((prev) => applyProjectSave(prev, projectId, mappedUpdates));
                    setProjects((prev) => prev.map((p) => applyProjectSave(p, projectId, mappedUpdates)));
                  });
                }}
                onBack={() => {
                  cancelProjectRead();
                  setActiveProject(null);
                  setForceExtract(false);
                  localStorage.removeItem('miioo_active_project_id');
                  localStorage.removeItem('miioo_active_step');
          localStorage.removeItem('miioo_active_key');
                }}
                showToast={showToast}
                activeStep={activeStep}
                onStepChange={setActiveStep}
                onUnlockStep={handleUnlockStep}
                isSubjectUnlocked={unlockedSteps.has('subject')}
                isExtractingSubjects={isExtractingSubjects}
                hasPendingExtractionFailure={hasPendingExtractionFailure}
                chars={sharedChars ?? []}
                scenes={sharedScenes ?? []}
                props={sharedProps ?? []}
                episodes={activeStep === 'script' ? editingEpisodes : scriptEpisodes}
                onEpisodesChange={handleScriptEpisodesChange}
                scriptPhase={scriptPhase}
                onScriptPhaseChange={setScriptPhase}
                scriptHasStarted={scriptHasStarted}
                onScriptHasStartedChange={setScriptHasStarted}
                scriptContent={scriptContent}
                onScriptContentChange={handleScriptContentChange}
                scriptDraftContent={scriptDraftContent}
                onScriptDraftContentChange={setScriptDraftContent}
                onGoToSubject={(tab, options = {}) => {
                  setSubjectInitialTab(tab ?? 'char');
                  setForceExtract(!options.fromOverview);
                  handleUnlockStep('subject');
                  setActiveStep('subject');
                }}
                onGoToEdit={(_episodeIndex, episode, { direct = false } = {}) => {
                  if (!isEpisodeEditingUnlocked(episode)) return;
                  const path = direct ? 'edit/editor' : 'edit';
                  window.history.pushState({}, '', `/project/${encodeURIComponent(activeProject.id)}/${path}?episode_id=${encodeURIComponent(episode.id)}`);
                  setEditEntry({ projectId: activeProject.id, episodeId: episode.id });
                  setActiveStep('edit');
                }}
                onGoToStoryboard={(episodeIndex) => {
                  setStoryboardInitialEpisodeIndex(episodeIndex);
                  handleUnlockStep('storyboard');
                  setActiveStep('storyboard');
                }}
                episodeStatuses={displayEpisodeStatuses}
              />
            )}
            {activeKey === 'project' && activeProject && activeStep === 'subject' && (
              <SubjectPage
                key={`${activeProject.id}:${isLoggedIn ? currentUser.id || '' : ''}`}
                ownerId={isLoggedIn ? currentUser.id : null}
                onRefreshSubjects={refreshSubjects}
                projectRatio={activeProject.aspect_ratio || activeProject.ratio}
                projectId={activeProject.id}
                projectName={activeProject.name}
                onGoToSeedanceLiveMaterials={() => {
                  window.open('/workspace/assets?module=seedance&seedanceTab=real', '_blank', 'noopener,noreferrer');
                }}
                onBack={() => {
                  cancelProjectRead();
                  setActiveProject(null);
                  setForceExtract(false);
                  localStorage.removeItem('miioo_active_project_id');
                  localStorage.removeItem('miioo_active_step');
          localStorage.removeItem('miioo_active_key');
                }}
                episodeName="第一集"
                onUnlockStep={handleUnlockStep}
                initialTab={subjectInitialTab}
                chars={sharedChars}
                onCharsChange={setSharedChars}
                scenes={sharedScenes}
                onScenesChange={setSharedScenes}
                props={sharedProps}
                onPropsChange={setSharedProps}
                subjectsLoading={subjectRead.loading}
                isExtractingSubjects={isExtractingSubjects}
                subjectExtractionStatusMessage={activeSubjectExtractionStatusMessage}
                isStoryboardGenerated={unlockedSteps.has('storyboard')}
                onStartStoryboard={() => {
                  handleUnlockStep('storyboard');
                  handleGenerateStoryboards();
                  setActiveStep('storyboard');
                }}
                onRegenerateStoryboard={handleRegenerateStoryboardsFromSubject}
                onExtractSubjects={(forceExtract || resumeExtraction)
                  ? handleExtractSubjects
                  : undefined}
                onRetryExtractSubjects={activeExtractError ? async () => {
                  setExtractErrorByProject((prev) => {
                    const next = { ...prev };
                    delete next[activeProject.id];
                    return next;
                  });
                  return handleExtractSubjects();
                } : undefined}
                extractError={activeExtractError}
                subjectsLoadError={subjectRead.error}
                onRetrySubjects={retrySubjects}
              />
            )}
            {activeKey === 'project' && activeProject && activeStep === 'storyboard' && (
              <StoryboardPage
                key={`${activeProject.id}:${storyboardReload}`}
                ownerId={isLoggedIn ? currentUser.id : null}
                projectId={activeProject.id}
                projectName={activeProject.name}
                projectRatio={activeProject.aspect_ratio || activeProject.ratio}
                chars={sharedChars ?? []}
                scenes={sharedScenes ?? []}
                props={sharedProps ?? []}
                episodes={scriptEpisodes}
                initialEpisodeIndex={storyboardInitialEpisodeIndex}
                onEpisodeIndexChange={setStoryboardInitialEpisodeIndex}
                notificationCenterOpen={Boolean(notificationCenterOpen)}
                onUnlockStep={handleUnlockStep}
                onStartEdit={handleStartEpisodeEdit}
                onGenerateStoryboards={handleGenerateStoryboards}
                onRetryGenerateStoryboards={handleRetryGenerateStoryboards}
                isGenerating={isGeneratingStoryboards}
                statusMessage={storyboardStatusMessage}
                completedEpisodesCount={completedEpisodesCount}
                generateError={generateError}
              />
            )}
            {activeKey === 'project' && activeProject && activeStep === 'edit' && (
              <EditPage
                key={activeProject.id}
                initialEpisodeId={editEntry?.projectId === activeProject.id ? editEntry.episodeId : null}
                projectId={activeProject.id}
                projectName={activeProject.name}
                episodes={editingEpisodes}
                onStepChange={setActiveStep}
                showToast={showToast}
              />
            )}
            {activeKey === 'assets' && (
              <AssetsPage
                key={assetsEntry.requestId || 'assets'}
                onLoginClick={() => setLoginOpen(true)}
                projects={projects}
                isLoggedIn={isLoggedIn}
                ownerId={isLoggedIn ? currentUser.id : null}
                initialModule={assetsEntry.module}
                initialSeedanceTab={assetsEntry.seedanceTab}
              />
            )}
            <div style={{ display: activeKey === 'create' ? 'flex' : 'none', flexDirection: 'column', position: 'absolute', inset: 0 }}>
              <CreationPage
                transport={creationConversationTransport}
                homeCreationRequest={homeCreationRequest}
                onHomeCreationConsumed={() => setHomeCreationRequest(null)}
                ownerId={isLoggedIn ? currentUser.id : null}
                isLoggedIn={isLoggedIn}
                onLoginClick={() => setLoginOpen(true)}
                apiConfigured={apiConfigured}
                onShowNoModelNotice={() => setNoModelNoticeOpen(true)}
              />
            </div>
            </PageErrorBoundary>
            </div>
          </Suspense>
        </div>
      </div>

      {guestExample && <Suspense fallback={null}><GuestExample card={guestExample} pages={guestPages} ownerId={isLoggedIn ? currentUser.id : null} navItems={NAV_ITEMS} bottomItems={bottomNavItems}
        onNavigate={handleGuestNavigation} onBottomChange={handleBottomNavChange}
        onClose={closeGuestExample} onLogin={() => setLoginOpen(true)} onOpen={project => {
          previewHistory.current = false;
          setGuestExample(null);
          if (project.project_type === 'canvas') void canvasProjects.open(project);
          else { setActiveKey('project'); void loadProjectDetails(project.id); }
        }} /></Suspense>}
      <LoginModal key="normal-login" open={loginOpen} onClose={() => setLoginOpen(false)} onRecheckSession={restoreAuth} onSuccess={async () => {
        setLoginOpen(false);
        await restoreAuth();
      }} />
      <ApiConfigModal open={apiConfigOpen} onClose={() => setApiConfigOpen(false)} onConfigured={() => setApiConfigured(true)} />
      {noModelNoticeOpen && (
        <NoModelNotice
          onConfigureAPI={() => {
            setNoModelNoticeOpen(false);
            setApiConfigOpen(true);
          }}
          onViewTutorial={() => setNoModelNoticeOpen(false)}
          onClose={() => setNoModelNoticeOpen(false)}
        />
      )}
      {isLoggedIn && currentUser.id && <SystemAnnouncementModal key={currentUser.id} userId={currentUser.id} showToast={showToast} onViewAll={() => setNotificationCenterOpen('system')} />}
      <NotificationCenterModal
        key={`${isLoggedIn}:${currentUser.id || ''}:${notificationCenterOpen}`}
        userId={isLoggedIn ? currentUser.id : null}
        open={Boolean(notificationCenterOpen)} initialTab={notificationCenterOpen === 'system' ? 'system' : 'creation'}
        onClose={() => setNotificationCenterOpen(false)}
        showToast={showToast}
      />
      <ProfileModal
        open={profileOpen}
        onClose={() => setProfileOpen(false)}
        onLogout={handleLogout}
        currentUser={currentUser}
        onProfileUpdated={(updated) => setCurrentUser(prev => ({
          ...prev,
          ...updated,
          nickname: updated.name ?? updated.nickname ?? prev.nickname,
          avatar_url: normalizeImageUrl(updated.avatarUrl ?? updated.avatar_url ?? prev.avatar_url) ?? '',
          phone: updated.maskedPhoneNumber ?? updated.phone ?? prev.phone,
          phone_bound: updated.phoneNumberVerified ?? updated.phone_bound ?? prev.phone_bound,
          wechat_bound: updated.wechatBound ?? updated.wechat_bound ?? prev.wechat_bound,
          onelink_bound: updated.onelinkBound ?? updated.onelink_bound ?? prev.onelink_bound,
          display_id: updated.displayId ?? updated.display_id ?? prev.display_id,
        }))}
      />
      <NewProjectModal
        open={newProjectOpen}
        onClose={() => setNewProjectOpen(false)}
        showToast={showToast}
        onConfirm={(project) => {
          handleProjectCreated(project);
        }}
      />
      {watermarkSettingsOpen && (
        <WatermarkSettingsModal
          onClose={() => setWatermarkSettingsOpen(false)}
          showToast={showToast}
        />
      )}
      <StorageUsageReminderModal
        type={storageReminder}
        onClose={closeStorageReminder}
        onManageAssets={manageStorageAssets}
      />
    </div>
  );
}
