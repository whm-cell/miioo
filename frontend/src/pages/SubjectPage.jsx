/**
 * @file SubjectPage.jsx
 * @structure-index
 *   主体类型、逐项状态与下载文件名  L51–L65
 *   页面入口、状态及批量图片模型  L67–L111
 *   归属清理、任务恢复、数据刷新与认证读取  L113–L187
 *   主体增删、下载、音色、认证、解绑和批量提交  L189–L386
 *   读取首集分镜来源与进入分镜页  L388–L406
 *   加载状态、主体网格、逐项结果、编辑面板及弹窗  L408–L476
 * 更新记录  2026-12-18 角色音色按当前目录核对，按需读取旧试听。
 *   2026-12-17 逐主体展示失败原因，认证审核与同步拒绝在原提示位展示公开说明。
 *   2026-12-03 保留三类网格与分镜导航。候选、主图和参考图通过 EditSubjectPanel 编排。
 *   2026-12-03 主体提取由剧本步骤触发，主体页展示加载状态和重试操作。
 *   2026-12-04 批量主体生成使用图片目录的有效默认与手选模型。
 *   2026-12-04 主体提取失败面板显示具体原因与恢复提示。
 *   2026-12-09 角色卡选组登记当前定稿图，审核通过后绑定。
 *   2026-12-12 按音色引用更新显示名称，删除音色不自动改写角色绑定。
 *   2026-12-13 进入已有分镜前读取首集来源，工作簿直接查看，普通分镜保留确认。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  apiCreateSubject, apiDeleteSubject, apiDownloadSubjectImage, apiGetSubjectImages,
  apiUpdateSubject, SUBJECT_BATCH_LIMIT,
} from '../api/subject.js';
import {
  apiBindSubjectFinalAsset, apiListLiveMaterialGroups, apiListLiveMaterialSubjectBindings,
  apiUploadLiveMaterialAsset, waitForLiveMaterialReview,
} from '../api/liveMaterials.js';
import { dramaId, dramaRevision } from '../api/dramaRequest.js';
import { apiGetDramaStoryboard } from '../api/dramaStoryboard.js';
import { apiGetVoices, apiResolveVoicePreview } from '../api/voices.js';
import { getAuthRequestSignal, getAuthSessionGeneration } from '../api/request.js';
import { useDramaSubjectTasks } from '../hooks/useDramaSubjectTasks.js';
import { useAvailableModels } from '../hooks/useAvailableModels.js';
import { showGlobalToast } from '../stores/toastStore';
import { downloadBlob } from '../utils/downloadBlob.js';
import { startDownloadFeedback } from '../utils/downloadFeedback.js';
import { normalizeSubjects } from '../utils/subjectAdapter';
import { resolvePublicErrorMessage } from '../utils/ProviderModelMessages.js';
import { materialFailureMessage } from '../components/assets/SeedanceMaterialView.js';
import BatchGenerateModal from '../components/BatchGenerateModal';
import ConfirmDialog from '../components/ConfirmDialog';
import { DubbingVoiceModal } from '../components/creation';
import { Button, TextField } from '../components/ui';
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

const sameCertificationImage = (character, certification) => character && certification
  && character.primaryCandidateId === certification.candidateId && character.primaryAssetId === certification.assetId;

function subjectFilename(projectName, subject, blob) {
  const basename = `${projectName}_${labels[subject.kind === 'character' ? 'char' : subject.kind]}_${subject.name}`
    .replace(/[\\/:*?"<>|]/g, '_');
  const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[blob.type];
  return extension ? `${basename}.${extension}` : basename;
}

export default function SubjectPage({
  projectId, projectRevision, ownerId, projectName, archived = false, onBack, onUnlockStep,
  episodes, onStartStoryboard, onRegenerateStoryboard, onExtractSubjects, onRetryExtractSubjects,
  extractError, isExtractingSubjects, subjectExtractionStatusMessage, isStoryboardGenerated, initialTab = 'char',
  chars = EMPTY, onCharsChange, scenes = EMPTY, onScenesChange, props = EMPTY, onPropsChange,
  subjectsLoading, charsLoadError, scenesLoadError, propsLoadError, onRetryChars, onRetryScenes, onRetryProps,
  onRefreshSubjects, onGoToSeedanceLiveMaterials,
}) {
  const [activeTab, setActiveTab] = useState(initialTab);
  const [selected, setSelected] = useState(null);
  const [creating, setCreating] = useState(null);
  const [voiceSubject, setVoiceSubject] = useState(null);
  const [voiceList, setVoiceList] = useState(null);
  const [voiceNames, setVoiceNames] = useState({});
  const [batchOpen, setBatchOpen] = useState(false);
  const [confirmStoryboardOpen, setConfirmStoryboardOpen] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);
  const [certificationMode, setCertificationMode] = useState(false);
  const [showCertificationBanner, setShowCertificationBanner] = useState(true);
  const [certificationGroups, setCertificationGroups] = useState([]);
  const [certifications, setCertifications] = useState({});
  const [unbindTarget, setUnbindTarget] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const mutationRef = useRef(false);
  const readingStoryboard = useRef(false);
  const lifetime = useRef(null);
  const certificationLocks = useRef(new Set());
  const latestChars = useRef(chars);

  const imageCatalog = useAvailableModels('image', batchOpen);
  const defaultImageModelRef = imageCatalog.defaultModel?.modelRef;
  const imageModels = useMemo(() => normalizeSubjectImageModels(imageCatalog.models, defaultImageModelRef),
    [imageCatalog.models, defaultImageModelRef]);
  const subjects = activeTab === 'char' ? chars : activeTab === 'scene' ? scenes : props;
  const selectedSubject = subjects.find(item => item.id === selected);
  const charVoices = Object.fromEntries(chars.map(item => [item.id, item.voiceRef]));
  const charVoiceNames = Object.fromEntries(chars.map(({ id, voiceRef }) => [
    id, voiceNames[voiceRef] === null ? '音色已删除' : voiceNames[voiceRef],
  ]));
  const counts = { char: chars.length, scene: scenes.length, prop: props.length };
  const certificationBySubject = Object.fromEntries(chars.flatMap(character => {
    const certification = certifications[character.id];
    return sameCertificationImage(character, certification) ? [[character.id, certification.status]] : [];
  }));

  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    certificationLocks.current = new Set();
    return () => controller.abort();
  }, [ownerId, projectId]);

  useLayoutEffect(() => { latestChars.current = chars; }, [chars]);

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
    apiGetVoices({ tab: 'all', signal: controller.signal }).then(items => {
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
    if (!certificationMode || !projectId) return;
    const controller = new AbortController();
    apiListLiveMaterialGroups({ signal: controller.signal, includeAigc: true }).then(groups => {
      if (!controller.signal.aborted) setCertificationGroups(groups);
    }).catch(() => {
      if (!controller.signal.aborted) showGlobalToast('暂时无法读取认证素材组', 'warning');
    });
    return () => controller.abort();
  }, [certificationMode, ownerId, projectId]);

  useEffect(() => {
    if (!certificationMode || !projectId) return;
    const controller = new AbortController();
    apiListLiveMaterialSubjectBindings(chars, { signal: controller.signal }).then(bindings => {
      if (controller.signal.aborted) return;
      const statuses = new Map(bindings.map(binding => [binding.subjectId, binding.status]));
      setCertifications(previous => Object.fromEntries(chars.flatMap(character => {
        const local = previous[character.id];
        const status = statuses.get(character.id);
        if (sameCertificationImage(character, local) && (certificationLocks.current.has(character.id) || (!status && local.status === 'failed'))) {
          return [[character.id, local]];
        }
        return status ? [[character.id, { status, candidateId: character.primaryCandidateId, assetId: character.primaryAssetId }]] : [];
      })));
    }).catch(() => {
      if (!controller.signal.aborted) showGlobalToast('暂时无法读取角色认证状态', 'warning');
    });
    return () => controller.abort();
  }, [certificationMode, chars, ownerId, projectId]);

  const applySubject = ({ kind, id, primaryCandidateId, ...updates }) => {
    const setter = kind === 'character' ? onCharsChange : kind === 'scene' ? onScenesChange : onPropsChange;
    setter?.(previous => {
      const list = previous ?? [];
      const existing = list.find(item => item.id === id);
      const samePrimary = primaryCandidateId === existing?.primaryCandidateId;
      const updated = { ...existing, ...updates, kind, id, primaryCandidateId,
        imageUrl: samePrimary ? existing?.imageUrl : null,
        primaryAssetId: samePrimary ? existing?.primaryAssetId : null };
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
    if (voiceRef) setVoiceNames(previous => previous[voiceRef] === null ? previous : { ...previous, [voiceRef]: name });
    setVoiceSubject(null);
    showGlobalToast(voiceRef ? '音色已保存' : '音色已取消', 'success');
  });

  const handleVoiceDeleted = id => {
    setVoiceList(items => items?.filter(item => item.voice_id !== id));
    setVoiceNames(previous => ({ ...previous, [id]: null }));
  };

  const leaveCertification = () => {
    setCertificationMode(false);
    setUnbindTarget(null);
  };

  const handleCertification = async (subject, group) => {
    const controller = lifetime.current;
    if (!controller || controller.signal.aborted || !certificationMode || activeTab !== 'char' || archived) return false;
    const locks = certificationLocks.current;
    if (locks.has(subject.id)) return false;
    if (!group) {
      setError('');
      setUnbindTarget(subject.id);
      return true;
    }
    const role = latestChars.current.find(item => item.id === subject.id);
    let candidateId, assetId;
    try {
      candidateId = dramaId(role?.primaryCandidateId);
      assetId = dramaId(role?.primaryAssetId);
    } catch {
      showGlobalToast('请先为角色设置定稿主图', 'warning');
      return false;
    }
    if (!Number.isSafeInteger(role.revision) || role.revision < 1) {
      showGlobalToast('缺少当前角色的修订，请刷新后重试', 'error');
      return false;
    }

    locks.add(role.id);
    const signal = getAuthRequestSignal(controller.signal);
    const image = { candidateId, assetId };
    const setStatus = status => setCertifications(statuses => ({ ...statuses, [role.id]: { ...image, status } }));
    const readCurrentRole = () => latestChars.current.find(item => item.id === role.id);
    setStatus('pending');

    let awaitingReview = false;
    try {
      const registered = await apiUploadLiveMaterialAsset(group.id, undefined, { sourceAssetId: assetId, signal });
      if (signal.aborted) return false;
      awaitingReview = true;
      const material = await waitForLiveMaterialReview(registered, { groupId: group.id, sourceAssetId: assetId, signal });
      awaitingReview = false;
      if (signal.aborted) return false;
      if (material.state === 'rejected' || material.state === 'failed' || material.state === 'deleted') {
        setStatus('failed');
        showGlobalToast(materialFailureMessage(material) || '角色认证失败，请检查原素材', 'error', { compact: true });
        return false;
      }
      if (material.state !== 'active') {
        setStatus('failed');
        showGlobalToast('认证结果待确认，请在素材库核对原素材', 'warning');
        return false;
      }
      const latest = readCurrentRole();
      if (!sameCertificationImage(latest, image)) {
        setStatus('failed');
        showGlobalToast('认证期间角色定稿主图已变更，请核对原素材', 'warning');
        return false;
      }
      const updated = await apiUpdateSubject(projectId, role.id, {
        baseRevision: dramaRevision(latest.revision), materialId: material.materialId, signal,
      });
      if (signal.aborted) return false;
      const currentRole = readCurrentRole();
      if (!sameCertificationImage(currentRole, image) || currentRole.revision > updated.revision
        || updated.id !== role.id || updated.primaryCandidateId !== candidateId || updated.materialId !== material.materialId) {
        setStatus('failed');
        showGlobalToast('认证绑定结果待确认，请刷新项目后核对', 'warning');
        return false;
      }
      applySubject(updated);
      setStatus('approved');
      showGlobalToast('认证素材已绑定', 'success');
      return true;
    } catch (cause) {
      if (signal.aborted) return false;
      const uncertain = cause.operationState === 'unknown' || cause.isNetworkError || cause.status >= 500
        || cause.status === 408 || awaitingReview;
      setStatus('failed');
      if (uncertain) {
        showGlobalToast('认证结果待确认，请在素材库核对原素材', 'warning');
      } else {
        showGlobalToast(resolvePublicErrorMessage({
          code: cause.code, message: cause.isFallbackMessage ? undefined : cause.message,
          overrides: { REVISION_CONFLICT: '角色已变更，请重新读取后再绑定' },
          fallback: '角色认证失败，请检查定稿主图和素材组',
        }), 'error', { compact: true });
      }
      return false;
    } finally {
      locks.delete(role.id);
    }
  };

  const handleUnbind = () => mutate(async (signal, current) => {
    const role = latestChars.current.find(item => item.id === unbindTarget);
    if (!role?.materialId) return;
    const updated = await apiBindSubjectFinalAsset(projectId, role.id, {
      baseRevision: dramaRevision(role.revision), materialId: null, signal,
    });
    if (!current()) return;
    applySubject(updated);
    setCertifications(statuses => ({ ...statuses, [role.id]: { status: 'unverified', candidateId: role.primaryCandidateId, assetId: role.primaryAssetId } }));
    setUnbindTarget(null);
    showGlobalToast('认证素材已解绑', 'success');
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

  const handleStartStoryboard = async () => {
    if (readingStoryboard.current) return;
    if (!isStoryboardGenerated) return onStartStoryboard?.();
    const signal = getAuthRequestSignal(lifetime.current.signal);
    readingStoryboard.current = true;
    let snapshot;
    try {
      snapshot = await apiGetDramaStoryboard(episodes[0].id, { signal });
    } catch (cause) {
      if (!signal.aborted) showGlobalToast(cause.isNetworkError || cause.message === cause.code
        ? '读取首集分镜失败，请重试' : cause.message, 'error');
      return;
    } finally {
      readingStoryboard.current = false;
    }
    if (signal.aborted) return;
    if (snapshot.set?.sourceId) return onStartStoryboard?.();
    setConfirmStoryboardOpen(true);
  };

  if (isExtractingSubjects) return <SubjectExtractionLoading message={subjectExtractionStatusMessage || '正在提取主体…'} />;
  if (subjectsLoading && !chars.length && !scenes.length && !props.length) return <SubjectDataLoading />;

  return <SubjectWorkspace projectName={projectName} activeTab={activeTab} counts={counts} onBack={onBack}
    onAddSubject={archived ? undefined : () => setCreating({ kind: kinds[activeTab], name: '', requestId: crypto.randomUUID() })}
    onBatchGenerate={archived ? undefined : () => setBatchOpen(true)}
    onStartStoryboard={handleStartStoryboard}
    isSeedanceCertificationMode={certificationMode}
    onEnterSeedanceCertification={() => setCertificationMode(true)}
    onExitSeedanceCertification={leaveCertification}
    onTabChange={tab => { setActiveTab(tab); setSelected(null); leaveCertification(); }}
    gridProps={{
      activeTab, chars, scenes, props, charVoices, charVoiceNames, voiceList,
      resolveVoicePreview: (id, options) => apiResolveVoicePreview(id, options),
      onVoicePreviewError: message => showGlobalToast(message, 'warning'),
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
      onCertificationClick: handleCertification,
      onCertificationCreateGroup: onGoToSeedanceLiveMaterials,
      showCertificationBanner, onCloseCertificationBanner: () => setShowCertificationBanner(false),
    }}>
    {latestOutcomes.length > 0 && <ul className="max-h-[116px] shrink-0 overflow-auto text-sm text-[#FFFFFFCC]" aria-label="主体任务结果">
      {latestOutcomes.map(item => {
        const outcome = tasks.outcomes[item.id];
        const error = outcome.errorMessage;
        return <li key={item.id} className="flex items-center gap-[8px]">
          <span className="min-w-0 truncate" title={error || undefined}>{item.name} · {taskLabels[outcome.status]}{outcome.candidateIds?.length > 0 && ` · ${outcome.candidateIds.length} 张候选图`}{error && `（${error}）`}</span>
          {outcome.needsCheck && <Button size="small" variant="secondary" disabled={loadingSubjects[item.id]}
            onClick={() => tasks.recheck(item.id)}>查询原任务</Button>}
        </li>;
      })}
    </ul>}
    {extractError && <SubjectExtractionError message={extractError} onRetry={onRetryExtractSubjects ?? onExtractSubjects} />}
    {selectedSubject && <EditSubjectPanel key={selectedSubject.id} projectId={projectId} subject={selectedSubject}
      tab={activeTab} tabLabel={labels[activeTab]} refreshToken={refreshToken} onClose={() => setSelected(null)}
      onSubjectChange={applySubject} isGenerating={Boolean(loadingSubjects[selectedSubject.id])}
      descriptionWorking={activeTasks.some(item => item.subjectId === selectedSubject.id && item.command?.action === 'fields')}
      taskUnresolved={Boolean(unresolvedSubjects[selectedSubject.id])} submitTask={tasks.submit} archived={archived} />}
    {creating && <ConfirmDialog title={`新增${labels[activeTab]}`} manageFocus busy={saving} confirmText="创建"
      confirmDisabled={!creating.name.trim()} confirmVariant="accent" onConfirm={handleCreate} onCancel={() => setCreating(null)}>
      <TextField label="名称" value={creating.name} maxLength={100} onChange={event => setCreating({ ...creating, name: event.target.value })} />
      {error && <p role="alert">{error}</p>}
    </ConfirmDialog>}
    {voiceSubject && !archived && <DubbingVoiceModal open
      currentVoice={voiceNames[voiceSubject.voiceRef] === null ? null : voiceSubject.voiceRef}
      onDeleted={handleVoiceDeleted}
      onClose={() => setVoiceSubject(null)} onConfirm={(id, name) => handleVoice(voiceSubject, id, name)} />}
    {batchOpen && <BatchGenerateModal key={activeTab} onClose={() => setBatchOpen(false)} onConfirm={handleBatch} activeTab={activeTab}
      models={imageModels} modelsLoading={imageCatalog.loading} modelsError={imageCatalog.error} retryModels={imageCatalog.retry}
      subjects={subjects} unavailable={{ ...unresolvedSubjects, ...loadingSubjects }} limit={SUBJECT_BATCH_LIMIT}
      generating={activeTasks.some(task => task.type === 'batch-subject' && task.tab === activeTab && task.submissionUnknown)} />}
    {confirmStoryboardOpen && <ConfirmStoryboardModal onCancel={() => setConfirmStoryboardOpen(false)}
      onConfirm={async () => { setConfirmStoryboardOpen(false); await onRegenerateStoryboard?.(); }} />}
    {unbindTarget && !archived && <ConfirmDialog title="解绑认证素材？" confirmText="解绑" manageFocus busy={saving}
      onConfirm={handleUnbind} onCancel={() => setUnbindTarget(null)}>
      {error && <p role="alert">{error}</p>}
    </ConfirmDialog>}
  </SubjectWorkspace>;
}
