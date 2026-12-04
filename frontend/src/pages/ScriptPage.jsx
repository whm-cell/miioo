/**
 * @file ScriptPage.jsx
 * @structure-index
 *   错误反馈和下载命名  L39–L53
 *   页面入口、对话和编排状态  L56–L125
 *   工作区读取、任务恢复及操作释放  L126–L219
 *   重读、操作边界、选模、重新打开和采纳  L221–L265
 *   确认、失败分集恢复、蓝图与发布  L267–L490
 *   原件直传、对话发送和下载  L492–L587
 *   编排操作、对话输入和确认弹窗  L588–L740
 *
 * 更新记录
 *   2026-12-03 保留输入卡、消息区和结构编排。接入私有导入、原轮次采纳及不可变修订恢复。
 *   2026-12-03 移除整稿和修订工具条，发布成功后进入主体。大纲随工作区快照读取。
 *   2026-12-04 根据采纳回执保留有效主稿与编排，恢复已采用的集数和时长。
 */
import { useState, useRef, useEffect, useCallback } from 'react';
import {
  apiGetEpisodes, apiGetScriptTask, apiGetScriptWorkspace,
  apiImportStoryboardXlsx, apiPatchScriptStructure, apiPublishScriptStructure,
  apiReopenScriptDialogue, apiUploadScriptWorkspace,
} from '../api/subject.js';
import { apiDownloadDramaAsset } from '../api/project.js';
import { apiListModels } from '../api/config.js';
import { followDramaWork } from '../api/dramaRequest.js';
import { getAuthSessionGeneration } from '../api/request.js';
import { rememberScriptView, restoreScriptView } from '../utils/ScriptViewPreference.js';
import { openScriptTaskJournal, readActiveScriptTask, readOrSubmitScriptTask } from '../utils/DramaScriptTasks.js';
import { scriptOutlineView } from '../utils/DramaScriptView.js';
import { useScriptDialogue } from '../hooks/useScriptDialogue.js';
import { useAvailableModels } from '../hooks/useAvailableModels.js';
import { Button } from '../components/ui';
import ConfirmDialog from '../components/ConfirmDialog';
import { InputCard, ScriptEmptyState, ScriptMessageArea, ScriptOutlineLoading, ScriptOutlineWorkspace, ScriptModifyConfirmModal } from '../components/script';
import ScriptEpisodeRecovery from '../components/script/ScriptEpisodeRecovery.jsx';
import { showGlobalToast } from '../stores/toastStore';
import { downloadBlob } from '../utils/downloadBlob';
import { startDownloadFeedback, triggerAnchorDownload } from '../utils/downloadFeedback';

const FONT = "'AlibabaPuHuiTi_2_55_Regular','Alibaba_PuHuiTi_2.0',system-ui,sans-serif";
const SCRIPT_ERRORS = {
  REVISION_CONFLICT: '剧本版本已更新，请重新读取后再试',
  SCRIPT_PUBLISHED: '剧本已发布，请返回对话或进入修改后再试',
  SCRIPT_REQUIRED: '请先生成或导入剧本正文',
  SCRIPT_DRAFT_SOURCE_CHANGED: '原剧本版本已更新，当前版本仍可确认',
  SCRIPT_DRAFT_RESUME_UNAVAILABLE: '本轮剧本已不是最新结果，当前版本仍可确认',
  STRUCTURE_REQUIRED: '请先完成剧本编排再发布',
};
const DRAFT_ISSUES = {
  NARRATION_FORMAT_INVALID: '本轮剧本的旁白格式不符合要求，已保留回复和原剧本',
  SCENE_DURATION_MISMATCH: '本轮剧本的场次时长与目标不一致，已保留回复和原剧本',
};

function scriptErrorMessage(error) {
  return SCRIPT_ERRORS[error.code] ?? error.message;
}

