/**
 * @file ScriptPage.jsx
 * @structure-index
 *   下载命名与剧本工作区入口  L40–L44
 *   剧本、对话和结构状态  L49–L81
 *   读取和后台结构任务恢复  L100–L170
 *   确认、编辑、重拆、重写及发布  L184–L321
 *   原件直传、对话、整稿及历史还原  L323–L412
 *   编辑区、对话视图和发布确认  L413–L569
 *
 * 更新记录
 *   2026-12-03 保留输入卡、消息区和结构编排。接入私有导入、原轮次采纳及不可变修订恢复。
 */
import { useState, useRef, useEffect, useCallback } from 'react';
import {
  apiAdoptScriptTurn, apiGetEpisodes, apiGetScriptRevision,
  apiGetScriptRevisions, apiGetScriptStructure, apiGetScriptTask, apiGetScriptWorkspace,
  apiImportStoryboardXlsx, apiPatchScriptStructure, apiPublishScriptStructure,
  apiReopenScriptDialogue,
  apiRestoreScriptRevision, apiSaveScriptWorkspace, apiUploadScriptWorkspace,
} from '../api/subject.js';
import { apiDownloadDramaAsset } from '../api/project.js';
import { followDramaWork } from '../api/dramaRequest.js';
import { getAuthSessionGeneration } from '../api/request.js';
import { rememberScriptView, restoreScriptView } from '../utils/ScriptViewPreference.js';
import { openScriptTaskJournal, readActiveScriptTask, readOrSubmitScriptTask } from '../utils/DramaScriptTasks.js';
import { scriptOutlineView } from '../utils/DramaScriptView.js';
import { useScriptDialogue } from '../hooks/useScriptDialogue.js';
import { useAvailableModels } from '../hooks/useAvailableModels.js';
import { Button } from '../components/ui';
import ConfirmDialog from '../components/ConfirmDialog';
import ScriptDraftControls from '../components/script/ScriptDraftControls';
import { InputCard, ScriptEmptyState, ScriptMessageArea, ScriptOutlineLoading, ScriptOutlineWorkspace, ScriptModifyConfirmModal } from '../components/script';
import { showGlobalToast } from '../stores/toastStore';
import { downloadBlob } from '../utils/downloadBlob';
import { startDownloadFeedback, triggerAnchorDownload } from '../utils/downloadFeedback';

const FONT = "'AlibabaPuHuiTi_2_55_Regular','Alibaba_PuHuiTi_2.0',system-ui,sans-serif";

