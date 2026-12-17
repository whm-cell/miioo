/**
 * @file ScriptPage.jsx
 * @structure-index
 *   错误反馈、下载命名、蓝图请求和分镜来源  L45–L72
 *   页面入口、对话和编排状态  L74–L131
 *   工作区读取、任务恢复及操作释放  L133–L269
 *   重读、操作边界、默认模型和重新打开  L271–L309
 *   确认、失败分集恢复、蓝图、发布与进入主体  L311–L551
 *   原件导入、并行读回、对话发送和下载  L553–L673
 *   编排操作、对话输入和确认弹窗  L674–L846
 *
 * 更新记录  2026-12-17 编排、导入和恢复沿原错误位显示公开说明。
 *   2026-12-03 保留输入卡、消息区和结构编排。接入私有导入、原轮次采纳及不可变修订恢复。
 *   2026-12-03 移除整稿和修订工具条，发布成功后进入主体。大纲随工作区快照读取。
 *   2026-12-04 截断回执提示手动续写，保留有效主稿、编排和已采用的集数及时长。
 *   2026-12-04 对话手选限于发送，结构任务读取当前默认，发布直接提交已有编排。2026-12-10 结构任务从聚合目录取默认。
 *   2026-12-13 已发布分镜表可直接进入主体，保留修改后发布与中断恢复。导入错误统一提示。
 *   2026-12-14 分镜表导入后梳理蓝图，支持原任务续接、内联重试和返回入口后延迟重开。
 *   2026-12-14 预检通过即提示导入，分镜表导入后并行读取工作区、分集和模型目录。
 */
import { useState, useRef, useEffect, useCallback } from 'react';
import {
  apiGetEpisodes, apiGetScriptTask, apiGetScriptWorkspace,
  apiImportStoryboardXlsx, apiPatchScriptStructure, apiPublishScriptStructure,
  apiReopenScriptDialogue, apiUploadScriptWorkspace,
} from '../api/subject.js';
import { apiDownloadDramaAsset } from '../api/project.js';
import { apiGetModels, resolveEffectiveDefaultModel } from '../api/config.js';
import { followDramaWork } from '../api/dramaRequest.js';
import { getAuthSessionGeneration } from '../api/request.js';
import { rememberScriptView, restoreScriptView } from '../utils/ScriptViewPreference.js';
import { openScriptTaskJournal, readActiveScriptTask, readOrSubmitScriptTask } from '../utils/DramaScriptTasks.js';
import { dramaDefaultChatModelError } from '../utils/DramaDefaultChatModel.js';
import { resolvePublicErrorMessage } from '../utils/ProviderModelMessages.js';
import { scriptOutlineView } from '../utils/DramaScriptView.js';
import { useScriptDialogue } from '../hooks/useScriptDialogue.js';
import { Button } from '../components/ui';
import ConfirmDialog from '../components/ConfirmDialog';
import { InputCard, ScriptEmptyState, ScriptMessageArea, ScriptOutlineLoading, ScriptOutlineWorkspace, ScriptModifyConfirmModal } from '../components/script';
import ScriptEpisodeRecovery from '../components/script/ScriptEpisodeRecovery.jsx';
import { showGlobalToast } from '../stores/toastStore';
import { downloadBlob } from '../utils/downloadBlob';
import { startDownloadFeedback, triggerAnchorDownload } from '../utils/downloadFeedback';

const FONT = "'AlibabaPuHuiTi_2_55_Regular','Alibaba_PuHuiTi_2.0',system-ui,sans-serif";
const SCRIPT_ERRORS = {
  IMPORT_INVALID: '导入内容无效，请检查文件格式和必填内容',
  REVISION_CONFLICT: '剧本版本已更新，请重新读取后再试',
  SCRIPT_PUBLISHED: '剧本已发布，请返回对话或进入修改后再试',
  SCRIPT_REQUIRED: '请先生成或导入剧本正文',
  SCRIPT_TOO_LARGE: '剧本正文按 UTF-8 编码不能超过 256 KiB',
  STRUCTURE_REQUIRED: '请先完成剧本编排再发布',
};

function scriptErrorMessage(error) {
  if (error.isNetworkError) return '网络异常，请检查连接后重试';
  if (!error.status && !error.result && error.code === 'REVISION_CONFLICT') return SCRIPT_ERRORS.REVISION_CONFLICT;
  return resolvePublicErrorMessage({ code: error.code, message: error.isFallbackMessage ? undefined : error.message,
    overrides: SCRIPT_ERRORS, fallback: '剧本处理失败，请检查输入后重试' });
}