function scriptFileName(value, fallback = '剧本') {
  return value.trim().replace(/[\\/:*?"<>|]/g, '_') || fallback;
}

export default function ScriptPage({
  projectId, ownerId, projectName = '', projectVisualStyle, projectVisualStyleLabel,
  projectAspectRatio, projectCreationType, onGoToSubject, onEpisodesChange, onScriptPublished,
  isSubjectUnlocked = false,
}) {
  const [workspace, setWorkspace] = useState(null);
  const [workspaceError, setWorkspaceError] = useState('');
  const [workspaceRetry, setWorkspaceRetry] = useState(0);
  const [scriptOutlineMode, setScriptOutlineModeRaw] = useState(false);
  const [scriptOutlineError, setScriptOutlineError] = useState('');
  const [scriptOutlineLoading, setScriptOutlineLoading] = useState(false);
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
  const { models } = useAvailableModels('chat', scriptOutlineMode);
  const outlineModel = selectedModel ? models.find(model => model.modelRef === selectedModel)
    : models.find(model => model.isDefault) ?? models[0];
  const effectiveModel = scriptOutlineMode ? outlineModel?.modelRef : selectedModel;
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
  const continuation = dialogue.continuation?.conversationId === workspace?.conversationId
    && workspace?.stage !== 'published' ? dialogue.continuation : null;
  const hasStarted = Boolean(scriptContent || workspace?.conversationId || dialogue.activeMessageId || dialogue.messages.length || dialogue.receipt);
  const draftMessages = scriptContent ? [{ id: 'saved-script', role: 'assistant', content: scriptContent, status: 'completed' }] : [];
  const storyboardSource = workspace?.sources.find(source => source.kind === 'xlsx_import');
  const storyboardFileName = storyboardSource?.filename;
  const scriptOutlineType = storyboardSource && workspace?.stage === 'published' ? 'storyboard' : 'script';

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
    const { workspace: adopted, truncation, draftIssue, estimateAdjustment } = await adoptDialogue(receipt, latest, { signal: controller.signal });
    if (!isCurrent(controller)) throw new DOMException('页面已切换', 'AbortError');
    applyWorkspace(adopted);
    if (Object.hasOwn(DRAFT_ISSUES, draftIssue)) showGlobalToast(DRAFT_ISSUES[draftIssue], 'warning');
    else if (receipt.truncation?.reason === 'max-tokens' || truncation?.reason === 'max-tokens') {
      showGlobalToast('本轮回复已达输出上限，已保留在对话中，可继续补充', 'warning');
    } else if (Number.isSafeInteger(estimateAdjustment?.targetSeconds) && estimateAdjustment.targetSeconds > 0) {
      showGlobalToast(`分场估时已按每集 ${estimateAdjustment.targetSeconds} 秒校齐`, 'success');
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

  const followTask = useCallback(async (accepted, controller) => {
    if (!isCurrent(controller)) throw new DOMException('页面已切换', 'AbortError');
    taskRef.current = accepted;
    setFailedEpisodeTask(null);
    try {
      return await followDramaWork(accepted, (taskId, options) => apiGetScriptTask(projectId, taskId, options), {
        signal: controller.signal, label: '剧本结构任务',
      });
    } catch (error) {
      if (isCurrent(controller)) {
        const failed = error.result;
        const progress = failed?.scriptProgress;
        setFailedEpisodeTask(progress ? failed : null);
        if (error.taskTerminal) {
          const journal = openScriptTaskJournal(ownerId, projectId);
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
  }, [isCurrent, ownerId, projectId]);

  const releaseOperation = useCallback(controller => {
    if (operationRef.current !== controller) return;
    operationRef.current = null;
    setBusy(false);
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
      setScriptOutlineModeRaw(restoreScriptView(projectId, Boolean(result.structure?.data || result.structure?.publishedData
        || saved || result.activeTasks.length)));
      setScriptOutlineLoading(false);
      setWorkspaceError('');
      if (result.conversationId) {
        void restoreDialogue(result.conversationId, controller.signal, {
          onContinuationCompleted: receipt => applyCompletedDialogue(receipt, controller),
        }).catch(error => {
          if (isCurrent(controller)) setWorkspaceError(error.message);
        });
      }
      if (saved || result.activeTasks.length) {
        try {
          const active = await readActiveScriptTask(projectId, result.activeTasks, controller.signal);
          const task = saved ? await readOrSubmitScriptTask(projectId, journal, saved, controller.signal) : active;
          if (!task || !isCurrent(controller)) return;
          setScriptOutlineLoading(true);
          setScriptOutlineModeRaw(true);
          await followTask(task, controller);
          await readWorkspace(controller);
          taskRef.current = null;
          journal.clear();
        } catch (error) {
          if (isCurrent(controller)) setScriptOutlineError(error.message);
        } finally {
          if (isCurrent(controller)) setScriptOutlineLoading(false);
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
  }, [applyCompletedDialogue, authGeneration, followTask, isCurrent, ownerId, projectId, readWorkspace, releaseOperation, restoreDialogue, workspaceRetry]);

  const retryWorkspace = () => {
    if (!operationRef.current) setWorkspaceRetry(value => value + 1);
  };

  const run = async (action) => {
    const controller = scopeRef.current;
    if (!controller || !isCurrent(controller) || !workspaceRef.current || operationRef.current || dialogue.activeMessageId) return false;
    operationRef.current = controller;
    setBusy(true);
    try {
      await action(controller);
      return isCurrent(controller);
    } finally {
      releaseOperation(controller);
    }
  };

  const requireChatModel = async (controller) => {
    if (effectiveModel) return effectiveModel;
    const available = (await apiListModels({ category: 'chat', signal: controller.signal })).filter(model => model.runnable === true);
    if (!isCurrent(controller)) throw new DOMException('页面已切换', 'AbortError');
    const model = selectedModel ? available.find(item => item.modelRef === selectedModel)
      : available.find(item => item.isDefault) ?? available[0];
    if (!model) throw new Error('请选择可用的对话模型');
    return model.modelRef;
  };

  const reopenWorkspace = async (latest, controller, baseRevision = latest.revision) => {
    const result = await apiReopenScriptDialogue(projectId, { baseRevision, signal: controller.signal });
    if (!isCurrent(controller)) throw new DOMException('页面已切换', 'AbortError');
    const reopened = { ...latest, ...result };
    applyWorkspace(reopened);
    return reopened;
  };

  const handleOpenScriptOutline = async ({ reread = false } = {}) => {
    let outlineStarted = scriptOutlineMode;
    try {
      await run(async (controller) => {
        setScriptOutlineError('');
        setWorkspaceError('');
        try {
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
          setScriptOutlineLoading(true);
          const accepted = taskRef.current ?? existing ?? await readOrSubmitScriptTask(projectId, journal, resumed ?? {
            action: 'script_confirm',
            input: {
              requestId: crypto.randomUUID(), baseRevision: latest.revision, modelRef,
              episodeCount: chosenEpisodeCount,
              episodeDurationSeconds: chosenEpisodeDuration,
            },
          }, controller.signal);
          await followTask(accepted, controller);
          await readWorkspace(controller);
          taskRef.current = null;
          journal.clear();
        } finally {
          if (isCurrent(controller)) setScriptOutlineLoading(false);
        }
      });
    } catch (error) {
      if (error.name !== 'AbortError') {
        const setError = outlineStarted ? setScriptOutlineError : setWorkspaceError;
        setError(scriptErrorMessage(error));
      }
    }
  };

  const handleBackToConversation = async () => {
    try {
      await run(async controller => {
        const latest = workspaceRef.current;
        if (outlineIsSnapshot) {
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
        setScriptOutlineError('');
        setScriptOutlineLoading(true);
        try {
          const recovery = saved.recovery ?? { requestId: crypto.randomUUID(), baseRevision: latest.revision };
          const accepted = await readOrSubmitScriptTask(projectId, journal, { ...saved, recovery }, controller.signal);
          await followTask(accepted, controller);
          await readWorkspace(controller);
          taskRef.current = null;
          journal.clear();
        } finally {
          if (isCurrent(controller)) setScriptOutlineLoading(false);
        }
      });
    } catch (error) {
      if (error.name !== 'AbortError') {
        if (scriptOutlineMode) setScriptOutlineError(scriptErrorMessage(error));
        else setWorkspaceError(scriptErrorMessage(error));
      }
    }
  };

  const editableStructureRevision = async (latest, baseRevision, controller) => {
    if (latest.stage !== 'published' || !scriptModificationMode) return baseRevision;
    return (await reopenWorkspace(latest, controller, baseRevision)).revision;
  };

  const runStructureChange = async ({ patch, intent }) => {
    setEpisodeActionError('');
    try {
      return await run(async controller => {
        const journal = openScriptTaskJournal(ownerId, projectId);
        const saved = journal.read();
        const currentTask = taskRef.current
          ?? (saved ? await readOrSubmitScriptTask(projectId, journal, saved, controller.signal) : null);
        if (currentTask) {
          const original = await apiGetScriptTask(projectId, currentTask.id, { signal: controller.signal });
          await followTask(original, controller);
        } else if (intent) {
          const latest = await apiGetScriptWorkspace(projectId, { signal: controller.signal });
          const active = await readActiveScriptTask(projectId, latest.activeTasks, controller.signal);
          if (active) await followTask(active, controller);
          else {
            publicationRef.current = null;
            const modelRef = intent.input.modelRef ?? await requireChatModel(controller);
            const baseRevision = await editableStructureRevision(latest, intent.input.baseRevision, controller);
            const accepted = await readOrSubmitScriptTask(projectId, journal, {
              ...intent, input: { ...intent.input, baseRevision, modelRef },
            }, controller.signal);
            await followTask(accepted, controller);
          }
        } else {
          publicationRef.current = null;
          const baseRevision = await editableStructureRevision(workspaceRef.current, patch.baseRevision, controller);
          await apiPatchScriptStructure(projectId, { ...patch, baseRevision, signal: controller.signal });
        }
        await readWorkspace(controller);
        taskRef.current = null;
        journal.clear();
      });
    } catch (error) {
      if (error.name !== 'AbortError') setEpisodeActionError(scriptErrorMessage(error));
      return false;
    }
  };

  const handleResplitEpisodes = params => runStructureChange({ intent: {
    action: 'script_resplit', input: { ...params, requestId: crypto.randomUUID() },
  } });
  const handleRegenerateEpisode = (itemId, params) => runStructureChange({ intent: {
    action: 'episode_regenerate', itemId, input: { ...params, requestId: crypto.randomUUID() },
  } });
  const handleBlueprintExtract = params => runStructureChange({ intent: {
    action: 'script_blueprint_refresh', input: { ...params, requestId: crypto.randomUUID() },
  } });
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
        const modelRef = await requireChatModel(controller);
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
        onGoToSubject?.('char', { modelRef });
      });
    } catch (error) {
      if (error.name !== 'AbortError') showGlobalToast(scriptErrorMessage(error), 'error');
    }
  };
  const handlePublish = () => publish();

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
    try {
      await run(async controller => {
        const importer = storyboard ? apiImportStoryboardXlsx : apiUploadScriptWorkspace;
        await importer(projectId, file, { baseRevision: workspaceRef.current.revision, signal: controller.signal });
        const updated = await readWorkspace(controller);
        if (storyboard) {
          const episodes = await apiGetEpisodes(projectId, { signal: controller.signal });
          if (!isCurrent(controller)) return;
          setStoryboardInputFile(file);
          onEpisodesChange?.(episodes);
          onScriptPublished?.(episodes);
          setScriptOutlineMode(true);
        } else {
          setScriptInputFile(file);
          setScriptOutlineMode(false);
        }
        if (updated.sources.length) showGlobalToast('文件已导入', 'success');
      });
    } catch (error) {
      if (error.name !== 'AbortError') showGlobalToast(error.message, 'error');
    }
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
    if (!workspaceRef.current) return false;
    if (!modelRef) {
      setWorkspaceError('请选择可用的对话模型');
      return false;
    }
    let sent = false;
    await run(async controller => {
      setWorkspaceError('');
      setInputRestoreText('');
      setSelectedModel(modelRef);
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
  const handleContinue = () => {
    if (!continuation) return;
    return run(async controller => {
      setWorkspaceError('');
      const latest = workspaceRef.current;
      if (latest.conversationId !== continuation.conversationId || latest.stage === 'published') return;
      await dialogue.resume(continuation, { workspaceRevision: latest.revision,
        onCompleted: receipt => applyCompletedDialogue(receipt, controller) });
    });
  };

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
            <ScriptOutlineLoading finalSectionTitle={scriptOutlineType === 'storyboard' ? '分镜脚本' : '分集剧情'} />
          ) : scriptOutlineError ? (
            <div role="alert" style={{ display: 'flex', width: 'min(960px, 100%)', height: '100%', minHeight: 0, flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '16px', border: '1px solid #FFFFFF14', borderRadius: '16px', background: '#060606', color: '#FFFFFF', fontFamily: FONT }}>
              <div style={{ color: '#F75F5F', fontSize: '16px', lineHeight: '24px' }}>{scriptOutlineError}</div>
              {!canRecoverEpisodes && <Button type="button" variant="secondary" size="small"
                onClick={() => handleOpenScriptOutline({ reread: true })}>重试解析</Button>}
            </div>
          ) : (
            <ScriptOutlineWorkspace
              data={scriptOutlineData}
              projectSettings={{ visualStyle: projectVisualStyle, visualStyleLabel: projectVisualStyleLabel, aspectRatio: projectAspectRatio, creationType: projectCreationType }}
              selectedModel={effectiveModel}
              onResplit={handleResplitEpisodes}
              onAddEpisode={handleAddEpisode}
              onRegenerateEpisode={handleRegenerateEpisode}
              onBlueprintExtract={handleBlueprintExtract}
              onPatchStructure={handlePatchEpisodeStructure}
              onDeleteEpisode={handleDeleteEpisode}
              episodeActionLoading={busy}
              episodeActionError={episodeActionError}
              hideEpisodeActions={outlineLocked || outlineIsSnapshot || (workspace?.stage === 'published' && !scriptModificationMode)}
              outlineType={scriptOutlineType}
              storyboardFileName={storyboardFileName || storyboardInputFile?.name || ''}
              onDownloadStoryboard={handleDownloadStoryboard}
              loadingContainerRef={scriptContentContainerRef}
            />
          )}
          {!scriptOutlineLoading && !scriptOutlineError && (
            <>
              <div style={{ position: 'absolute', top: 0, left: 0, zIndex: 3, display: 'flex', alignItems: 'flex-start' }}>
                <Button type="button" variant="secondary" size="large" style={{ height: '32px' }} disabled={busy} onClick={handleBackToConversation}>{reopeningDialogue ? '正在返回…' : '返回对话'}</Button>
              </div>
              {outlineLocked ? (
                <div style={{ position: 'absolute', top: 0, right: 0, zIndex: 3, display: 'flex', alignItems: 'flex-start', gap: '16px' }}>
                  <Button type="button" variant="secondary" size="large" style={{ height: '32px' }} onClick={handleDownloadScript}>下载剧本</Button>
                  <Button type="button" variant="accent" size="large" style={{ height: '32px' }} disabled={busy} onClick={() => setModifyConfirmOpen(true)}>修改剧本</Button>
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
      ) : !hasStarted ? (
        <ScriptEmptyState
          onSend={handleSend}
          onScriptFileSelect={handleScriptFileSelect}
          scriptFile={scriptInputFile}
          onRemoveScriptFile={() => setScriptInputFile(null)}
          onStoryboardFileSelect={handleStoryboardFileSelect}
          storyboardFile={storyboardInputFile}
          onRemoveStoryboardFile={() => setStoryboardInputFile(null)}
          onDownloadTemplate={handleDownloadTemplate}
          selectedModel={effectiveModel}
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
                  scriptProgress={continuation?.scriptProgress}
                  onContinue={handleContinue}
                  continuationBusy={busy || Boolean(dialogue.activeMessageId)}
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
                selectedModel={effectiveModel}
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
