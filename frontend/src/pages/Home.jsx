/**
 * @file Home.jsx
 * @structure-index
 *   路由解析、URL 更新与主体提取记录  L111–L186
 *   Home 入口与账号、路由和项目列表状态  L200–L306
 *   复制恢复与目标项目展示、项目和总览读取  L417–L427 / L498–L599
 *   Cookie 复核与通知副作用  L663–L752
 *   主体分类刷新与按正式分集提取  L937–L1057
 *   分镜入口编排及任务结果恢复  L1060–L1314
 *   工作流导航和项目写入  L1345–L1453
 *   首页、画布和各工作流页面组合  L1459–L1845
 *
 * 更新记录
 *   2026-12-02 接入资产中心、存储提醒和画布路由。
 *   2026-12-03 工作流项目统一总览与正式分集，主体提取按项目和账号恢复。
 *   认证、路由、任务恢复集中编排。后续可将旧分镜轮询迁往分镜域。
 */
import { apiStartEpisodeEditing } from '../api/EpisodeEditing';
import { prepareOnlineEditing } from '../api/CompositionDraftCreation';
import { resolveEpisodeSteps, isEpisodeEditingUnlocked } from '../utils/EpisodeEditingProgress';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import useStoryboardGenerationScope from '../hooks/useStoryboardGenerationScope';
import useAssetDownloads from '../hooks/useAssetDownloads';
import useStorageUsage from '../hooks/useStorageUsage';
import { useDramaProjectCopy } from '../hooks/useDramaProjectCopy.js';
import { apiGetWorkflowProjects, apiUpdateProject, apiDeleteProject, apiGetProjectOverview, resolveProjectCover } from '../api/project';
import { useCanvasProjects } from '../components/canvas/UseCanvasProjects';
import {
  SHARED_COOKIE_SESSION_EVENT, WECHAT_COOKIE_RECHECK, clearAuthSession, getAuthSessionGeneration, hasAuthSession, setAuthSession,
} from '../api/request';
import { followDramaWork } from '../api/dramaRequest.js';
import { apiGetSessionIdentity, apiLogout } from '../api/auth';
import { apiGetProvider, apiListModels } from '../api/config';
import { apiGetSiteDisplay } from '../api/settings';
import { CREATION_NOTIFICATIONS_CHANGED, apiGetProfile, apiGetUnreadCount } from '../api/user';
import { apiGetSubjects, apiGetSubjectsPage, apiGetEpisodes, apiGetScriptWorkspace, apiExtractSubjectsByEpisodes, apiGetScriptTask, withSubjectPreviews } from '../api/subject';
import { apiGetStoryboards, apiGenerateStoryboardsFromFinalScript, apiGenerateStoryboardsFromEpisode, apiGetTask } from '../api/storyboard';
import { invalidate } from '../utils/cache';
import { useCreationStore } from '../stores/creationStore';
import { recoverVideoEdits, useVideoEditStore } from '../stores/videoEditStore';
import { normalizeSubjects } from '../utils/subjectAdapter';
import { normalizeProjectList } from '../utils/projectAdapter';
import { createProjectSaveQueue, applyProjectSave } from '../utils/ProjectSaveQueue';
import { createProjectRouteRestore } from '../utils/ProjectRouteRestore';
import { assetWorkspacePath, readAssetWorkspaceQuery } from '../utils/AssetWorkspaceRoute';
import RemoteReadStatus from '../components/feedback/RemoteReadStatus';
import { buildEpisodeStatusMap } from '../utils/episodeStatusAdapter';
import {
  getStoryboardTaskErrorMessage,
  getStoryboardTaskId,
  getStoryboardTaskStatus,
  getStoryboardTaskStatusMessage,
  isStoryboardTaskInProgress,
} from '../utils/storyboardTaskAdapter';
import { subscribe } from '../utils/cache';
import { K } from '../utils/cacheKeys';
import LoginModal from '../components/LoginModal';
import ApiConfigModal from '../components/ApiConfigModal';
import NoModelNotice from '../components/NoModelNotice';
import ProfileModal from '../components/ProfileModal';
import StorageUsageReminderModal from '../components/StorageUsageReminderModal';
import AssetDownloadProgress from '../components/assets/AssetDownloadProgress';
import NewProjectModal from '../components/NewProjectModal';
import WatermarkSettingsModal from '../components/WatermarkSettingsModal';
import NotificationCenterModal from '../components/NotificationCenterModal';
import SystemAnnouncementModal from '../components/announcements/SystemAnnouncementModal';
import DotsLoading from '../components/DotsLoading';
import PageErrorBoundary from '../components/feedback/PageErrorBoundary';
import { showGlobalToast } from '../stores/toastStore';
import { captureCreationDraftScope, clearCreationDrafts } from '../components/creation/CreationDraftStorage';
import { BG_VIDEOS, NAV_ITEMS, BOTTOM_NAV_ITEMS } from '../components/home/HomeNavigationConfig';
import {
  HomeSloganText,
  StartCreationButton,
  MoreOptionsMenu,
  QRCodePopup,
  WorkflowHeadbar,
  ApiConfigBubble,
  HomeBackground,
  HomeHeader,
  HomeNavigationRail,
} from '../components/home';
import CanvasPage from './CanvasPage';
import { createStoryboardGenerationPersistence } from '../utils/StoryboardGenerationPersistence';

const ProjectList = lazy(() => import('./ProjectList'));
const GlobalSettings = lazy(() => import('./GlobalSettings'));
const SubjectPage = lazy(() => import('./SubjectPage'));
const StoryboardPage = lazy(() => import('./StoryboardPage'));
const EditPage = lazy(() => import('./EditPage'));
const AssetsPage = lazy(() => import('./AssetsPage'));
const CreationPage = lazy(() => import('./CreationPage'));