function scriptFileName(value, fallback = '剧本') {
  return value.trim().replace(/[\\/:*?"<>|]/g, '_') || fallback;
}

export default function ScriptPage({
  projectId, ownerId, projectName = '', projectVisualStyle, projectVisualStyleLabel,
  projectAspectRatio, projectCreationType, onGoToSubject, onEpisodesChange, onScriptPublished,
  isSubjectUnlocked = false, archived = false,
}) {
  const [workspace, setWorkspace] = useState(null);
  const [readStructure, setReadStructure] = useState(null);
  const [workspaceError, setWorkspaceError] = useState('');
  const [workspaceRetry, setWorkspaceRetry] = useState(0);
  const [scriptOutlineMode, setScriptOutlineModeRaw] = useState(false);
  const [scriptOutlineError, setScriptOutlineError] = useState('');
  const [scriptOutlineLoading, setScriptOutlineLoading] = useState(false);
  const [episodeActionError, setEpisodeActionError] = useState('');
  const [busy, setBusy] = useState(false);
  const [modifyConfirmOpen, setModifyConfirmOpen] = useState(false);
  const [downstreamConfirm, setDownstreamConfirm] = useState(null);
  const [inputRestoreText, setInputRestoreText] = useState('');
  const [scriptInputFile, setScriptInputFile] = useState(null);
  const [storyboardInputFile, setStoryboardInputFile] = useState(null);
  const [selectedModel, setSelectedModel] = useState(null);
  const [episodeCount, setEpisodeCount] = useState(null);
  const [episodeDuration, setEpisodeDuration] = useState(null);
  const scopeRef = useRef(null);
  const operationRef = useRef(null);
  const workspaceRef = useRef(null);
  const taskRef = useRef(null);
  const scriptContentContainerRef = useRef(null);

  const dialogue = useScriptDialogue(projectId, ownerId);
  const { models } = useAvailableModels('chat', scriptOutlineMode);
  const effectiveModel = selectedModel || (models.find(model => model.isDefault) ?? models[0])?.modelRef;
  const scriptContent = workspace?.text ?? '';
  const scriptOutlineData = scriptOutlineView(readStructure ?? workspace?.structure?.data ?? workspace?.structure?.publishedData,
    workspace?.revision);
  const outlineIsSnapshot = Boolean(workspace?.structure?.publishedData && !workspace.structure.data);
  const hasStarted = Boolean(scriptContent || workspace?.conversationId || dialogue.activeMessageId);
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
    setReadStructure(null);
  }, []);

  const readWorkspace = useCallback(async (controller, { structure = false } = {}) => {
    const result = await apiGetScriptWorkspace(projectId, { signal: controller.signal });
    if (!isCurrent(controller)) throw new DOMException('页面已切换', 'AbortError');
    applyWorkspace(result);
    if (structure && result.structure?.data) {
      const snapshot = await apiGetScriptStructure(projectId, { signal: controller.signal });
      // Structure has its own revision. Writes always use the workspace revision.
      if (isCurrent(controller) && snapshot.revision === result.structure.revision) setReadStructure(snapshot.data);
    }
    return result;
  }, [applyWorkspace, isCurrent, projectId]);

  const followTask = useCallback(async (accepted, controller) => {
    taskRef.current = accepted;
    try {
      return await followDramaWork(accepted, (taskId, options) => apiGetScriptTask(projectId, taskId, options), {
        signal: controller.signal, label: '剧本结构任务',
      });
    } catch (error) {
      if (error.taskTerminal) {
        taskRef.current = null;
        openScriptTaskJournal(ownerId, projectId).clear();
      }
      throw error;
    }
  }, [ownerId, projectId]);

  const restoreDialogue = dialogue.restore;
  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    controller.authGeneration = getAuthSessionGeneration();
    scopeRef.current = controller;
    const load = async () => {
      const result = await readWorkspace(controller, { structure: true });
      if (!isCurrent(controller)) return;
      const journal = openScriptTaskJournal(ownerId, projectId);
      const saved = journal.read();
      setScriptOutlineModeRaw(restoreScriptView(projectId, Boolean(result.structure?.data || result.structure?.publishedData
        || saved || result.activeTasks.length)));
      setWorkspaceError('');
      if (result.conversationId) {
        void restoreDialogue(result.conversationId, controller.signal).catch(error => {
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
          await readWorkspace(controller, { structure: true });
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
    return () => controller.abort();
  }, [followTask, isCurrent, ownerId, projectId, readWorkspace, restoreDialogue, workspaceRetry]);

  const run = async (action) => {
    const controller = scopeRef.current;
    if (!controller || !isCurrent(controller) || operationRef.current || dialogue.activeMessageId) return false;
    operationRef.current = controller;
    setBusy(true);
    try {
      await action(controller);
      return isCurrent(controller);
    } finally {
      if (operationRef.current === controller) operationRef.current = null;
      if (isCurrent(controller)) setBusy(false);
    }
  };

  const handleOpenScriptOutline = async () => {
    try {
      await run(async (controller) => {
        setScriptOutlineMode(true);
        setScriptOutlineLoading(true);
        setScriptOutlineError('');
        try {
          const latest = await readWorkspace(controller, { structure: true });
          const journal = openScriptTaskJournal(ownerId, projectId);
          const resumed = journal.read();
          if (!resumed && !taskRef.current && (latest.stage === 'published' || latest.stage === 'structured')) return;
          if (!resumed && !taskRef.current && !latest.text.trim()) throw new Error('请先编辑整稿或采纳一轮对话');
          if (!resumed && !taskRef.current && !effectiveModel) throw new Error('请选择可用的对话模型');
          const existing = resumed || taskRef.current ? null : await readActiveScriptTask(projectId, latest.activeTasks, controller.signal);
          const accepted = taskRef.current ?? existing ?? await readOrSubmitScriptTask(projectId, journal, resumed ?? {
            action: 'script_confirm',
            input: {
              requestId: crypto.randomUUID(), baseRevision: latest.revision, modelRef: effectiveModel,
              episodeCount: Number.isInteger(episodeCount) ? episodeCount : undefined,
              episodeDurationSeconds: Number.isInteger(episodeDuration) ? episodeDuration : undefined,
            },
          }, controller.signal);
          await followTask(accepted, controller);
          await readWorkspace(controller, { structure: true });
          taskRef.current = null;
          journal.clear();
        } finally {
          if (isCurrent(controller)) setScriptOutlineLoading(false);
        }
      });
    } catch (error) {
      if (error.name !== 'AbortError') setScriptOutlineError(error.message);
    }
  };

  const handleBackToConversation = async () => {
    try {
      await run(async controller => {
        if (workspace.stage === 'published') {
          await apiReopenScriptDialogue(projectId, { baseRevision: workspace.revision, signal: controller.signal });
          await readWorkspace(controller);
        }
        if (isCurrent(controller)) setScriptOutlineMode(false);
      });
    } catch (error) {
      if (error.name !== 'AbortError') showGlobalToast(error.message, 'error');
    }
  };

  const runStructureChange = async (action, intent) => {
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
          const result = active ?? await readOrSubmitScriptTask(projectId, journal, intent, controller.signal);
          await followTask(result, controller);
        } else {
          await action(controller.signal);
        }
        await readWorkspace(controller, { structure: true });
        taskRef.current = null;
        journal.clear();
      });
    } catch (error) {
      if (error.name !== 'AbortError') setEpisodeActionError(error.message);
      return false;
    }
  };

  const handleResplitEpisodes = params => runStructureChange(null, {
    action: 'script_resplit', input: { ...params, requestId: crypto.randomUUID() },
  });
  const handleRegenerateEpisode = (itemId, params) => runStructureChange(null, {
    action: 'episode_regenerate', itemId, input: { ...params, requestId: crypto.randomUUID() },
  });
  const handlePatchEpisodeStructure = params => runStructureChange(requestSignal => apiPatchScriptStructure(projectId, {
    ...params, signal: requestSignal,
  }));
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

  const publish = async (baseRevision, impactPolicy) => {
    try {
      const success = await run(async controller => {
        await apiPublishScriptStructure(projectId, { baseRevision, impactPolicy, signal: controller.signal });
        const [episodes] = await Promise.all([
          apiGetEpisodes(projectId, { signal: controller.signal }),
          readWorkspace(controller, { structure: true }),
        ]);
        if (!isCurrent(controller)) return;
        onEpisodesChange?.(episodes);
        onScriptPublished?.(episodes);
        setDownstreamConfirm(null);
        onGoToSubject?.('char', { modelRef: effectiveModel });
      });
      if (success) showGlobalToast('正式分集已发布', 'success');
    } catch (error) {
      if (error.code === 'STRUCTURE_DOWNSTREAM_CONFLICT' && impactPolicy === 'preserve_downstream') {
        setDownstreamConfirm({ baseRevision });
      } else if (error.name !== 'AbortError') {
        showGlobalToast(error.message, 'error');
      }
    }
  };
  const handlePublish = () => publish(workspace.revision, 'preserve_downstream');

  const handleConfirmModifyScript = async () => {
    setModifyConfirmOpen(false);
    try {
      await run(async controller => {
        await apiReopenScriptDialogue(projectId, { baseRevision: workspace.revision, signal: controller.signal });
        await readWorkspace(controller, { structure: true });
        if (isCurrent(controller)) setScriptOutlineMode(true);
      });
    } catch (error) {
      if (error.name !== 'AbortError') showGlobalToast(error.message, 'error');
    }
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
        const updated = await readWorkspace(controller, { structure: true });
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
    if (!workspace || busy) return false;
    setInputRestoreText('');
    setSelectedModel(modelRef);
    setEpisodeCount(count);
    setEpisodeDuration(duration);
    const sent = await dialogue.send(text, modelRef);
    setInputRestoreText(sent ? '' : text);
    const controller = scopeRef.current;
    if (controller && isCurrent(controller)) {
      try { await readWorkspace(controller); }
      catch (error) { if (isCurrent(controller)) setWorkspaceError(error.message); }
    }
    return sent;
  };

  const handleStop = dialogue.stop;

  const writeWorkspace = action => run(async controller => {
    await action({ baseRevision: workspace.revision, signal: controller.signal });
    await readWorkspace(controller, { structure: true });
  });
  const handleWriteText = text => writeWorkspace(options => apiSaveScriptWorkspace(projectId, { ...options, text }));
  const handleRestore = revisionId => writeWorkspace(options => apiRestoreScriptRevision(projectId, { ...options, revisionId }));
  const handleAdopt = turnRequestId => writeWorkspace(options => apiAdoptScriptTurn(projectId, {
    ...options, turnRequestId, conversationId: workspace.conversationId,
  }));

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
    {(workspaceError || dialogue.error) && <div role="alert">
      {workspaceError || dialogue.error} <Button size="small" variant="secondary" onClick={() => setWorkspaceRetry(value => value + 1)}>重新读取</Button>
    </div>}
    <ScriptDraftControls workspace={workspace} archived={archived} disabled={busy || Boolean(dialogue.activeMessageId)}
      receipt={dialogue.receipt} onEdit={handleWriteText} onAdopt={handleAdopt}
      onRevisions={() => apiGetScriptRevisions(projectId, { signal: signal() })}
      onRevision={id => apiGetScriptRevision(projectId, id, { signal: signal() })}
      onRestore={handleRestore} onDownload={handleDownloadSource}
      onImportScript={hasStarted ? handleScriptFileSelect : undefined}
      onImportStoryboard={hasStarted || scriptOutlineMode ? handleStoryboardFileSelect : undefined} />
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
              <Button type="button" variant="secondary" size="small" onClick={() => handleOpenScriptOutline()}>重试解析</Button>
            </div>
          ) : (
            <ScriptOutlineWorkspace
              data={scriptOutlineData}
              projectSettings={{ visualStyle: projectVisualStyle, visualStyleLabel: projectVisualStyleLabel, aspectRatio: projectAspectRatio, creationType: projectCreationType }}
              selectedModel={effectiveModel}
              onResplit={handleResplitEpisodes}
              onAddEpisode={handleAddEpisode}
              onRegenerateEpisode={handleRegenerateEpisode}
              onPatchStructure={handlePatchEpisodeStructure}
              onDeleteEpisode={handleDeleteEpisode}
              episodeActionLoading={busy}
              episodeActionError={episodeActionError}
              hideEpisodeActions={workspace?.stage === 'published' || outlineIsSnapshot}
              outlineType={scriptOutlineType}
              storyboardFileName={storyboardFileName || storyboardInputFile?.name || ''}
              onDownloadStoryboard={handleDownloadStoryboard}
              loadingContainerRef={scriptContentContainerRef}
            />
          )}
          {!scriptOutlineLoading && !scriptOutlineError && (
            <>
              <div style={{ position: 'absolute', top: 0, left: 0, zIndex: 3, display: 'flex', alignItems: 'flex-start' }}>
                <Button type="button" variant="secondary" size="large" style={{ height: '32px' }} disabled={busy} onClick={handleBackToConversation}>返回对话</Button>
              </div>
              {workspace?.stage === 'published' ? (
                <div style={{ position: 'absolute', top: 0, right: 0, zIndex: 3, display: 'flex', alignItems: 'flex-start', gap: '16px' }}>
                  <Button type="button" variant="secondary" size="large" style={{ height: '32px' }} onClick={handleDownloadScript}>下载剧本</Button>
                  <Button type="button" variant="secondary" size="large" disabled={busy} onClick={() => onGoToSubject?.('char', { fromOverview: isSubjectUnlocked, modelRef: effectiveModel })}>{isSubjectUnlocked ? '查看主体' : '下一步：生成主体'}</Button>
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
                  发布并生成主体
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
          restoreText={inputRestoreText || dialogue.retryText}
        />
      ) : (
        <div style={{ display: 'flex', minHeight: 0, flex: 1, flexDirection: 'column', alignItems: 'stretch', justifyContent: 'space-between', gap: '24px', alignSelf: 'stretch', overflow: 'hidden' }}>
            <div style={{ display: 'flex', flex: 1, minHeight: 0, justifyContent: 'center', alignItems: 'stretch', overflow: 'hidden' }}>
              <div style={{ display: 'flex', width: '100%', maxWidth: '100%', minWidth: '420px', minHeight: 0, flexDirection: 'column', alignSelf: 'stretch', alignItems: 'center' }}>
                <ScriptMessageArea
                  messages={dialogue.messages.length ? dialogue.messages : draftMessages}
                  activeMessageId={dialogue.activeMessageId}
                  hasScript={Boolean(scriptContent)}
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
                restoreText={inputRestoreText || dialogue.retryText}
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