function scriptFileName(value, fallback = '剧本') {
  return value.trim().replace(/[\\/:*?"<>|]/g, '_') || fallback;
}

function storyboardBlueprintIntent(params) {
  return { action: 'script_blueprint_refresh', input: { ...params, requestId: crypto.randomUUID() } };
}

function publishedStoryboard(workspace) {
  if (workspace?.stage === 'published') return workspace.sources.find(source => source.kind === 'xlsx_import');
}

export default function ScriptPage({
  projectId, ownerId, projectName = '', projectVisualStyle, projectVisualStyleLabel,
  projectAspectRatio, projectCreationType, onGoToSubject, onEpisodesChange, onScriptPublished,
  isSubjectUnlocked = false, archived = false,
}) {
  const [workspace, setWorkspace] = useState(null);
  const [workspaceError, setWorkspaceError] = useState('');
  const [workspaceRetry, setWorkspaceRetry] = useState(0);
  const [scriptOutlineMode, setScriptOutlineModeRaw] = useState(false);
  const [outlineFailure, setOutlineFailure] = useState(null);
  const [loadingStage, setLoadingStage] = useState(null);
  const [episodeActionError, setEpisodeActionError] = useState('');
  const [failedEpisodeTask, setFailedEpisodeTask] = useState(null);
  const [busy, setBusy] = useState(false);
  const [reopeningDialogue, setReopeningDialogue] = useState(false);
  const [modifyConfirmOpen, setModifyConfirmOpen] = useState(false);
  const [scriptModificationMode, setScriptModificationMode] = useState(false);
  const [downstreamConfirm, setDownstreamConfirm] = useState(null);
  const [inputRestoreText, setInputRestoreText] = useState('');
  const [scriptInputFile, setScriptInputFile] = useState(null);
  const [storyboardInputFile, setStoryboardInputFile] = useState(null);
  const [selectedModel, setSelectedModel] = useState(null);
  const [chosenEpisodeCount, setEpisodeCount] = useState();
  const [chosenEpisodeDuration, setEpisodeDuration] = useState();
  const scopeRef = useRef(null);
  const operationRef = useRef(null);
  const workspaceRef = useRef(null);
  const taskRef = useRef(null);
  const publicationRef = useRef(null);
  const scriptContentContainerRef = useRef(null);

  const authGeneration = getAuthSessionGeneration();
  const dialogue = useScriptDialogue(projectId, ownerId, authGeneration);
  const adoptedSettings = workspace?.dialogueSettings;
  const defaultEpisodeCount = dialogue.retryInput ? dialogue.retryInput.episodeCount : adoptedSettings?.episodeCount;
  const defaultEpisodeDuration = dialogue.retryInput ? dialogue.retryInput.episodeDuration : adoptedSettings?.episodeDurationSeconds;
  const episodeCount = chosenEpisodeCount === undefined ? defaultEpisodeCount ?? null : chosenEpisodeCount;
  const episodeDuration = chosenEpisodeDuration === undefined ? defaultEpisodeDuration ?? null : chosenEpisodeDuration;
  const restoreText = inputRestoreText || dialogue.retryInput?.text || '';
  const scriptContent = workspace?.text ?? '';
  const episodeProgress = failedEpisodeTask?.scriptProgress;
  const canRecoverEpisodes = Boolean(episodeProgress?.canRecover && failedEpisodeTask.baseRevision === workspace?.revision);
  const scriptOutlineData = scriptOutlineView(workspace?.structure?.data ?? workspace?.structure?.publishedData,
    workspace?.revision);
  const outlineIsSnapshot = Boolean(workspace?.structure?.publishedData && !workspace.structure.data);
  const outlineLocked = isSubjectUnlocked && !scriptModificationMode;
  const pendingTurn = dialogue.pendingAdoption && dialogue.pendingAdoption.conversationId === workspace?.conversationId
    && !dialogue.activeMessageId ? dialogue.pendingAdoption : null;
  const hasStarted = Boolean(scriptContent || workspace?.conversationId || dialogue.activeMessageId || dialogue.messages.length || dialogue.receipt);
  const draftMessages = scriptContent ? [{ id: 'saved-script', role: 'assistant', content: scriptContent, status: 'completed' }] : [];
  const storyboardSource = publishedStoryboard(workspace);
  const storyboardFileName = storyboardSource?.filename;
  const isStoryboard = Boolean(storyboardSource);
  const storyboardOnly = isStoryboard && !scriptContent.trim() && !workspace.conversationId;
  const hideEpisodeActions = outlineLocked || outlineIsSnapshot || (workspace?.stage === 'published' && !scriptModificationMode);
  const hideBlueprintActions = isStoryboard ? archived || outlineIsSnapshot : hideEpisodeActions;
  const blockingOutlineError = !isStoryboard && outlineFailure;
  const scriptOutlineLoading = loadingStage !== null && loadingStage !== 'script-import';

  const signal = useCallback(() => scopeRef.current?.signal, []);
  const isCurrent = useCallback(controller => scopeRef.current === controller && !controller.signal.aborted
    && controller.authGeneration === getAuthSessionGeneration(), []);

  const setScriptOutlineMode = useCallback((outline) => {
    rememberScriptView(projectId, outline);
    setScriptOutlineModeRaw(outline);
  }, [projectId]);

  const applyWorkspace = useCallback((result) => {
    workspaceRef.current = result;
    setWorkspace(result);
  }, []);

  const readWorkspace = useCallback(async controller => {
    const result = await apiGetScriptWorkspace(projectId, { signal: controller.signal });
    if (!isCurrent(controller)) throw new DOMException('页面已切换', 'AbortError');
    applyWorkspace(result);
    return result;
  }, [applyWorkspace, isCurrent, projectId]);

  const adoptDialogue = dialogue.adopt;
  const adoptCompletedTurn = useCallback(async (latest, receipt, controller) => {
    if (!latest.conversationId || latest.conversationId !== receipt.conversationId) throw new Error('工作区与本轮剧本对话不符，请重新读取');
    const { workspace: adopted, truncation } = await adoptDialogue(receipt, latest, { signal: controller.signal });
    if (!isCurrent(controller)) throw new DOMException('页面已切换', 'AbortError');
    applyWorkspace(adopted);
    if (truncation?.reason === 'max-tokens') {
      showGlobalToast('本轮回复已达输出上限，已保留在对话中。需要续写时，请在输入框发送“继续写”。', 'warning');
    }
    return adopted;
  }, [adoptDialogue, applyWorkspace, isCurrent]);

  const applyCompletedDialogue = useCallback(async (receipt, controller) => {
    try {
      const latest = await readWorkspace(controller);
      await adoptCompletedTurn(latest, receipt, controller);
    } catch (error) {
      if (isCurrent(controller)) setWorkspaceError(scriptErrorMessage(error));
    }
  }, [adoptCompletedTurn, isCurrent, readWorkspace]);

  const followTask = useCallback(async (accepted, controller, journal) => {
    if (!isCurrent(controller)) throw new DOMException('页面已切换', 'AbortError');
    taskRef.current = accepted;
    setFailedEpisodeTask(null);
    try {
      await followDramaWork(accepted, (taskId, options) => apiGetScriptTask(projectId, taskId, options), {
        signal: controller.signal, label: '剧本结构任务',
      });
      await readWorkspace(controller);
      taskRef.current = null;
      journal.clear();
    } catch (error) {
      if (isCurrent(controller)) {
        const failed = error.result;
        const progress = failed?.scriptProgress;
        setFailedEpisodeTask(progress ? failed : null);
        if (error.taskTerminal) {
          if (progress?.canRecover && failed.baseRevision === workspaceRef.current?.revision) {
            taskRef.current = failed;
            if (!journal.read()) journal.save({ action: failed.action, taskId: failed.id,
              input: { baseRevision: failed.baseRevision, requestId: failed.requestId, modelRef: failed.modelRef } });
          } else {
            taskRef.current = null;
            journal.clear();
          }
        }
      }
      throw error;
    }
  }, [isCurrent, projectId, readWorkspace]);

  const releaseOperation = useCallback(controller => {
    if (operationRef.current !== controller) return;
    operationRef.current = null;
    setBusy(false);
    setLoadingStage(null);
    setReopeningDialogue(false);
  }, []);

  const restoreDialogue = dialogue.restore;
  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    controller.authGeneration = authGeneration;
    scopeRef.current = controller;
    const load = async () => {
      const result = await readWorkspace(controller);
      if (!isCurrent(controller)) return;
      const journal = openScriptTaskJournal(ownerId, projectId);
      const saved = journal.read();
      const storyboard = publishedStoryboard(result);
      setScriptOutlineModeRaw(Boolean(saved) || restoreScriptView(projectId, Boolean(result.structure?.data
        || result.structure?.publishedData || result.activeTasks.length)));
      const taskStage = storyboard ? 'blueprint' : 'outline';
      setLoadingStage(saved ? taskStage : storyboard && result.activeTasks.length ? 'checking' : null);
      setOutlineFailure(null);
      setWorkspaceError('');
      if (result.conversationId) {
        void restoreDialogue(result.conversationId, controller.signal).catch(error => {
          if (isCurrent(controller)) setWorkspaceError(error.message);
        });
      }
      if (saved || result.activeTasks.length) {
        let task;
        try {
          task = saved
            ? await readOrSubmitScriptTask(projectId, journal, saved, controller.signal)
            : await readActiveScriptTask(projectId, result.activeTasks, controller.signal);
          if (!task || !isCurrent(controller)) return;
          setLoadingStage(taskStage);
          setScriptOutlineModeRaw(true);
          await followTask(task, controller, journal);
        } catch (error) {
          if (!isCurrent(controller)) return;
          // 活动摘要不含任务类型，详情读取失败时只能重新查询。
          if (storyboard && (task ?? saved)?.action !== 'script_blueprint_refresh') throw error;
          setOutlineFailure({ message: scriptErrorMessage(error), instruction: saved?.input.instruction });
        } finally {
          if (isCurrent(controller)) setLoadingStage(null);
        }
      }
    };
    load().catch(error => {
      if (isCurrent(controller)) setWorkspaceError(error.message);
    });
    return () => {
      controller.abort();
      releaseOperation(controller);
      if (scopeRef.current === controller) {
        scopeRef.current = null;
        workspaceRef.current = null;
        taskRef.current = null;
      }
    };
  }, [authGeneration, followTask, isCurrent, ownerId, projectId, readWorkspace, releaseOperation, restoreDialogue, workspaceRetry]);

  const retryWorkspace = () => {
    if (!operationRef.current) setWorkspaceRetry(value => value + 1);
  };

  const run = async (action) => {
    const controller = scopeRef.current;
    if (!controller || !isCurrent(controller) || !workspaceRef.current || operationRef.current || dialogue.activeMessageId) return false;
    operationRef.current = controller;
    setBusy(true);
    try {
      const result = await action(controller);
      return result !== false && isCurrent(controller);
    } finally {
      releaseOperation(controller);
    }
  };

  const requireChatModel = async (controller, { requireContextWindow = true } = {}) => {
    const { items, defaults } = await apiGetModels({ category: 'chat', signal: controller.signal });
    if (!isCurrent(controller)) throw new DOMException('页面已切换', 'AbortError');
    const runnable = items.filter(item => item.runnable === true);
    const { model, defaultEntry } = resolveEffectiveDefaultModel(runnable, defaults, 'chat');
    const error = dramaDefaultChatModelError(model, defaultEntry, { requireContextWindow });
    if (error) throw new Error(error);
    return model.modelRef;
  };

  const reopenWorkspace = async (latest, controller, baseRevision = latest.revision) => {
    const result = await apiReopenScriptDialogue(projectId, { baseRevision, signal: controller.signal });
    if (!isCurrent(controller)) throw new DOMException('页面已切换', 'AbortError');
    const reopened = { ...latest, ...result };
    applyWorkspace(reopened);
    if (storyboardOnly) {
      taskRef.current = null;
      openScriptTaskJournal(ownerId, projectId).clear();
      setOutlineFailure(null);
    }
    return reopened;
  };

  const handleOpenScriptOutline = async ({ reread = false } = {}) => {
    let outlineStarted = scriptOutlineMode;
    try {
      await run(async (controller) => {
        setOutlineFailure(null);
        setWorkspaceError('');
        let latest = reread ? await readWorkspace(controller) : workspaceRef.current;
        const journal = openScriptTaskJournal(ownerId, projectId);
        const resumed = journal.read();
        const existing = resumed || taskRef.current ? null : await readActiveScriptTask(projectId, latest.activeTasks, controller.signal);
        let modelRef;
        if (!resumed && !taskRef.current && !existing) {
          if (!latest.text.trim() && !pendingTurn) throw new Error(SCRIPT_ERRORS.SCRIPT_REQUIRED);
          modelRef = await requireChatModel(controller);
          if (pendingTurn) latest = await adoptCompletedTurn(latest, pendingTurn, controller);
          if (latest.stage === 'published') latest = await reopenWorkspace(latest, controller);
          if (!latest.text.trim()) throw new Error(SCRIPT_ERRORS.SCRIPT_REQUIRED);
          if (isSubjectUnlocked) setScriptModificationMode(true);
        }
        outlineStarted = true;
        setScriptOutlineMode(true);
        setLoadingStage('outline');
        const accepted = taskRef.current ?? existing ?? await readOrSubmitScriptTask(projectId, journal, resumed ?? {
          action: 'script_confirm',
          input: {
            requestId: crypto.randomUUID(), baseRevision: latest.revision, modelRef,
            episodeCount: chosenEpisodeCount,
            episodeDurationSeconds: chosenEpisodeDuration,
          },
        }, controller.signal);
        await followTask(accepted, controller, journal);
      });
    } catch (error) {
      if (error.name !== 'AbortError') {
        if (outlineStarted) setOutlineFailure({ message: scriptErrorMessage(error) });
        else setWorkspaceError(scriptErrorMessage(error));
      }
    }
  };

  const handleBackToConversation = async () => {
    try {
      await run(async controller => {
        const latest = workspaceRef.current;
        if (outlineIsSnapshot || storyboardOnly) {
          setScriptOutlineMode(false);
          return;
        }
        if (latest.stage === 'published') {
          setReopeningDialogue(true);
          await reopenWorkspace(latest, controller);
        }
        if (isCurrent(controller)) setScriptOutlineMode(false);
      });
    } catch (error) {
      if (error.name !== 'AbortError') showGlobalToast(scriptErrorMessage(error), 'error');
    }
  };

  const handleEpisodeRecovery = async () => {
    try {
      await run(async controller => {
        const journal = openScriptTaskJournal(ownerId, projectId);
        const task = taskRef.current;
        const saved = journal.read();
        if (!task?.scriptProgress?.canRecover || saved?.taskId !== task.id) return;
        const latest = await readWorkspace(controller);
        if (latest.revision !== task.baseRevision) {
          taskRef.current = null;
          journal.clear();
          throw new Error(SCRIPT_ERRORS.REVISION_CONFLICT);
        }
        setScriptOutlineMode(true);
        setOutlineFailure(null);
        setLoadingStage('outline');
        const recovery = saved.recovery ?? { requestId: crypto.randomUUID(), baseRevision: latest.revision };
        const accepted = await readOrSubmitScriptTask(projectId, journal, { ...saved, recovery }, controller.signal);
        await followTask(accepted, controller, journal);
      });
    } catch (error) {
      if (error.name !== 'AbortError') {
        if (scriptOutlineMode) setOutlineFailure({ message: scriptErrorMessage(error) });
        else setWorkspaceError(scriptErrorMessage(error));
      }
    }
  };

  const editableStructureRevision = async (latest, baseRevision, controller) => {
    if (isStoryboard || latest.stage !== 'published' || !scriptModificationMode) return baseRevision;
    return (await reopenWorkspace(latest, controller, baseRevision)).revision;
  };

  const changeStructure = async (controller, { patch, intent, imported }) => {
    const refreshingStoryboard = (isStoryboard || imported) && intent?.action === 'script_blueprint_refresh';
    let instruction = intent?.input.instruction;
    setEpisodeActionError('');
    if (refreshingStoryboard) {
      setOutlineFailure(null);
      setLoadingStage('blueprint');
    }
    try {
      const journal = openScriptTaskJournal(ownerId, projectId);
      // 新导入和人工蓝图保存各自写入新版本，不能被上次梳理的查询或重放取代。
      if (imported) {
        taskRef.current = null;
        journal.clear();
      }
      const resume = !imported && !(isStoryboard && patch);
      const saved = resume && journal.read();
      let task;
      if (saved) {
        instruction = saved.input.instruction;
        task = await readOrSubmitScriptTask(projectId, journal, saved, controller.signal);
      } else if (resume && taskRef.current) {
        task = await apiGetScriptTask(projectId, taskRef.current.id, { signal: controller.signal });
      } else if (intent) {
        const latest = imported ?? await apiGetScriptWorkspace(projectId, { signal: controller.signal });
        if (!imported) task = await readActiveScriptTask(projectId, latest.activeTasks, controller.signal);
        if (!task) {
          publicationRef.current = null;
          const prefetched = imported && await imported.model;
          if (prefetched?.error) throw prefetched.error;
          const modelRef = imported ? prefetched.modelRef : await requireChatModel(controller);
          if (!isCurrent(controller)) return false;
          const baseRevision = imported ? imported.revision
            : await editableStructureRevision(latest, intent.input.baseRevision ?? latest.revision, controller);
          task = await readOrSubmitScriptTask(projectId, journal, {
            ...intent, input: { ...intent.input, baseRevision, modelRef },
          }, controller.signal);
        }
      } else {
        publicationRef.current = null;
        const baseRevision = await editableStructureRevision(workspaceRef.current, patch.baseRevision, controller);
        await apiPatchScriptStructure(projectId, { ...patch, baseRevision, signal: controller.signal });
        await readWorkspace(controller);
        taskRef.current = null;
        journal.clear();
        if (isStoryboard) setOutlineFailure(null);
        return true;
      }
      await followTask(task, controller, journal);
      return true;
    } catch (error) {
      if (isCurrent(controller)) {
        if (refreshingStoryboard) setOutlineFailure({ message: scriptErrorMessage(error), instruction });
        else setEpisodeActionError(scriptErrorMessage(error));
      }
      return false;
    }
  };

  const runStructureChange = change => run(controller => changeStructure(controller, change));
  const handleResplitEpisodes = params => runStructureChange({ intent: {
    action: 'script_resplit', input: { ...params, requestId: crypto.randomUUID() },
  } });
  const handleRegenerateEpisode = (itemId, params) => runStructureChange({ intent: {
    action: 'episode_regenerate', itemId, input: { ...params, requestId: crypto.randomUUID() },
  } });
  const handleBlueprintExtract = params => runStructureChange({ intent: storyboardBlueprintIntent(params) });
  const handlePatchEpisodeStructure = patch => runStructureChange({ patch });
  const handleAddEpisode = async (afterEpisodeId) => {
    const items = scriptOutlineData.episodes;
    const index = afterEpisodeId === null || afterEpisodeId === undefined
      ? items.length : items.findIndex(item => item.itemId === afterEpisodeId) + 1;
    const itemId = crypto.randomUUID();
    const saved = await handlePatchEpisodeStructure({ baseRevision: workspace.revision,
      operations: [{ op: 'add', index, item: { itemId, title: '未命名', summary: '', text: '' } }],
    });
    return saved ? itemId : null;
  };
  const handleDeleteEpisode = (itemId, baseRevision) => handlePatchEpisodeStructure({
    baseRevision, operations: [{ op: 'remove', itemId }],
  });

  const publish = async (baseRevision, impactPolicy = 'preserve_downstream') => {
    try {
      await run(async controller => {
        let latest = workspaceRef.current;
        let publication = publicationRef.current;
        const matches = (draft, revision) => draft.input.baseRevision === revision || draft.publishedRevision === revision;
        const retrying = publication?.projectId === projectId && publication.ownerId === ownerId
          && publication.authGeneration === controller.authGeneration && matches(publication, latest.revision)
          && (baseRevision === undefined || (publication.input.baseRevision === baseRevision && publication.input.impactPolicy === impactPolicy));
        if (retrying) {
          latest = await readWorkspace(controller);
          const mayHavePublished = publication.publishedRevision === null && latest.stage === 'published';
          if (!matches(publication, latest.revision) && !mayHavePublished) {
            publicationRef.current = null;
            throw new Error(SCRIPT_ERRORS.REVISION_CONFLICT);
          }
        } else {
          publication = { projectId, ownerId, authGeneration: controller.authGeneration, publishedRevision: null,
            input: { requestId: crypto.randomUUID(), baseRevision: baseRevision ?? latest.revision, impactPolicy } };
          publicationRef.current = publication;
        }
        let result;
        try {
          result = await apiPublishScriptStructure(projectId, { ...publication.input, signal: controller.signal });
        } catch (error) {
          if (!isCurrent(controller)) return;
          if (error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) publicationRef.current = null;
          if (error.code !== 'STRUCTURE_DOWNSTREAM_CONFLICT' || publication.input.impactPolicy !== 'preserve_downstream') throw error;
          setDownstreamConfirm({ baseRevision: publication.input.baseRevision });
          return;
        }
        if (!isCurrent(controller)) return;
        if (latest.revision !== publication.input.baseRevision && latest.revision !== result.revision) {
          publicationRef.current = null;
          throw new Error(SCRIPT_ERRORS.REVISION_CONFLICT);
        }
        if (publication.publishedRevision === null) showGlobalToast('正式分集已发布', 'success');
        publication.publishedRevision = result.revision;
        const current = latest.structure;
        applyWorkspace({ ...latest, structure: current && { ...current, revision: result.revision,
          publishedRevision: result.revision, publishedData: current.data }, ...result });
        setDownstreamConfirm(null);
        const episodes = await apiGetEpisodes(projectId, { signal: controller.signal });
        if (!isCurrent(controller)) return;
        publicationRef.current = null;
        onEpisodesChange?.(episodes);
        onScriptPublished?.(episodes);
        onGoToSubject?.('char');
      });
    } catch (error) {
      if (error.name !== 'AbortError') showGlobalToast(scriptErrorMessage(error), 'error');
    }
  };
  const handlePublish = () => {
    // 发布回执或分集读取中断时，仍须按原发布意图完成读回。
    if (!publicationRef.current && !scriptModificationMode && workspace?.stage === 'published') {
      return onGoToSubject?.('char');
    }
    return publish();
  };

  const handleConfirmModifyScript = () => {
    publicationRef.current = null;
    setModifyConfirmOpen(false);
    setScriptModificationMode(true);
    setScriptOutlineMode(true);
  };

  const importFile = async (file, storyboard) => {
    if (!file) return;
    if (!workspaceRef.current) {
      showGlobalToast('请等待剧本工作区读取完成', 'warning');
      return;
    }
    await run(async controller => {
      const importer = storyboard ? apiImportStoryboardXlsx : apiUploadScriptWorkspace;
      const latest = workspaceRef.current;
      let previousOutlineMode;
      try {
        await importer(projectId, file, {
          baseRevision: latest.revision, signal: controller.signal,
          onValidated: () => {
            controller.signal.throwIfAborted();
            if (storyboard) {
              previousOutlineMode = scriptOutlineMode;
              setScriptOutlineModeRaw(true);
            }
            setLoadingStage(storyboard ? 'storyboard-import' : 'script-import');
          },
          reopen: !storyboard && latest.stage === 'published' ? () => reopenWorkspace(latest, controller) : undefined,
        });
        if (!storyboard) {
          const updated = await readWorkspace(controller);
          setScriptInputFile(file);
          setScriptOutlineMode(false);
          if (updated.sources.length) showGlobalToast('文件已导入', 'success');
          return;
        }
        const readback = Promise.all([readWorkspace(controller), apiGetEpisodes(projectId, { signal: controller.signal })]);
        // 模型目录可能先失败，分集解锁不依赖它。将结果留给蓝图阶段处理。
        const model = requireChatModel(controller).then(modelRef => ({ modelRef }), error => ({ error }));
        const [updated, episodes] = await readback;
        if (!isCurrent(controller)) return;
        onEpisodesChange?.(episodes);
        onScriptPublished?.(episodes);
        setStoryboardInputFile(file);
        setScriptModificationMode(false);
        setFailedEpisodeTask(null);
        publicationRef.current = null;
        setScriptOutlineMode(true);
        showGlobalToast('文件已导入', 'success');
        await changeStructure(controller, {
          imported: { revision: updated.revision, model }, intent: storyboardBlueprintIntent(),
        });
      } catch (error) {
        if (!isCurrent(controller)) return;
        if (previousOutlineMode !== undefined) setScriptOutlineModeRaw(previousOutlineMode);
        showGlobalToast(scriptErrorMessage(error), 'error');
      }
    });
  };

  const handleScriptFileSelect = file => importFile(file, false);
  const handleStoryboardFileSelect = file => importFile(file, true);

  const handleDownloadTemplate = async () => {
    const feedback = startDownloadFeedback();
    try {
      triggerAnchorDownload('/分镜模板.xlsx', '分镜模板.xlsx');
      await feedback.complete();
    } catch (error) { await feedback.fail(error.message); }
  };

  const handleSend = async (text, modelRef, count, duration) => {
    if (!workspaceRef.current || !text.trim()) return false;
    if (!modelRef) {
      setWorkspaceError('请选择可用的对话模型');
      return false;
    }
    let sent = false;
    await run(async controller => {
      setWorkspaceError('');
      if (storyboardOnly && workspaceRef.current.stage === 'published') {
        try {
          await reopenWorkspace(workspaceRef.current, controller);
        } catch (error) {
          if (isCurrent(controller)) setWorkspaceError(scriptErrorMessage(error));
          return;
        }
      }
      setInputRestoreText('');
      sent = await dialogue.send(text, modelRef, {
        episodeCount: count, episodeDuration: duration,
        onCompleted: receipt => applyCompletedDialogue(receipt, controller),
      });
      if (isCurrent(controller)) {
        if (sent) {
          setEpisodeCount(undefined);
          setEpisodeDuration(undefined);
        } else setInputRestoreText(text);
      }
    });
    return sent;
  };

  const handleStop = dialogue.stop;

  const handleDownloadScript = async () => {
    const feedback = startDownloadFeedback();
    try {
      const latest = await apiGetScriptWorkspace(projectId, { signal: signal() });
      const structure = latest.structure?.data ?? latest.structure?.publishedData;
      if (!structure) throw new Error('暂无可下载的结构化剧本');
      const { items } = structure;
      const content = items.map((item, index) => `## 第${index + 1}集 ${item.title}\n\n${item.text}`).join('\n\n---\n\n');
      downloadBlob(new Blob([content], { type: 'text/markdown;charset=utf-8' }), `${scriptFileName(projectName)}.md`);
      await feedback.complete('下载成功');
    } catch (error) { await feedback.fail(error.message); }
  };

  const handleDownloadSource = async source => {
    const feedback = startDownloadFeedback();
    try {
      const blob = await apiDownloadDramaAsset(projectId, source.assetId, { signal: signal(), onProgress: feedback.setProgress });
      downloadBlob(blob, source.filename);
      await feedback.complete('下载成功');
    } catch (error) { await feedback.fail(error.message); }
  };
  const handleDownloadStoryboard = () => handleDownloadSource(storyboardSource);
  return (
    <>
    {episodeProgress && !scriptOutlineLoading && <ScriptEpisodeRecovery progress={episodeProgress} busy={busy}
      canRecover={canRecoverEpisodes} onRecover={handleEpisodeRecovery} />}
    {(workspaceError || dialogue.error) && <div role="alert">
      {workspaceError || dialogue.error} <Button size="small" variant="secondary" disabled={busy} onClick={retryWorkspace}>重新读取</Button>
    </div>}
    {scriptOutlineMode && isStoryboard && !scriptOutlineLoading && outlineFailure && (
      <div role="alert" className="flex shrink-0 items-center gap-[8px] px-[24px] py-[8px] text-font-size-14 text-text-danger">
        <span className="min-w-0 truncate" title={outlineFailure.message}>{outlineFailure.message}</span>
        {!hideBlueprintActions && (
          <Button type="button" variant="secondary" size="small" disabled={busy}
            onClick={() => handleBlueprintExtract({ instruction: outlineFailure.instruction })}>
            重试梳理蓝图
          </Button>
        )}
      </div>
    )}
    <div
      ref={scriptContentContainerRef}
      style={{
        display: 'flex',
        minHeight: 0,
        flex: 1,
        alignItems: 'stretch',
        alignSelf: 'stretch',
        borderRadius: '16px',
        paddingTop: '16px',
        paddingBottom: '16px',
        paddingLeft: '24px',
        paddingRight: '24px',
        background: 'var(--color-dark-bg)',
        border: '1px solid #FFFFFF14',
        overflow: 'hidden',
      }}
    >
      {scriptOutlineMode ? (
        <div style={{ position: 'relative', display: 'flex', minHeight: '100%', flex: 1, justifyContent: 'center', alignItems: 'stretch', overflow: 'visible' }}>
          {scriptOutlineLoading ? (
            <ScriptOutlineLoading stage={loadingStage}
              finalSectionTitle={loadingStage === 'storyboard-import' || isStoryboard ? '分镜脚本' : '分集剧情'} />
          ) : blockingOutlineError ? (
            <div role="alert" style={{ display: 'flex', width: 'min(960px, 100%)', height: '100%', minHeight: 0, flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '16px', border: '1px solid #FFFFFF14', borderRadius: '16px', background: '#060606', color: '#FFFFFF', fontFamily: FONT }}>
              <div className="max-w-full truncate" title={outlineFailure.message} style={{ color: '#F75F5F', fontSize: '16px', lineHeight: '24px' }}>{outlineFailure.message}</div>
              {!canRecoverEpisodes && <Button type="button" variant="secondary" size="small"
                onClick={() => handleOpenScriptOutline({ reread: true })}>重试解析</Button>}
            </div>
          ) : (
            <ScriptOutlineWorkspace
              data={scriptOutlineData}
              projectSettings={{ visualStyle: projectVisualStyle, visualStyleLabel: projectVisualStyleLabel, aspectRatio: projectAspectRatio, creationType: projectCreationType }}
              onResplit={handleResplitEpisodes}
              onAddEpisode={handleAddEpisode}
              onRegenerateEpisode={handleRegenerateEpisode}
              onBlueprintExtract={handleBlueprintExtract}
              onPatchStructure={handlePatchEpisodeStructure}
              onDeleteEpisode={handleDeleteEpisode}
              episodeActionLoading={busy}
              episodeActionError={episodeActionError}
              hideEpisodeActions={hideEpisodeActions}
              hideBlueprintActions={hideBlueprintActions}
              outlineType={isStoryboard ? 'storyboard' : 'script'}
              storyboardFileName={storyboardFileName || storyboardInputFile?.name || ''}
              onDownloadStoryboard={handleDownloadStoryboard}
              loadingContainerRef={scriptContentContainerRef}
            />
          )}
          {!scriptOutlineLoading && !blockingOutlineError && (
            <>
              <div style={{ position: 'absolute', top: 0, left: 0, zIndex: 3, display: 'flex', alignItems: 'flex-start' }}>
                <Button type="button" variant="secondary" size="large" style={{ height: '32px' }} disabled={busy} onClick={handleBackToConversation}>{reopeningDialogue ? '正在返回…' : '返回对话'}</Button>
              </div>
              {outlineLocked || isStoryboard ? (
                <div style={{ position: 'absolute', top: 0, right: 0, zIndex: 3, display: 'flex', alignItems: 'flex-start', gap: '16px' }}>
                  <Button type="button" variant="secondary" size="large" style={{ height: '32px' }} onClick={handleDownloadScript}>下载剧本</Button>
                  {isStoryboard ? (
                    <Button type="button" variant="accent" size="large" style={{ height: '32px' }} disabled={busy} onClick={handlePublish}>下一步：生成主体</Button>
                  ) : (
                    <Button type="button" variant="accent" size="large" style={{ height: '32px' }} disabled={busy} onClick={() => setModifyConfirmOpen(true)}>修改剧本</Button>
                  )}
                </div>
              ) : (
                <Button
                  type="button"
                  variant="accent"
                  size="large"
                  icon={(
                    <svg width="16" height="16" viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg" style={{ overflow: 'visible', flexShrink: 0 }} aria-hidden="true">
                      <path d="M14 8H2" fill="none" stroke="#090909" strokeLinecap="round" strokeLinejoin="round" />
                      <path d="M10 4L14 8L10 12" fill="none" stroke="#090909" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  )}
                  iconPosition="right"
                  onClick={handlePublish}
                  disabled={busy}
                  style={{ position: 'absolute', top: 0, right: 0, zIndex: 3 }}
                >
                  下一步：生成主体
                </Button>
              )}
            </>
          )}
        </div>
      ) : !hasStarted || storyboardOnly ? (
        <ScriptEmptyState
          hasBackToOutline={Boolean(scriptOutlineData)}
          onBackToOutline={() => setScriptOutlineMode(true)}
          onSend={handleSend}
          onScriptFileSelect={handleScriptFileSelect}
          scriptFile={scriptInputFile}
          scriptUploading={loadingStage === 'script-import'}
          onRemoveScriptFile={() => setScriptInputFile(null)}
          onStoryboardFileSelect={handleStoryboardFileSelect}
          storyboardFile={storyboardInputFile}
          onRemoveStoryboardFile={() => setStoryboardInputFile(null)}
          onDownloadTemplate={handleDownloadTemplate}
          selectedModel={selectedModel}
          onModelChange={setSelectedModel}
          episodeCount={episodeCount}
          onEpisodeCountChange={setEpisodeCount}
          episodeDuration={episodeDuration}
          onEpisodeDurationChange={setEpisodeDuration}
          restoreText={restoreText}
        />
      ) : (
        <div style={{ display: 'flex', minHeight: 0, flex: 1, flexDirection: 'column', alignItems: 'stretch', justifyContent: 'space-between', gap: '24px', alignSelf: 'stretch', overflow: 'hidden' }}>
            <div style={{ display: 'flex', flex: 1, minHeight: 0, justifyContent: 'center', alignItems: 'stretch', overflow: 'hidden' }}>
              <div style={{ display: 'flex', width: '100%', maxWidth: '100%', minWidth: '420px', minHeight: 0, flexDirection: 'column', alignSelf: 'stretch', alignItems: 'center' }}>
                <ScriptMessageArea
                  messages={dialogue.messages.length ? dialogue.messages : draftMessages}
                  currentScript={scriptContent}
                  activeMessageId={dialogue.activeMessageId}
                  hasScript={Boolean(scriptContent.trim() || pendingTurn)}
                  onOpenScript={() => handleOpenScriptOutline()}
                  hasBackToOutline={Boolean(scriptOutlineData)}
                  onBackToOutline={() => setScriptOutlineMode(true)}
                />
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'center', alignSelf: 'stretch', paddingTop: '0px', overflow: 'visible', flexShrink: 0 }}>
              <InputCard
                onSend={handleSend}
                onStop={handleStop}
                restoreText={restoreText}
                selectedModel={selectedModel}
                onModelChange={setSelectedModel}
                episodeCount={episodeCount}
                onEpisodeCountChange={setEpisodeCount}
                episodeDuration={episodeDuration}
                onEpisodeDurationChange={setEpisodeDuration}
                width="min(700px, 100%)"
                disabled={busy || Boolean(dialogue.activeMessageId)}
                turnActive={Boolean(dialogue.activeMessageId)}
              />
            </div>
          </div>
      )}
    </div>
    {downstreamConfirm && <ConfirmDialog title="移除旧正式分集？"
      description="此发布会移除旧分集及其下游关联。请确认后继续。"
      confirmText="确认移除并发布" busy={busy}
      onCancel={() => setDownstreamConfirm(null)}
      onConfirm={() => publish(downstreamConfirm.baseRevision, 'archive_removed')} />}
    <ScriptModifyConfirmModal
      open={modifyConfirmOpen}
      onConfirm={handleConfirmModifyScript}
      onCancel={() => setModifyConfirmOpen(false)}
    />

    </>
  );
}
