/**
 * @file SubjectPage.jsx
 * @structure-index
 *   主体类型、逐项状态与下载文件名  L40–L51
 *   页面状态及编辑面板依赖  L53–L88
 *   归属清理、数据刷新与认证读取  L90–L159
 *   主体增删、复制、绑定和批量提交  L161–L264
 *   主体网格、逐项结果、编辑面板及弹窗  L267–L352
 *
 * 更新记录
 *   2026-12-03 保留三类网格与分镜导航。候选、主图和参考图通过 EditSubjectPanel 编排。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  apiCreateSubject, apiDeleteSubject, apiDownloadSubjectImage, apiDuplicateSubject, apiGetSubjectImages,
  apiUpdateSubject, SUBJECT_BATCH_LIMIT,
} from '../api/subject.js';
import {
  apiBindSubjectFinalAsset, apiListLiveMaterialAssets, apiListLiveMaterialGroups, apiListLiveMaterialSubjectBindings,
} from '../api/liveMaterials.js';
import { apiGetVoices } from '../api/voices.js';
import { getAuthSessionGeneration } from '../api/request.js';
import { useDramaSubjectTasks } from '../hooks/useDramaSubjectTasks.js';
import { useAvailableModels } from '../hooks/useAvailableModels.js';
import { showGlobalToast } from '../stores/toastStore';
import { downloadBlob } from '../utils/downloadBlob.js';
import { startDownloadFeedback } from '../utils/downloadFeedback.js';
import { normalizeSubjects } from '../utils/subjectAdapter';
import BatchGenerateModal from '../components/BatchGenerateModal';
import Checkbox from '../components/Checkbox';
import ConfirmDialog from '../components/ConfirmDialog';
import { DubbingVoiceModal } from '../components/creation';
import { Button, Select, TextField } from '../components/ui';
import ConfirmStoryboardModal from '../components/subject/ConfirmStoryboardModal';
import EditSubjectPanel from '../components/subject/EditSubjectPanel';
import { SubjectDataLoading, SubjectEmptyIcons, SubjectExtractionError, SubjectExtractionLoading, SubjectWorkspace } from '../components/subject';
import { buildSubjectGenerationParams } from '../components/subject/SubjectGenerationParams.js';
import { normalizeSubjectImageModels } from '../components/subject/SubjectModelAdapter.js';

const kinds = { char: 'character', scene: 'scene', prop: 'prop' };
const labels = { char: '角色', scene: '场景', prop: '道具' };
const taskLabels = { succeeded: '已完成', failed: '失败', conflicted: '主体已变更', unknown: '结果待确认',
  pending: '待处理', processing: '处理中', skipped: '已跳过' };
const EMPTY = [];

function subjectFilename(projectName, subject, blob) {
  const basename = `${projectName}_${labels[subject.kind === 'character' ? 'char' : subject.kind]}_${subject.name}`
    .replace(/[\\/:*?"<>|]/g, '_');
  const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[blob.type];
  return extension ? `${basename}.${extension}` : basename;
}

export default function SubjectPage({
  projectId, projectRevision, ownerId, projectName, episodes = EMPTY, archived = false, onBack, onUnlockStep,
  onStartStoryboard, onRegenerateStoryboard, onExtractSubjects, onRetryExtractSubjects, onExtractSelected,
  extractError, isExtractingSubjects, subjectExtractionStatusMessage, isStoryboardGenerated, initialTab = 'char',
  chars = EMPTY, onCharsChange, scenes = EMPTY, onScenesChange, props = EMPTY, onPropsChange,
  subjectsLoading, charsLoadError, scenesLoadError, propsLoadError, onRetryChars, onRetryScenes, onRetryProps,
  onRefreshSubjects, onGoToSeedanceLiveMaterials, onDownloadHistory,
}) {
  const [activeTab, setActiveTab] = useState(initialTab);
  const [selected, setSelected] = useState(null);
  const [creating, setCreating] = useState(null);
  const [voiceSubject, setVoiceSubject] = useState(null);
  const [voiceList, setVoiceList] = useState([]);
  const [voiceNames, setVoiceNames] = useState({});
  const [batchOpen, setBatchOpen] = useState(false);
  const [confirmStoryboardOpen, setConfirmStoryboardOpen] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);
  const [certificationMode, setCertificationMode] = useState(false);
  const [showCertificationBanner, setShowCertificationBanner] = useState(true);
  const [certificationGroups, setCertificationGroups] = useState([]);
  const [certificationBySubject, setCertificationBySubject] = useState({});
  const [materialTarget, setMaterialTarget] = useState(null);
  const [materials, setMaterials] = useState([]);
  const [materialId, setMaterialId] = useState('');
  const [extractSelection, setExtractSelection] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const mutationRef = useRef(false);
  const lifetime = useRef(null);

  const batchModels = useAvailableModels('image', batchOpen);
  const imageModels = useMemo(() => normalizeSubjectImageModels(batchModels.models), [batchModels.models]);
  const subjects = activeTab === 'char' ? chars : activeTab === 'scene' ? scenes : props;
  const selectedSubject = subjects.find(item => item.id === selected);
  const charVoices = Object.fromEntries(chars.map(item => [item.id, item.voiceRef]));
  const counts = { char: chars.length, scene: scenes.length, prop: props.length };

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, [ownerId, projectId]);

  const refreshShared = useCallback(async () => {
    const controller = lifetime.current;
    if (!controller || controller.signal.aborted) return;
    await onRefreshSubjects?.(projectId, getAuthSessionGeneration());
  }, [onRefreshSubjects, projectId]);
  const refresh = useCallback(async () => {
    const scope = lifetime.current;
    try { await refreshShared(); }
    finally { if (scope && scope === lifetime.current && !scope.signal.aborted) setRefreshToken(value => value + 1); }
  }, [refreshShared]);
  const tasks = useDramaSubjectTasks({ projectId, ownerId, refresh });
  const activeTasks = Object.values(tasks.active);
  const loadingSubjects = Object.fromEntries(activeTasks.flatMap(record => (record.subjectIds ?? [record.subjectId]).map(id => [id, true])));
  const unresolvedSubjects = Object.fromEntries(Object.values(tasks.outcomes).filter(item => item.needsCheck).map(item => [item.subjectId, true]));
  const latestOutcomes = subjects.filter(item => tasks.outcomes[item.id]);

  useEffect(() => {
    if (!chars.some(item => item.voiceRef)) return;
    const controller = new AbortController();
    apiGetVoices({ tab: 'all' }).then(items => {
      if (!controller.signal.aborted) setVoiceList(items);
    }).catch(cause => {
      if (!controller.signal.aborted) showGlobalToast(cause.message, 'warning');
    });
    return () => controller.abort();
  }, [chars]);

  useEffect(() => {
    if (!onExtractSubjects) return;
    void onExtractSubjects();
  }, [onExtractSubjects]);

  useEffect(() => {
    if (chars.length || scenes.length || props.length) onUnlockStep?.('subject');
  }, [chars.length, props.length, scenes.length, onUnlockStep]);

  useEffect(() => {
    if (!certificationMode) return;
    const controller = new AbortController();
    const options = { signal: controller.signal };
    Promise.all([
      apiListLiveMaterialGroups({ ...options, includeAigc: true }),
      apiListLiveMaterialSubjectBindings(projectId, options),
    ]).then(([groups, bindings]) => {
      if (!controller.signal.aborted) {
        setCertificationGroups(groups);
        setCertificationBySubject(Object.fromEntries(bindings.map(binding => [binding.subjectId, binding.status])));
      }
    }).catch(cause => {
      if (!controller.signal.aborted) showGlobalToast(cause.message, 'warning');
    });
    return () => controller.abort();
  }, [certificationMode, chars, projectId]);

  useEffect(() => {
    if (!materialTarget?.groupId) return;
    const controller = new AbortController();
    apiListLiveMaterialAssets(materialTarget.groupId, { signal: controller.signal }).then(items => {
      if (!controller.signal.aborted) setMaterials(items.filter(item => item.state === 'active' && item.assetType === 'image'));
    }).catch(cause => {
      if (!controller.signal.aborted) setError(cause.message);
    });
    return () => controller.abort();
  }, [materialTarget]);

  const applySubject = ({ kind, id, primaryCandidateId, ...updates }) => {
    const setter = kind === 'character' ? onCharsChange : kind === 'scene' ? onScenesChange : onPropsChange;
    setter?.(previous => {
      const list = previous ?? [];
      const existing = list.find(item => item.id === id);
      const samePrimary = primaryCandidateId === existing?.primaryCandidateId;
      const updated = { ...existing, ...updates, kind, id, primaryCandidateId,
        imageUrl: samePrimary ? existing?.imageUrl : null };
      return normalizeSubjects([...list.filter(item => item.id !== id), updated]);
    });
  };

  const mutate = async (action) => {
    const controller = lifetime.current;
    if (!controller || controller.signal.aborted || mutationRef.current || archived) return false;
    mutationRef.current = true;
    setSaving(true);
    setError('');
    const session = getAuthSessionGeneration();
    const current = () => !controller.signal.aborted && session === getAuthSessionGeneration();
    try {
      await action(controller.signal, current);
      return current();
    } catch (cause) {
      if (current()) { setError(cause.message); showGlobalToast(cause.message, 'error'); }
      return false;
    } finally {
      mutationRef.current = false;
      if (current()) setSaving(false);
    }
  };

  const handleCreate = () => mutate(async (signal, current) => {
    if (!creating.name.trim()) throw new Error('请输入主体名称');
    const created = await apiCreateSubject(projectId, { ...creating, name: creating.name.trim(), signal });
    if (!current()) return;
    applySubject(created);
    setSelected(created.id);
    setCreating(null);
  });

  const handleDelete = subjectId => mutate(async (signal, current) => {
    const subject = subjects.find(item => item.id === subjectId);
    if (!subject) return;
    await apiDeleteSubject(projectId, subjectId, { baseRevision: subject.revision, signal });
    if (!current()) return;
    const setter = activeTab === 'char' ? onCharsChange : activeTab === 'scene' ? onScenesChange : onPropsChange;
    setter?.(previous => previous.filter(item => item.id !== subjectId));
    setSelected(previous => previous === subjectId ? null : previous);
  });

  const handleCopy = async (subject, options) => {
    const copied = await apiDuplicateSubject(projectId, subject.id, options);
    options.signal.throwIfAborted();
    applySubject(copied);
    await refreshShared();
    return copied;
  };

  const handleDownload = async subjectId => {
    const subject = subjects.find(item => item.id === subjectId);
    const feedback = startDownloadFeedback();
    try {
      const candidates = await apiGetSubjectImages(projectId, subjectId, { signal: lifetime.current.signal });
      const primary = candidates.items.find(item => item.id === candidates.primaryCandidateId);
      if (!primary) throw new Error('该主体尚未设置定稿图');
      const blob = await apiDownloadSubjectImage(projectId, primary.assetId, { onProgress: feedback.setProgress });
      downloadBlob(blob, subjectFilename(projectName, subject, blob));
      await feedback.complete();
    } catch (cause) { await feedback.fail(cause.message); }
  };

  const handleVoice = (subject, voiceRef, name) => mutate(async (signal, current) => {
    const updated = await apiUpdateSubject(projectId, subject.id, {
      baseRevision: subject.revision, voiceRef, signal,
    });
    if (!current()) return;
    applySubject(updated);
    setVoiceNames(previous => ({ ...previous, [subject.id]: name }));
    setVoiceSubject(null);
    showGlobalToast(voiceRef ? '音色已保存' : '音色已取消', 'success');
  });

  const handleMaterial = () => mutate(async (signal, current) => {
    const updated = await apiBindSubjectFinalAsset(projectId, materialTarget.subject.id, {
      baseRevision: materialTarget.subject.revision, materialId, signal,
    });
    if (!current()) return;
    applySubject(updated);
    setMaterialTarget(null);
    showGlobalToast(materialId ? '认证素材已绑定' : '认证素材已解绑', 'success');
  });

  const handleBatch = async ({ model, resolution, mode, subjectIds, onlyWithoutPrimary }) => {
    const accepted = await tasks.submit({ type: 'batch-subject', tab: activeTab, subjectIds }, {
      action: 'batch', input: {
        ...buildSubjectGenerationParams({ model, resolution, generationMode: mode }),
        baseRevision: projectRevision, subjectIds, onlyWithoutPrimary,
      },
    });
    if (accepted) setBatchOpen(false);
  };

  if (isExtractingSubjects) return <SubjectExtractionLoading message={subjectExtractionStatusMessage || '正在提取主体…'} />;
  if (subjectsLoading && !chars.length && !scenes.length && !props.length) return <SubjectDataLoading />;

  return <SubjectWorkspace projectName={projectName} activeTab={activeTab} counts={counts} onBack={onBack}
    onAddSubject={archived ? undefined : () => setCreating({ kind: kinds[activeTab], name: '', requestId: crypto.randomUUID() })}
    onBatchGenerate={archived ? undefined : () => setBatchOpen(true)}
    onStartStoryboard={() => isStoryboardGenerated ? setConfirmStoryboardOpen(true) : onStartStoryboard?.()}
    isSeedanceCertificationMode={certificationMode}
    onEnterSeedanceCertification={() => setCertificationMode(true)}
    onExitSeedanceCertification={() => setCertificationMode(false)}
    onTabChange={tab => { setActiveTab(tab); setSelected(null); setCertificationMode(false); }}
    gridProps={{
      activeTab, chars, scenes, props, charVoices, charVoiceNames: voiceNames, voiceList,
      selectedChar: activeTab === 'char' ? selectedSubject : null,
      selectedScene: activeTab === 'scene' ? selectedSubject : null,
      selectedProp: activeTab === 'prop' ? selectedSubject : null,
      batchLoadingSubjects: loadingSubjects, charsLoadError, scenesLoadError, propsLoadError,
      onRetryChars, onRetryScenes, onRetryProps, onVoiceClick: setVoiceSubject,
      onVoiceRemove: subject => handleVoice(subject, null, null),
      onSelect: (_, subject) => setSelected(subject.id),
      onDownloadImage: handleDownload,
      onDeleteSubject: archived ? undefined : handleDelete,
      onAdd: archived ? undefined : () => setCreating({ kind: kinds[activeTab], name: '', requestId: crypto.randomUUID() }),
      emptyIcons: SubjectEmptyIcons,
      certificationMode, certificationBySubject, certificationGroups,
      onCertificationClick: (subject, group) => {
        setError('');
        setMaterials([]);
        setMaterialId(group ? '' : null);
        setMaterialTarget({ subject, groupId: group?.id });
      },
      onCertificationCreateGroup: onGoToSeedanceLiveMaterials,
      showCertificationBanner, onCloseCertificationBanner: () => setShowCertificationBanner(false),
    }}>
    {latestOutcomes.length > 0 && <ul className="max-h-[116px] shrink-0 overflow-auto text-sm text-[#FFFFFFCC]" aria-label="主体任务结果">
      {latestOutcomes.map(item => {
        const outcome = tasks.outcomes[item.id];
        return <li key={item.id} className="flex items-center gap-[8px]">
          <span>{item.name} · {taskLabels[outcome.status]}{outcome.candidateIds?.length > 0 && ` · ${outcome.candidateIds.length} 张候选图`}{outcome.errorCode && `（${outcome.errorCode}）`}</span>
          {outcome.needsCheck && <Button size="small" variant="secondary" disabled={loadingSubjects[item.id]}
            onClick={() => tasks.recheck(item.id)}>查询原任务</Button>}
        </li>;
      })}
    </ul>}
    {extractError && <SubjectExtractionError onRetry={onRetryExtractSubjects ?? onExtractSubjects} />}
    {onExtractSelected && !archived && <Button size="small" variant="secondary" className="self-start"
      onClick={() => setExtractSelection([])}>按分集提取主体</Button>}
    {selectedSubject && <EditSubjectPanel key={selectedSubject.id} projectId={projectId} subject={selectedSubject}
      tab={activeTab} tabLabel={labels[activeTab]} refreshToken={refreshToken} onClose={() => setSelected(null)}
      onSubjectChange={applySubject} onCopy={handleCopy} isGenerating={Boolean(loadingSubjects[selectedSubject.id])}
      taskUnresolved={Boolean(unresolvedSubjects[selectedSubject.id])} submitTask={tasks.submit}
      onRefreshSubjects={refreshShared} onDownloadHistory={onDownloadHistory} archived={archived} />}
    {creating && <ConfirmDialog title={`新增${labels[activeTab]}`} manageFocus busy={saving} confirmText="创建"
      confirmDisabled={!creating.name.trim()} confirmVariant="accent" onConfirm={handleCreate} onCancel={() => setCreating(null)}>
      <TextField label="名称" value={creating.name} maxLength={100} onChange={event => setCreating({ ...creating, name: event.target.value })} />
      {error && <p role="alert">{error}</p>}
    </ConfirmDialog>}
    {voiceSubject && !archived && <DubbingVoiceModal open currentVoice={voiceSubject.voiceRef}
      onClose={() => setVoiceSubject(null)} onConfirm={(id, name) => handleVoice(voiceSubject, id, name)} />}
    {batchOpen && <BatchGenerateModal key={activeTab} onClose={() => setBatchOpen(false)} onConfirm={handleBatch} activeTab={activeTab}
      models={imageModels} modelsLoading={batchModels.loading} modelsError={batchModels.error} retryModels={batchModels.retry}
      subjects={subjects} unavailable={{ ...unresolvedSubjects, ...loadingSubjects }} limit={SUBJECT_BATCH_LIMIT}
      generating={activeTasks.some(task => task.type === 'batch-subject' && task.tab === activeTab && task.submissionUnknown)} />}
    {confirmStoryboardOpen && <ConfirmStoryboardModal onCancel={() => setConfirmStoryboardOpen(false)}
      onConfirm={async () => { setConfirmStoryboardOpen(false); await onRegenerateStoryboard?.(); }} />}
    {materialTarget && !archived && <ConfirmDialog title={materialTarget.groupId ? '绑定已审核的图片素材' : '解绑认证素材？'}
      confirmText={materialTarget.groupId ? '绑定' : '解绑'} manageFocus busy={saving}
      confirmDisabled={Boolean(materialTarget.groupId && !materialId)} onConfirm={handleMaterial} onCancel={() => setMaterialTarget(null)}>
      {materialTarget.groupId && <Select options={materials.map(item => ({ value: item.materialId, label: item.name }))}
        value={materialId} onChange={setMaterialId} placeholder="请选择认证图片" />}
      {materialTarget.groupId && !materials.length && !error && <p>暂无已审核的图片素材</p>}
      {error && <p role="alert">{error}</p>}
    </ConfirmDialog>}
    {extractSelection && <ConfirmDialog title="选择提取主体的正式分集" confirmText="开始提取" manageFocus
      confirmDisabled={!extractSelection.length} onCancel={() => setExtractSelection(null)}
      onConfirm={() => { const ids = extractSelection; setExtractSelection(null); void onExtractSelected(ids); }}>
      <div className="flex max-h-[320px] flex-col gap-[8px] overflow-auto">
        {episodes.filter(episode => episode.text?.trim()).map(episode => {
          const checked = extractSelection.includes(episode.id);
          return <label className="flex gap-[8px]" key={episode.id}>
            <Checkbox checked={checked} onChange={() => setExtractSelection(previous => checked
              ? previous.filter(id => id !== episode.id) : previous.length < 10 ? [...previous, episode.id] : previous)} />
            第 {episode.episodeNumber} 集 · {episode.title}
          </label>;
        })}
      </div>
    </ConfirmDialog>}
  </SubjectWorkspace>;
}