const SUBJECT_EXTRACTION_TASK_KEY_PREFIX = 'miioo:pending_subject_extraction:';
const {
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
  if (pathname === '/workspace/project') return { key: 'project' };
  if (pathname === '/workspace/canvas') return { key: 'canvas' };
  const canvasMatch = pathname.match(/^\/workspace\/canvas\/([^/]+)$/);
  if (canvasMatch) return { key: 'canvas-detail', canvasId: decodeURIComponent(canvasMatch[1]) };
  if (pathname === '/workspace/create') return { key: 'create' };
  if (pathname === '/workspace/assets') return { key: 'assets', ...readAssetWorkspaceQuery(window.location.search) };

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

function workspacePath({ key, projectId, canvasId, step, module }) {
  if (key === 'project' && projectId) {
    return `/project/${encodeURIComponent(projectId)}/${STEP_PATHS[step] || STEP_PATHS.script}`;
  }
  if (key === 'project') return '/workspace/project';
  if (key === 'canvas') return '/workspace/canvas';
  if (key === 'canvas-detail' && canvasId) return `/workspace/canvas/${encodeURIComponent(canvasId)}`;
  if (key === 'create') return '/workspace/create';
  if (key === 'assets') return assetWorkspacePath(module);
  return '/';
}

function updateWorkspaceUrl(route, { replace = false } = {}) {
  const nextPath = workspacePath(route);
  if (route.step === 'edit' && window.location.pathname.replace(/\/+$/, '') === `${nextPath}/editor`) return;
  const currentPath = window.location.pathname + (route.key === 'assets' ? window.location.search : '');
  if (currentPath === nextPath) return;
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
          && (!saved.taskId || !['subject', 'results'].includes(saved.phase)))) {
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
  const [projectRouteRestore] = useState(() => createProjectRouteRestore(initialRoute, localStorage, null));
  const restoreProjectRouteRef = useRef(null);
  const routeSyncReadyRef = useRef(false);
  const projectDetailVersion = useRef(0);
  const projectDetailOwner = useRef(null);
  const episodesEditVersion = useRef(0);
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
  const [activeKey, setActiveKeyState] = useState(() => {
    if (initialRoute.key !== 'home') return initialRoute.key;
    // 只有明确保存了非 home 的 activeKey 才恢复，否则默认 home
    const savedKey = localStorage.getItem('miioo_active_key');
    return ['project', 'canvas', 'create', 'assets'].includes(savedKey) ? savedKey : 'home';
  });
  const setActiveKey = useCallback((key) => {
    projectRouteRestore.cancel();
    cancelProjectRead();
    setActiveKeyState(key);
  }, [projectRouteRestore, cancelProjectRead]);
  const [assetModule, setAssetModule] = useState(initialRoute.module ?? 'history');
  const [bottomActiveKey, setBottomActiveKey] = useState(null);
  const [loginOpen, setLoginOpen] = useState(false);
  const [apiConfigOpen, setApiConfigOpen] = useState(false);
  const [noModelNoticeOpen, setNoModelNoticeOpen] = useState(false);
  const [notificationCenterOpen, setNotificationCenterOpen] = useState(false);
  const [sessionAttempt, setSessionAttempt] = useState({ fromLogin: false });
  const wechatActive = useRef(false);
  const deferredWechatRead = useRef(false);
  const recheckSession = useCallback(() => {
    deferredWechatRead.current = false;
    setSessionAttempt({ fromLogin: false });
  }, []);
  const setWechatActivity = useCallback(active => {
    wechatActive.current = active;
    if (!active && deferredWechatRead.current) recheckSession();
  }, [recheckSession]);
  const closeLogin = useCallback(() => setLoginOpen(false), []);
  const completeLogin = useCallback(identity => {
    deferredWechatRead.current = false;
    setSessionAttempt({ fromLogin: true, expectedIdentity: identity });
  }, []);
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [apiConfigured, setApiConfigured] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [watermarkSettingsOpen, setWatermarkSettingsOpen] = useState(false);
  const [projects, setProjects] = useState([]);
  const [canvasRouteId, setCanvasRouteId] = useState(initialRoute.canvasId || null);
  const openCanvas = useCallback((id) => {
    setCanvasRouteId(id);
    setActiveKey('canvas-detail');
    updateWorkspaceUrl({ key: 'canvas-detail', canvasId: id });
  }, [setActiveKey]);
  const canvasProjects = useCanvasProjects({
    context: canvasRouteId || activeKey,
    active: activeKey === 'canvas', isLoggedIn,
    onLogin: () => setLoginOpen(true), onOpen: openCanvas,
  });
  const [activeProject, setActiveProject] = useState(null);
  const [projectsLoaded, setProjectsLoaded] = useState(() => !hasAuthSession());
  const [projectsError, setProjectsError] = useState('');
  const projectListVersion = useRef(0);
  const projectWritesRef = useRef(new Map());
  const [projectOverview, setProjectOverview] = useState(null);
  const extractionModelRef = useRef(null);
  const readProjects = useCallback(async () => {
    const version = ++projectListVersion.current;
    const session = getAuthSessionGeneration();
    const isCurrent = () => version === projectListVersion.current && session === getAuthSessionGeneration();
    if (!hasAuthSession()) return null;
    setProjectsLoaded(false);
    setProjectsError('');
    try {
      const listed = await apiGetWorkflowProjects({ isCurrent });
      const resolved = await Promise.allSettled(listed.map(project => resolveProjectCover(project)));
      if (!isCurrent()) return null;
      const normalized = normalizeProjectList(resolved.map((result, index) =>
        result.status === 'fulfilled' ? result.value : listed[index]));
      setProjects(normalized);
      if (resolved.some(result => result.status === 'rejected')) setProjectsError('部分封面未能读取，请重试');
      if (hasAuthSession()) restoreProjectRouteRef.current?.(normalized, session);
      return normalized;
    } catch {
      if (isCurrent()) setProjectsError('项目列表读取失败，请重试');
      return null;
    } finally {
      if (isCurrent()) setProjectsLoaded(true);
    }
  }, []);
  useEffect(() => () => { projectListVersion.current++; }, []);
  const [, setActiveProjectId] = useState(null);
  const [activeStep, setActiveStep] = useState(initialRoute.step || 'script'); // loadProjectDetails 会按项目恢复正确步骤
  const [subjectInitialTab, setSubjectInitialTab] = useState('char');
  const [sharedChars, setSharedChars] = useState(null);
  const [sharedScenes, setSharedScenes] = useState(null);
  const [sharedProps, setSharedProps] = useState(null);
  // 主体分页 meta：{ cursor, hasMore, loading, rawList }
  const [subjectPageMeta, setSubjectPageMeta] = useState({
    chars:  { nextOffset: null, hasMore: false, loading: true, rawList: [] },
    scenes: { nextOffset: null, hasMore: false, loading: true, rawList: [] },
    props:  { nextOffset: null, hasMore: false, loading: true, rawList: [] },
  });
  // 主体首屏、分页和删除后刷新可能并行返回；按类别隔离代际，旧响应不得覆盖新请求。
  const subjectRequestVersions = useRef({ chars: 0, scenes: 0, props: 0 });
  const subjectInFlight = useRef({ chars: false, scenes: false, props: false });
  const bumpSubjectRequest = useCallback((key) => {
    subjectRequestVersions.current[key] += 1;
    return subjectRequestVersions.current[key];
  }, []);
  const isCurrentSubjectRequest = useCallback((key, version, projectId, session) => (
    subjectRequestVersions.current[key] === version
      && getAuthSessionGeneration() === session
      && Boolean(hasAuthSession())
      && projectDetailOwner.current?.id === projectId
      && projectDetailOwner.current?.session === session
  ), []);
  const [extractErrorByProject, setExtractErrorByProject] = useState({});
  const [subjectExtractionByProject, setSubjectExtractionByProject] = useState({});
  const [subjectExtractionStatusByProject, setSubjectExtractionStatusByProject] = useState({});
  const [generateError, setGenerateError] = useState(null);
  const [, setGenerateErrorProjectId] = useState(null);
  const [isGeneratingStoryboards, setIsGeneratingStoryboards] = useState(false);
  const [completedEpisodesCount, setCompletedEpisodesCount] = useState(0);
  const [storyboardStatusMessage, setStoryboardStatusMessage] = useState('');
  const generatingStoryboardsRef = useRef(false); // 同步锁，防止并发调用
  const extractingSubjectsRef = useRef({}); // 按项目保存运行会话，旧会话不能释放新锁
  const extractionMountedRef = useRef(true);
  useEffect(() => {
    extractionMountedRef.current = true;
    const running = extractingSubjectsRef.current;
    return () => {
      extractionMountedRef.current = false;
      Object.values(running).forEach(run => run.controller.abort());
    };
  }, []);
  // 自上次提取主体后，剧本是否又重新定稿过（用于控制"开始提取主体"按钮行为）
  const [scriptEpisodes, setScriptEpisodes] = useState([]);
  const handleScriptEpisodesChange = useCallback((projectId, value) => {
    if (projectDetailOwner.current?.id !== projectId || getAuthSessionGeneration() !== projectDetailOwner.current?.session) return;
    episodesEditVersion.current++;
    setScriptEpisodes(value);
  }, []);
  const [episodeStatuses, setEpisodeStatuses] = useState({});
  const [editEntry, setEditEntry] = useState(null);
  const [storyboardInitialEpisodeIndex, setStoryboardInitialEpisodeIndex] = useState(null);
  // Tracks which non-alwaysEnabled steps have ever had content — once unlocked, stays unlocked
  const [unlockedSteps, setUnlockedSteps] = useState(new Set());
  const [currentUser, setCurrentUser] = useState({});
  const confirmedDraftScope = useRef(null);
  const draftClear = useRef(null);
  const resetDraftOwner = useCallback((nextUserId) => {
    const previous = confirmedDraftScope.current;
    if (previous && previous.ownerId !== nextUserId) {
      confirmedDraftScope.current = null;
      draftClear.current = clearCreationDrafts(previous);
    }
    return draftClear.current;
  }, []);
  useLayoutEffect(() => {
    useCreationStore.getState().setAccount(isLoggedIn ? currentUser.userId : null);
  }, [isLoggedIn, currentUser.userId]);
  useEffect(() => {
    if (isLoggedIn && currentUser.userId) recoverVideoEdits(currentUser.userId);
    else useVideoEditStore.setState({ ownerId: null });
  }, [isLoggedIn, currentUser.userId]);
  const assetOwnerId = isLoggedIn ? currentUser.userId : null;
  const storage = useStorageUsage(assetOwnerId);
  const downloads = useAssetDownloads(assetOwnerId);
  const [forceExtract, setForceExtract] = useState(false);
  const [unreadCount, setUnreadCount] = useState(null);
  const unreadCountRead = useRef(0);
  const [siteDisplay, setSiteDisplay] = useState(null);

  const bgVideoRef = useRef(null);
  const currentVideoIndexRef = useRef(0);
  const activeProjectIdForExtraction = activeProject?.id;
  const activeProjectNameForExtraction = activeProject?.name;
  const extractionOwnerId = isLoggedIn ? currentUser.userId : null;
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
  const recoveringExtraction = Boolean(activePendingExtraction?.taskId
    && (activePendingExtraction.status === 'running' || !activePendingExtraction.status));
  const activeExtractError = extractErrorByProject[activeProject?.id] || null;
  const activeSubjectExtractionStatusMessage = subjectExtractionStatusByProject[activeProject?.id] || '';

  const showToast = useCallback((msg, type = 'warning') => {
    showGlobalToast(msg, type);
  }, []);
  const applyCopiedProject = useCallback((copied, isCurrent, signal) => {
    setProjects(previous => normalizeProjectList([copied, ...previous.filter(item => item.id !== copied.id)]));
    void resolveProjectCover(copied, { signal }).then(preview => {
      if (isCurrent()) setProjects(previous => previous.map(item => item.id === preview.id && item.revision === preview.revision ? preview : item));
    }).catch(error => {
      if (isCurrent()) showToast(error.message, 'warning');
    });
  }, [showToast]);
  const copyDramaProject = useDramaProjectCopy({
    ownerId: assetOwnerId, ready: projectsLoaded, onCopied: applyCopiedProject, notify: showToast,
  });

  // 背景视频循环：播完当前视频后切换到下一个（纯 ref 操作，不触发 React 重渲染）
  const handleVideoEnded = () => {
    const next = (currentVideoIndexRef.current + 1) % BG_VIDEOS.length;
    currentVideoIndexRef.current = next;
    const video = bgVideoRef.current;
    if (!video) return;
    video.src = BG_VIDEOS[next];
    video.load();
    if (!document.hidden) video.play().catch(() => {});
  };

  const handleLogout = async () => {
    try {
      await apiLogout();
    } catch (error) {
      if (error.name !== 'AbortError' && error.status !== 401) showToast(error.message, 'error');
      return;
    }

    projectRouteRestore.cancel();
    cancelProjectRead();
    await draftClear.current;
    localStorage.removeItem('miioo_active_project_id');
    localStorage.removeItem('miioo_active_step');
    localStorage.removeItem('miioo_active_key');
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
    Object.keys(subjectRequestVersions.current).forEach((key) => bumpSubjectRequest(key));
    const subjectVersions = { ...subjectRequestVersions.current };
    Object.keys(subjectInFlight.current).forEach((key) => { subjectInFlight.current[key] = true; });
    const version = ++projectDetailVersion.current;
    const session = getAuthSessionGeneration();
    const isCurrent = () => version === projectDetailVersion.current && session === getAuthSessionGeneration();
    const episodeVersion = episodesEditVersion.current;
    const sameProject = projectDetailOwner.current?.id === projectId && projectDetailOwner.current?.session === session;
    projectDetailOwner.current = { id: projectId, session };
    setProjectRead({ projectId, requestedStep, loading: true, error: '' });
    setEpisodesReadProjectId(null);
    setConfirmedEditingEpisodes([]);
    setIsLoadingProject(!sameProject);
    if (!sameProject) setSubjectPageMeta({
      chars: { nextOffset: null, hasMore: false, loading: true, rawList: [], error: false },
      scenes: { nextOffset: null, hasMore: false, loading: true, rawList: [], error: false },
      props: { nextOffset: null, hasMore: false, loading: true, rawList: [], error: false },
    });
    if (!sameProject) {
      extractionModelRef.current = null;
      setActiveProject(null);
      setProjectOverview(null);
      setActiveStep(requestedStep || 'script');
      setScriptEpisodes([]);
      setForceExtract(false);
      setSharedChars([]);
      setSharedScenes([]);
      setSharedProps([]);
      setEpisodeStatuses({});
      setUnlockedSteps(new Set());
      setSubjectInitialTab('char');
    }
    try {
      const overview = await apiGetProjectOverview(projectId);
      if (!isCurrent()) return;
      setProjectOverview(overview);
      setActiveProject(overview.project);
      setActiveStep(requestedStep || localStorage.getItem(`miioo_active_step_${projectId}`) || 'script');
      const steps = readUnlockedSteps(projectId);
      if (overview.script.stage === 'published' || Object.values(overview.subjects).some(count => count.total > 0)) steps.add('subject');
      if (overview.media.shots.length || overview.episodes.some(episode => ['storyboarded', 'editing', 'edited'].includes(episode.status))) steps.add('storyboard');
      setUnlockedSteps(steps);
      const [cover, episodes, subjects] = await Promise.allSettled([
        resolveProjectCover(overview.project),
        apiGetEpisodes(projectId),
        apiGetSubjects(projectId).then(items => withSubjectPreviews(projectId, items, overview)),
      ]);
      if (!isCurrent()) return;

      if (cover.status === 'fulfilled') {
        setActiveProject(current => current?.id === projectId && current.revision === cover.value.revision ? cover.value : current);
      }
      if (episodes.status === 'fulfilled' && episodeVersion === episodesEditVersion.current) {
        setConfirmedEditingEpisodes(episodes.value);
        setEpisodesReadProjectId(projectId);
        setScriptEpisodes(episodes.value);
      }
      setEpisodeStatuses(buildEpisodeStatusMap(overview, episodes.status === 'fulfilled' ? episodes.value : overview.episodes));
      const lists = [['chars', 'character', setSharedChars], ['scenes', 'scene', setSharedScenes], ['props', 'prop', setSharedProps]];
      for (const [key, kind, setter] of lists) {
        if (!isCurrentSubjectRequest(key, subjectVersions[key], projectId, session)) continue;
        const list = subjects.status === 'fulfilled' ? normalizeSubjects(subjects.value.filter(item => item.kind === kind)) : null;
        if (list) setter(list);
        setSubjectPageMeta(previous => ({ ...previous, [key]: { loading: false, error: list === null } }));
      }
      const failed = [cover, episodes, subjects].filter(result => result.status === 'rejected');
      if (failed.length) {
        setProjectRead({ projectId, requestedStep, loading: false,
          error: failed.map(result => result.reason.message || '部分项目数据读取失败').join('；') });
      }
    } catch (error) {
      if (isCurrent()) setProjectRead({ projectId, requestedStep, loading: false, error: error.message });
    } finally {
      Object.keys(subjectVersions).forEach((key) => {
        if (subjectRequestVersions.current[key] === subjectVersions[key]) subjectInFlight.current[key] = false;
      });
      if (isCurrent()) {
        setIsLoadingProject(false);
        setProjectRead(previous => previous ? { ...previous, loading: false } : previous);
      }
    }
  };

  // 只有成功的项目列表读取会消费恢复目标。接线使用最新的详情加载函数。
  useLayoutEffect(() => {
    restoreProjectRouteRef.current = (projects, session) => {
      const target = projectRouteRestore.consume(projects, session);
      if (!target) return;
      if (target.exists) {
        void loadProjectDetails(target.projectId, target.step);
      } else {
        localStorage.removeItem('miioo_active_project_id');
        localStorage.removeItem('miioo_active_step');
        localStorage.removeItem('miioo_active_key');
      }
    };
    return () => { restoreProjectRouteRef.current = null; };
  });

  // 工作台采用轻量 History 路由，保留现有页面状态和登录边界。
  useEffect(() => {
    const handlePopState = () => {
      const route = readWorkspaceRoute();
      if (route.key === 'assets') setAssetModule(route.module);
      setActiveKey(route.key);
      if (route.key === 'project' && route.projectId) {
        setActiveProject(null);
        setActiveProjectId(null);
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
      setActiveProjectId(null);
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
      if (activeKey !== 'assets' || readWorkspaceRoute().key !== 'assets') return;
    }
    if (canvasRouteId) {
      const currentRoute = readWorkspaceRoute();
      if (currentRoute.key !== 'canvas-detail' || currentRoute.canvasId !== canvasRouteId) {
        updateWorkspaceUrl({ key: 'canvas-detail', canvasId: canvasRouteId });
      }
      return;
    }
    if (activeKey === 'canvas-detail') return;
    if (activeKey === 'assets') {
      const current = readWorkspaceRoute();
      updateWorkspaceUrl({ key: 'assets', module: assetModule }, {
        replace: current.key === 'assets' && current.module === assetModule,
      });
      return;
    }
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
  }, [activeKey, activeProject?.id, activeStep, assetModule, canvasRouteId]);

  useEffect(() => {
    if (window.self !== window.top) return;
    const controller = new AbortController();
    const { signal } = controller;
    const generation = getAuthSessionGeneration();
    const restoreSession = async () => {
      const identity = await apiGetSessionIdentity({ signal });
      if (identity === null) {
        if (signal.aborted || generation !== getAuthSessionGeneration()) return;
        await resetDraftOwner(null);
        if (signal.aborted || generation !== getAuthSessionGeneration()) return;
        clearAuthSession({ notify: hasAuthSession() });
        setProjectsLoaded(true);
        if (sessionAttempt.fromLogin) showToast('登录尚未确认，请重新登录', 'error');
        return;
      }
      const expected = sessionAttempt.expectedIdentity;
      if (expected && (expected.userId !== identity.userId || expected.sessionId !== identity.sessionId)) {
        recheckSession();
        return;
      }
      const profile = await apiGetProfile({ signal });
      if (signal.aborted || generation !== getAuthSessionGeneration()) return;
      if (profile.userId !== identity.userId) {
        if (!expected) throw new Error('登录状态已变化，请重新登录');
        recheckSession();
        return;
      }
      await resetDraftOwner(identity.userId);
      if (signal.aborted || generation !== getAuthSessionGeneration()) return;
      setAuthSession(identity);
      confirmedDraftScope.current = captureCreationDraftScope();
      projectRouteRestore.bindSession(getAuthSessionGeneration());
      setCurrentUser(profile);
      setIsLoggedIn(true);
      setLoginOpen(false);
      void readProjects();
    };
    void restoreSession().catch(error => {
      if (signal.aborted || error.name === 'AbortError' || error.status === 401) return;
      setProjectsLoaded(true);
      showToast(error.message, 'error');
    });
    return () => controller.abort();
  }, [projectRouteRestore, readProjects, resetDraftOwner, recheckSession, sessionAttempt, showToast]);

  useEffect(() => {
    if (window.self !== window.top) return;
    const controller = new AbortController();
    apiGetSiteDisplay({ signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setSiteDisplay(result);
    }).catch(error => {
      if (!controller.signal.aborted && error.name !== 'AbortError' && error.status !== 401) showToast(error.message, 'warning');
    });
    return () => controller.abort();
  }, [showToast]);

  const applyProvider = useCallback((provider) => setApiConfigured(Boolean(provider?.hasKey && provider.enabled)), []);
  const readUnreadCount = useCallback(async ({ signal } = {}) => {
    if (!hasAuthSession()) return;
    const request = ++unreadCountRead.current;
    const current = () => !signal?.aborted && request === unreadCountRead.current;
    try {
      const { unreadCount } = await apiGetUnreadCount({ signal });
      if (current()) setUnreadCount(unreadCount);
    } catch (error) {
      if (current() && error.name !== 'AbortError' && error.status !== 401) showToast(error.message, 'warning');
    }
  }, [showToast]);

  useEffect(() => {
    if (!currentUser.userId) return;
    const controller = new AbortController();
    const { signal } = controller;
    apiGetProvider({ signal }).then(provider => {
      if (!signal.aborted) applyProvider(provider);
    }).catch(error => {
      if (!signal.aborted && error.name !== 'AbortError' && error.status !== 401) showToast(error.message, 'warning');
    });
    void Promise.resolve().then(() => { if (!signal.aborted) return readUnreadCount({ signal }); });
    return () => controller.abort();
  }, [applyProvider, currentUser.userId, readUnreadCount, showToast]);

  useEffect(() => {
    const onMutation = ({ detail }) => {
      if (detail.userId === currentUser.userId && detail.generation === getAuthSessionGeneration()) void readUnreadCount();
    };
    window.addEventListener(CREATION_NOTIFICATIONS_CHANGED, onMutation);
    return () => window.removeEventListener(CREATION_NOTIFICATIONS_CHANGED, onMutation);
  }, [currentUser.userId, readUnreadCount]);

  // 订阅主体缓存更新 —— 当 SubjectPage 修改主体（如更换定稿图）后，分镜页面自动同步最新参考图
  useEffect(() => {
    if (!activeProject?.id) return;
    const pid = activeProject.id;
    const session = getAuthSessionGeneration();
    const isCurrent = () => Boolean(hasAuthSession()) && session === getAuthSessionGeneration()
      && projectDetailOwner.current?.id === pid && projectDetailOwner.current?.session === session;
    // 缓存只有一批数组，没有可靠的游标；不能覆盖多页列表后沿用旧游标。
    // 以通知为刷新信号，重新读取首页并成对更新列表/分页，不合并已删除项。
    const unsubs = [
      ['character', 'chars', setSharedChars],
      ['scene', 'scenes', setSharedScenes],
      ['prop', 'props', setSharedProps],
    ].map(([type, key, setShared]) => subscribe(K.subjects(pid, type), () => {
      if (!isCurrent()) return;
      const version = bumpSubjectRequest(key);
      subjectInFlight.current[key] = true;
      setSubjectPageMeta(prev => ({ ...prev, [key]: { ...prev[key], loading: true } }));
      apiGetSubjectsPage(pid, { type, limit: 20 })
        .then((page) => {
          if (!isCurrentSubjectRequest(key, version, pid, session)) return;
          setShared(normalizeSubjects(page.list));
          setSubjectPageMeta(prev => ({
            ...prev,
            [key]: { nextOffset: page.nextOffset, hasMore: page.hasMore, loading: false, error: false, rawList: page.list },
          }));
        })
        .catch(() => {
          if (!isCurrentSubjectRequest(key, version, pid, session)) return;
          setSubjectPageMeta(prev => ({ ...prev, [key]: { ...prev[key], loading: false, error: true, retryOffset: null } }));
        })
        .finally(() => {
          if (subjectRequestVersions.current[key] === version) subjectInFlight.current[key] = false;
        });
    }));
    return () => unsubs.forEach((fn) => fn());
  }, [activeProject?.id, bumpSubjectRequest, isCurrentSubjectRequest]);

  useEffect(() => {
    const resetSessionView = () => {
      projectRouteRestore.cancel();
      cancelProjectRead();
      projectListVersion.current++;
      setActiveProject(null);
      setActiveProjectId(null);
      setSharedChars([]);
      setSharedScenes([]);
      setSharedProps([]);
      setProjects([]);
      setProjectsError('');
      setProjectsLoaded(true);
      setIsLoggedIn(false);
      setCurrentUser({});
      unreadCountRead.current++;
      setUnreadCount(null);
      setApiConfigured(false);
      setApiConfigOpen(false);
      setNoModelNoticeOpen(false);
      setNotificationCenterOpen(false);
      setProfileOpen(false);
      setWatermarkSettingsOpen(false);
      setCanvasRouteId(null);
    };
    const handleForceLogout = (event) => {
      resetSessionView();
      if (event.detail?.code === 'SESSION_REQUIRED') showToast('请重新登录后再操作', 'warning');
      if (!event.detail) resetDraftOwner(null);
      setLoginOpen(Boolean(event.detail));
    };
    const handleSharedCookieChange = event => {
      if (event.detail === WECHAT_COOKIE_RECHECK && wechatActive.current) {
        deferredWechatRead.current = true;
        return;
      }
      resetSessionView();
      setLoginOpen(false);
      recheckSession();
    };

    const handleProjectAssetsDeleted = (event) => {
      const projectId = event?.detail?.projectId;
      if (!projectId || projectId !== activeProject?.id) return;

      const SUBJECT_LIMIT = 20;
      // subjectType（'character'|'scene'|'prop'）存在时只刷新对应类别，
      // 完全不触碰其它类别的 state —— 删角色不会牵动场景/道具卡片。
      // 缺失（旧事件或非主体资产）时回退刷新全部三类。
      const subjectType = event?.detail?.subjectType;
      const TYPE_TO_KEY = { character: 'chars', scene: 'scenes', prop: 'props' };
      const SETTERS = { chars: setSharedChars, scenes: setSharedScenes, props: setSharedProps };

      const targetTypes = subjectType && TYPE_TO_KEY[subjectType]
        ? [subjectType]
        : ['character', 'scene', 'prop'];

      // 每个请求成功/失败独立处理：失败时保留原 state，不用空数组覆盖，
      // 避免刷新失败导致已有卡片消失。
      targetTypes.forEach((type) => {
        const key = TYPE_TO_KEY[type];
        const version = bumpSubjectRequest(key);
        const session = getAuthSessionGeneration();
        subjectInFlight.current[key] = true;
        setSubjectPageMeta(prev => ({ ...prev, [key]: { ...prev[key], loading: true } }));
        apiGetSubjectsPage(projectId, { type, limit: SUBJECT_LIMIT })
          .then((page) => {
            if (!isCurrentSubjectRequest(key, version, projectId, session)) return;
            SETTERS[key](normalizeSubjects(page.list));
            setSubjectPageMeta((prev) => ({
              ...prev,
              [key]: { nextOffset: page.nextOffset, hasMore: page.hasMore, loading: false, rawList: page.list },
            }));
          })
          .catch((err) => {
            console.error(`资产删除后刷新主体数据失败（${type}）:`, err);
            if (isCurrentSubjectRequest(key, version, projectId, session)) {
              setSubjectPageMeta(prev => ({ ...prev, [key]: { ...prev[key], loading: false, error: true, retryOffset: null } }));
            }
          })
          .finally(() => {
            if (subjectRequestVersions.current[key] === version) subjectInFlight.current[key] = false;
          });
      });
    };

    window.addEventListener('auth:logout', handleForceLogout);
    window.addEventListener(SHARED_COOKIE_SESSION_EVENT, handleSharedCookieChange);
    window.addEventListener('project-assets:deleted', handleProjectAssetsDeleted);
    return () => {
      window.removeEventListener('auth:logout', handleForceLogout);
      window.removeEventListener(SHARED_COOKIE_SESSION_EVENT, handleSharedCookieChange);
      window.removeEventListener('project-assets:deleted', handleProjectAssetsDeleted);
    };
  }, [activeProject?.id, projectRouteRestore, cancelProjectRead, bumpSubjectRequest, isCurrentSubjectRequest, resetDraftOwner, recheckSession, showToast]);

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

  const retrySubjects = useCallback(async (kind, { report = false } = {}) => {
    const key = kind === 'character' ? 'chars' : kind === 'scene' ? 'scenes' : 'props';
    const projectId = activeProjectIdForExtraction;
    if (!projectId) return;
    const version = bumpSubjectRequest(key);
    const session = getAuthSessionGeneration();
    subjectInFlight.current[key] = true;
    setSubjectPageMeta(previous => ({ ...previous, [key]: { ...previous[key], loading: true } }));
    const current = () => isCurrentSubjectRequest(key, version, projectId, session);
    try {
      const overview = await apiGetProjectOverview(projectId);
      const page = await apiGetSubjectsPage(projectId, { type: kind, overview });
      if (!current()) return;
      const setShared = key === 'chars' ? setSharedChars : key === 'scenes' ? setSharedScenes : setSharedProps;
      setShared(normalizeSubjects(page.list));
      setProjectOverview(overview);
      setSubjectPageMeta(previous => ({ ...previous, [key]: { loading: false, error: false } }));
      return true;
    } catch (error) {
      if (current()) {
        setSubjectPageMeta(previous => ({ ...previous, [key]: { loading: false, error: true } }));
        if (report) throw error;
        showToast(error.message, 'error');
      }
    } finally {
      if (subjectRequestVersions.current[key] === version) subjectInFlight.current[key] = false;
    }
  }, [activeProjectIdForExtraction, bumpSubjectRequest, isCurrentSubjectRequest, showToast]);

  const handleExtractSubjects = useCallback(async (selectedEpisodeIds) => {
    const projectId = activeProjectIdForExtraction;
    const ownerId = extractionOwnerId;
    const session = getAuthSessionGeneration();
    if (!projectId || !ownerId || !hasAuthSession() || extractingSubjectsRef.current[projectId]?.session === session) return;
    const controller = new AbortController();
    const run = { session, controller };
    extractingSubjectsRef.current[projectId] = run;
    const current = () => extractionMountedRef.current && session === getAuthSessionGeneration()
      && extractingSubjectsRef.current[projectId] === run;
    setSubjectExtractionByProject(previous => ({ ...previous, [projectId]: session }));
    setSubjectExtractionStatusByProject(previous => ({ ...previous, [projectId]: '正在提取主体…' }));
    setExtractErrorByProject(previous => ({ ...previous, [projectId]: null }));
    const signal = controller.signal;
    let pending = readPendingSubjectExtraction(projectId, ownerId);
    try {
      if (pending?.phase !== 'results') {
        let accepted;
        if (pending?.taskId && pending.status !== 'failed') {
          accepted = await apiGetScriptTask(projectId, pending.taskId, { signal });
        } else if (['submitting', 'unknown'].includes(pending?.status)) {
          if (!pending.input) throw new Error(pending.error || '原主体任务结果待确认，请勿重复提交');
          accepted = await apiExtractSubjectsByEpisodes(projectId, { ...pending.input, signal });
        } else {
          const [workspace, episodes] = await Promise.all([
            apiGetScriptWorkspace(projectId, { signal }), apiGetEpisodes(projectId, { signal }),
          ]);
          const ids = episodes.filter(episode => episode.text.trim()
            && (!selectedEpisodeIds || selectedEpisodeIds.includes(episode.id))).map(episode => episode.id);
          if (!ids.length) throw new Error('请先发布剧本或保存正式分集正文');
          if (ids.length > 10) throw new Error('一次最多提取 10 个分集，请在主体页选择分集');
          let modelRef = extractionModelRef.current;
          if (!modelRef) {
            const models = await apiListModels({ category: 'chat', signal });
            modelRef = models.find(item => item.runnable && item.isDefault)?.modelRef;
          }
          if (!modelRef) throw new Error('请选择可用的默认对话模型');
          if (!current()) return;
          const input = { requestId: crypto.randomUUID(), sourceRevision: workspace.revision, episodeIds: ids, modelRef };
          pending = { phase: 'subject', status: 'submitting', input, createdAt: Date.now() };
          writePendingSubjectExtraction(projectId, ownerId, pending);
          accepted = await apiExtractSubjectsByEpisodes(projectId, { ...input, signal });
        }
        if (!current()) return;
        pending = { ...pending, phase: 'subject', taskId: accepted.id, status: 'running' };
        writePendingSubjectExtraction(projectId, ownerId, pending);
        await followDramaWork(accepted, (id, options) => apiGetScriptTask(projectId, id, options), { label: '主体提取', signal });
        if (!current()) return;
        pending = { ...pending, phase: 'results', status: 'paused' };
        writePendingSubjectExtraction(projectId, ownerId, pending);
      }

      if (projectDetailOwner.current?.id === projectId && current()) {
        const [overview, episodes, subjects] = await Promise.all([
          apiGetProjectOverview(projectId, { signal }),
          apiGetEpisodes(projectId, { signal }),
          apiGetSubjects(projectId, { signal }),
        ]);
        const list = normalizeSubjects(await withSubjectPreviews(projectId, subjects, overview, { signal }));
        if (projectDetailOwner.current?.id === projectId && current()) {
          setSharedChars(list.filter(subject => subject.kind === 'character'));
          setSharedScenes(list.filter(subject => subject.kind === 'scene'));
          setSharedProps(list.filter(subject => subject.kind === 'prop'));
          setProjectOverview(overview);
          setScriptEpisodes(episodes);
          setConfirmedEditingEpisodes(episodes);
          setEpisodesReadProjectId(projectId);
          setForceExtract(false);
        }
      }
      if (current()) clearPendingSubjectExtraction(projectId, ownerId);
      if (current()) showToast(`「${activeProjectNameForExtraction}」主体提取完成`, 'success');
    } catch (error) {
      if (!current()) return;
      const lostAcknowledgement = pending?.status === 'submitting' && (error.isNetworkError || error.status >= 500);
      const unknown = lostAcknowledgement || error.state === 'unknown' || pending?.status === 'unknown';
      const status = unknown ? 'unknown' : pending?.taskId && !error.taskTerminal ? 'paused' : 'failed';
      const message = lostAcknowledgement ? '原主体任务结果待确认，请勿重复提交' : error.message;
      if (pending) {
        try { writePendingSubjectExtraction(projectId, ownerId, { ...pending, status, error: message }); }
        catch (storageError) { showToast(storageError.message, 'error'); }
      }
      setExtractErrorByProject(previous => ({ ...previous, [projectId]: message }));
      showToast(message, 'error');
    } finally {
      if (current()) {
        setSubjectExtractionByProject(previous => ({ ...previous, [projectId]: null }));
        setSubjectExtractionStatusByProject(previous => ({ ...previous, [projectId]: '' }));
      }
      if (extractingSubjectsRef.current[projectId] === run) delete extractingSubjectsRef.current[projectId];
    }
  }, [activeProjectIdForExtraction, activeProjectNameForExtraction, extractionOwnerId, showToast]);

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
      setGenerateError(pendingGeneration.error || '上次提交结果尚未确认，请先核对后台任务，勿重复生成');
      setGenerateErrorProjectId(projectId);
      setIsGeneratingStoryboards(true);
      generatingStoryboardsRef.current = false;
      return;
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
      const freshEpisodes = await apiGetEpisodes(projectId);
      if (!isCurrent()) return;
      if (!taskId && !freshEpisodes.length) throw new Error('请先在剧本页发布正式分集');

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
        ? await apiGetTask(taskId)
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
        const t = await apiGetTask(taskId);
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
      if (['failed', 'error', 'cancelled', 'canceled'].includes(finalStatus)) {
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
        setIsGeneratingStoryboards(Boolean(remaining && remaining.status !== 'failed'));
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
        setIsGeneratingStoryboards(pending.status !== 'failed');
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

  const handleScriptPublished = useCallback((projectId, episodes) => {
    const session = getAuthSessionGeneration();
    const current = () => projectDetailOwner.current?.id === projectId && projectDetailOwner.current?.session === session
      && session === getAuthSessionGeneration();
    if (!current()) return;
    setConfirmedEditingEpisodes(episodes);
    setEpisodesReadProjectId(projectId);
    void apiGetProjectOverview(projectId).then(overview => {
      if (current()) setProjectOverview(overview);
    }).catch(error => { if (current()) showToast(error.message, 'error'); });
  }, [showToast]);

  const handleNavChange = (key, module = 'history') => {
    cancelProjectRead();
    if (key === 'assets') setAssetModule(module);
    setActiveKey(key);
    setCanvasRouteId(null);
    if (key === 'canvas') updateWorkspaceUrl({ key: 'canvas' });
    setActiveProject(null);
    setActiveProjectId(null);
    setForceExtract(false);
    localStorage.removeItem('miioo_active_project_id');
    localStorage.removeItem('miioo_active_step');
          localStorage.removeItem('miioo_active_key');

    // 每次切到项目列表都从后端拉取最新数据
    if (key === 'project') {
      readProjects();
    }
  };

  const handleCreateCanvas = canvasProjects.create;

  const showApiBubble = !apiConfigOpen && (!isLoggedIn || (isLoggedIn && !apiConfigured));

  const communityQr = siteDisplay?.communityQr;
  const bottomNavItems = useMemo(() => BOTTOM_NAV_ITEMS
    .filter(item => item.key !== 'apps' || communityQr?.isEnabled)
    .map((item) => {
      if (item.key === 'apps') {
        return { ...item, popup: ({ anchorLeft }) => <QRCodePopup anchorLeft={anchorLeft} imageUrl={communityQr.imageUrl} /> };
      }
      if (item.key === 'notifications' && unreadCount !== null) {
        return { ...item, tooltip: `消息中心（${unreadCount} 条未读）` };
      }
      if (item.key === 'menu') {
        return { ...item, popup: ({ close }) => (
          <MoreOptionsMenu close={close} setWatermarkSettingsOpen={() => {
            if (hasAuthSession()) setWatermarkSettingsOpen(true);
            else setLoginOpen(true);
          }} />
        ) };
      }
      if (item.key === 'api' && showApiBubble) return { ...item, bubble: <ApiConfigBubble /> };
      return item;
    }), [communityQr, showApiBubble, unreadCount]);

  const handleBottomNavChange = (key) => {
    if (key === 'api') {
      if (!isLoggedIn) { setLoginOpen(true); return; }
      setBottomActiveKey(null);
      setApiConfigOpen(true);
      return;
    }
    if (key === 'notifications') {
      if (!isLoggedIn) { setLoginOpen(true); return; }
      setBottomActiveKey(null);
      setNotificationCenterOpen(true);
      return;
    }

    setBottomActiveKey((prev) => (prev === key ? null : key));
  };

  const handleProjectCreated = (project) => {
    setProjects(previous => normalizeProjectList([project, ...previous]));
    setActiveKey('project');
    void loadProjectDetails(project.id, 'script');
  };

  const updateDramaProject = (project, changes) => {
    const generation = getAuthSessionGeneration();
    return enqueueProjectSave(project.id, async () => {
      if (generation !== getAuthSessionGeneration()) throw new DOMException('登录状态已变化', 'AbortError');
      const saved = projectWritesRef.current.get(project.id);
      const baseRevision = saved?.generation === generation ? Math.max(saved.revision, project.revision) : project.revision;
      const updated = await apiUpdateProject(project.id, { ...changes, baseRevision });
      projectWritesRef.current.set(project.id, { revision: updated.revision, generation });
      setActiveProject(current => applyProjectSave(current, project.id, updated));
      setProjects(previous => previous.map(item => applyProjectSave(item, project.id, updated)));
      if (changes.coverAssetId !== undefined) {
        try {
          const resolved = await resolveProjectCover(updated);
          if (generation !== getAuthSessionGeneration()) return;
          const applyCover = item => item?.revision === resolved.revision ? applyProjectSave(item, project.id, resolved) : item;
          setActiveProject(applyCover);
          setProjects(previous => previous.map(applyCover));
        } catch (error) {
          if (generation === getAuthSessionGeneration()) showToast(error.message, 'warning');
        }
      }
    });
  };

  const archiveDramaProject = async project => {
    const generation = getAuthSessionGeneration();
    await apiDeleteProject(project.id, { baseRevision: project.revision });
    if (generation === getAuthSessionGeneration()) setProjects(previous => previous.filter(item => item.id !== project.id));
  };

  if (window.self !== window.top) {
    return null;
  }

  const assetOverlays = (
    <>
      <AssetDownloadProgress state={downloads.state} onDismiss={downloads.dismiss} onSave={downloads.save} onRetry={downloads.retry} />
      <StorageUsageReminderModal usage={storage.reminder} error={storage.reminderError}
        onRetry={storage.acknowledge} onClose={storage.dismissReminder} onManageAssets={() => {
          storage.dismissReminder();
          handleNavChange('assets');
        }} />
    </>
  );

  if (canvasRouteId) {
    return <><CanvasPage key={`${canvasRouteId}:${getAuthSessionGeneration()}`} canvasId={canvasRouteId} onSelectCanvas={(id) => {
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
    }} />{assetOverlays}</>;
  }

  return (
    <div className="[font-synthesis:none] overflow-clip w-screen h-screen relative bg-neutral-400 antialiased">
      <HomeBackground
        isHome={activeKey === 'home'}
        videoRef={bgVideoRef}
        videoSrc={BG_VIDEOS[0]}
        onVideoEnded={handleVideoEnded}
      />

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
          storageUsage={storage.usage}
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
          storageUsage={storage.usage}
          onGoToAssets={() => handleNavChange('assets')}
          onLogoClick={() => {
            cancelProjectRead();
            setActiveProject(null);
            setActiveProjectId(null);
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
              <>
                {siteDisplay?.banner.isEnabled && (
                  <img src={siteDisplay.banner.imageUrl} alt="站点横幅"
                    className="absolute left-1/2 top-[16px] max-h-[120px] max-w-[min(720px,90%)] -translate-x-1/2 rounded-medium object-contain" />
                )}
                <HomeSloganText />
                <StartCreationButton onClick={() => {
                  if (!isLoggedIn) { setLoginOpen(true); return; }
                  setNewProjectOpen(true);
                }} />
              </>
            )}
            {activeKey === 'canvas' && (
              <ProjectList
                key="canvas" title="自由画布项目"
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
            {activeKey === 'project' && projectRead && (
              <RemoteReadStatus loading={projectRead.loading} centered error={projectRead.error}
                onRetry={() => loadProjectDetails(projectRead.projectId, projectRead.requestedStep)} />
            )}
            {activeKey === 'project' && isLoadingProject && !projectRead && (
              <div style={{ width: '100%', height: '100%', minHeight: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <DotsLoading size={6} color="#2DC3E1" gap={5} />
              </div>
            )}
            {activeKey === 'project' && !activeProject && !isLoadingProject && (
              <ProjectList
                key="project" title="工作流项目"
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
                onRenameProject={(_projectId, name, project) => updateDramaProject(project, { name })}
                onCopyProject={copyDramaProject}
                onDeleteProject={(_projectId, project) => archiveDramaProject(project)}
                archiveProjects
              />
            )}
            {activeKey === 'project' && activeProject && activeStep !== 'subject' && activeStep !== 'storyboard' && activeStep !== 'edit' && (
              <GlobalSettings
                key={`${activeProject.id}:${isLoggedIn ? currentUser.userId || '' : ''}`}
                ownerId={isLoggedIn ? currentUser.userId : null}
                projectId={activeProject.id}
                projectName={activeProject.name}
                projectDescription={activeProject.description}
                projectCoverUrl={activeProject.cover}
                projectRatio={activeProject.aspectRatio}
                projectStyle={activeProject.visualStyle}
                projectCreationType={activeProject.creationMode}
                projectRevision={activeProject.revision}
                projectNarratorVoiceRef={activeProject.narratorVoiceRef}
                projectOverview={projectOverview}
                onProjectUpdate={(updates, baseRevision) => updateDramaProject({ ...activeProject, revision: baseRevision }, updates)}
                onBack={() => {
                  cancelProjectRead();
                  setActiveProject(null);
                  setActiveProjectId(null);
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
                chars={sharedChars ?? []}
                scenes={sharedScenes ?? []}
                props={sharedProps ?? []}
                episodes={scriptEpisodes}
                onEpisodesChange={items => handleScriptEpisodesChange(activeProject.id, items)}
                onGoToSubject={(tab, options = {}) => {
                  setSubjectInitialTab(tab ?? 'char');
                  extractionModelRef.current = options.modelRef;
                  setForceExtract(!options.fromOverview);
                  handleUnlockStep('subject');
                  setActiveStep('subject');
                }}
                onGoToEdit={(_episodeIndex, episode) => {
                  if (!isEpisodeEditingUnlocked(episode)) return;
                  window.history.pushState({}, '', '/project/' + encodeURIComponent(activeProject.id) + '/edit?episode_id=' + encodeURIComponent(episode.id));
                  setEditEntry({ projectId: activeProject.id, episodeId: episode.id });
                  setActiveStep('edit');
                }}
                onGoToStoryboard={(episodeIndex) => {
                  setStoryboardInitialEpisodeIndex(episodeIndex);
                  handleUnlockStep('storyboard');
                  setActiveStep('storyboard');
                }}
                onScriptPublished={items => handleScriptPublished(activeProject.id, items)}
                episodeStatuses={displayEpisodeStatuses}
              />
            )}
            {activeKey === 'project' && activeProject && activeStep === 'subject' && (
              <SubjectPage
                key={`${activeProject.id}:${isLoggedIn ? currentUser.userId || '' : ''}`}
                ownerId={isLoggedIn ? currentUser.userId : null}
                onRefreshSubjects={(projectId, session) => {
                  if (!hasAuthSession() || getAuthSessionGeneration() !== session
                    || projectDetailOwner.current?.id !== projectId
                    || projectDetailOwner.current?.session !== session) return;
                  return Promise.all(['character', 'scene', 'prop'].map(type => retrySubjects(type, { report: true })));
                }}
                projectRatio={activeProject.aspectRatio}
                projectId={activeProject.id}
                projectName={activeProject.name}
                onDownloadHistory={historyId => downloads.start({ source: { kind: 'generation_history', historyId } })}
                onGoToSeedanceLiveMaterials={() => handleNavChange('assets', 'seedance')}
                onBack={() => {
                  cancelProjectRead();
                  setActiveProject(null);
                  setActiveProjectId(null);
                  setForceExtract(false);
                  localStorage.removeItem('miioo_active_project_id');
                  localStorage.removeItem('miioo_active_step');
          localStorage.removeItem('miioo_active_key');
                }}
                projectRevision={activeProject.revision}
                archived={activeProject.status === 'archived'}
                onExtractSelected={handleExtractSubjects}
                episodes={confirmedEditingEpisodes}
                onUnlockStep={handleUnlockStep}
                initialTab={subjectInitialTab}
                chars={sharedChars}
                onCharsChange={setSharedChars}
                scenes={sharedScenes}
                onScenesChange={setSharedScenes}
                props={sharedProps}
                onPropsChange={setSharedProps}
                subjectsLoading={subjectPageMeta.chars.loading || subjectPageMeta.scenes.loading || subjectPageMeta.props.loading}
                isExtractingSubjects={subjectExtractionByProject[activeProject.id] === getAuthSessionGeneration() || recoveringExtraction}
                subjectExtractionStatusMessage={activeSubjectExtractionStatusMessage}
                isStoryboardGenerated={unlockedSteps.has('storyboard')}
                onStartStoryboard={() => {
                  handleUnlockStep('storyboard');
                  handleGenerateStoryboards();
                  setActiveStep('storyboard');
                }}
                onRegenerateStoryboard={handleRegenerateStoryboardsFromSubject}
                onExtractSubjects={(forceExtract || recoveringExtraction)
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
                charsLoadError={!!subjectPageMeta.chars.error}
                scenesLoadError={!!subjectPageMeta.scenes.error}
                propsLoadError={!!subjectPageMeta.props.error}
                onRetryChars={() => retrySubjects('character')}
                onRetryScenes={() => retrySubjects('scene')}
                onRetryProps={() => retrySubjects('prop')}
              />
            )}
            {activeKey === 'project' && activeProject && activeStep === 'storyboard' && (
              <StoryboardPage
                ownerId={isLoggedIn ? currentUser.userId : null}
                projectId={activeProject.id}
                projectName={activeProject.name}
                projectRatio={activeProject.aspectRatio}
                chars={sharedChars ?? []}
                scenes={sharedScenes ?? []}
                props={sharedProps ?? []}
                episodes={scriptEpisodes}
                initialEpisodeIndex={storyboardInitialEpisodeIndex}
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
                key={assetOwnerId || 'guest'}
                ownerId={assetOwnerId}
                module={assetModule}
                onModuleChange={setAssetModule}
                onLogin={() => setLoginOpen(true)}
                storageUsage={storage.usage}
                storageError={storage.error}
                onRefreshStorage={storage.refresh}
                onDownload={downloads.start}
                onOpenCanvas={openCanvas}
                downloading={downloads.state?.status === 'working' || downloads.state?.saving}
              />
            )}
            <div style={{ display: activeKey === 'create' ? 'flex' : 'none', flexDirection: 'column', position: 'absolute', inset: 0 }}>
              <CreationPage
                key={isLoggedIn ? currentUser.userId : 'guest'}
                ownerId={isLoggedIn ? currentUser.userId : null}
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

      <LoginModal open={loginOpen} onClose={closeLogin} onSuccess={completeLogin}
        onWechatActivity={setWechatActivity} onRecheckSession={recheckSession} />
      <ApiConfigModal open={apiConfigOpen} onClose={() => setApiConfigOpen(false)} onConfigured={applyProvider} />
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
      {isLoggedIn && currentUser.userId && <SystemAnnouncementModal key={currentUser.userId} userId={currentUser.userId} showToast={showToast} onViewAll={() => setNotificationCenterOpen('system')} />}
      <NotificationCenterModal
        key={`${isLoggedIn}:${currentUser.userId || ''}:${notificationCenterOpen}`}
        userId={isLoggedIn ? currentUser.userId : null}
        unreadCount={unreadCount}
        open={Boolean(notificationCenterOpen)} initialTab={notificationCenterOpen === 'system' ? 'system' : 'creation'}
        onClose={() => setNotificationCenterOpen(false)}
        showToast={showToast}
      />
      <ProfileModal
        open={profileOpen}
        onClose={() => setProfileOpen(false)}
        onProfileUpdated={(updated) => setCurrentUser(prev => ({ ...prev, ...updated }))}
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
      {assetOverlays}
    </div>
  );
}
