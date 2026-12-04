/**
 * @file BatchGenerateModals.jsx
 * @structure-index
 *
 * ─── 批量生成弹窗 ──────────────────────────────────────────────────
 *   BatchImageModal L175  模型、分辨率选择和确认区
 *   BatchVideoModal L212  模型、分辨率、时长、音效选择和确认区
 *
 * ─── 依赖边界 ─────────────────────────────────────────────────────
 *   仅通过 shotCount、shots、projectRatio、onClose、onConfirm 接收页面数据；
 *   页面继续负责生成 API、任务轮询、状态更新、持久化和 Toast。
 *   模型能力请求只服务于选择器展示，不读取页面 Store 或页面闭包。
 *
 * ─── 更新记录 ─────────────────────────────────────────────────────
 *   2026-10-30  批量视频模型接入 Vega 标识匹配，沿用现有图标淡化规则。
 *   2026-07-15  从 StoryboardPage 抽离批量生成图片/视频弹窗，选择器复用 ui/Select
 *   2026-07-29  批量生成图/视频增加“仅生成未定稿”筛选，状态随确认参数返回页面
 *   2026-10-30  模型菜单按实际行高限制为最多 7.5 项，超出后内部滚动
 *   2026-12-04  只用平台有效默认预选，批量视频回传所选目录项用于逐镜模式判断。
 */
import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import Toggle from '../Toggle';
import Checkbox from '../Checkbox';
import { Button, ModelIcon, Select } from '../ui';
import { useAvailableModels } from '../../hooks/useAvailableModels';
import ModelReadStatus from '../feedback/ModelReadStatus';
import { normalizeStoryboardModelList, storyboardResolutionOptions } from '../../utils/storyboardModelAdapter';

const FONT = "'AlibabaPuHuiTi_2_55_Regular','Alibaba PuHuiTi 2.0',system-ui,sans-serif";
const FONT_MEDIUM = "'AlibabaPuHuiTi_2_65_Medium','Alibaba PuHuiTi 2.0',system-ui,sans-serif";

function ModalOverlay({ onClose, children }) {
  return createPortal(
    <div
      style={{
        position: 'fixed', inset: 0, zIndex: 1000,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        backgroundColor: 'rgba(0,0,0,0.60)',
        backdropFilter: 'blur(12px)', WebkitBackdropFilter: 'blur(12px)',
      }}
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose?.(); }}
    >
      {children}
    </div>,
    document.body,
  );
}

function ModalCloseButton({ onClick }) {
  return (
    <button
      type="button"
      aria-label="关闭"
      onClick={onClick}
      style={{
        width: '28px', height: '28px', display: 'flex', alignItems: 'center', justifyContent: 'center',
        border: 0, borderRadius: '6px', cursor: 'pointer', flexShrink: 0,
        backgroundColor: 'transparent',
      }}
    >
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M2.667 2.667L13.333 13.333" stroke="#FFFFFF" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M2.667 13.333L13.333 2.667" stroke="#FFFFFF" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  );
}

function ModalActions({ disabled, onClose, onConfirm, onlyUndrafted, onOnlyUndraftedChange }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '16px', padding: '16px 24px' }}>
      <label
        style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer', userSelect: 'none', minWidth: 0 }}
        onClick={() => onOnlyUndraftedChange?.(!onlyUndrafted)}
      >
        <Checkbox checked={onlyUndrafted} style={{ pointerEvents: 'none' }} />
        <span style={{ fontSize: '14px', lineHeight: '18px', color: 'rgba(255,255,255,0.80)', fontFamily: FONT, whiteSpace: 'nowrap' }}>
          仅生成未定稿
        </span>
      </label>
      <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flexShrink: 0 }}>
        <Button variant="secondary" size="large" onClick={onClose}>取消</Button>
        <Button variant="accent" size="large" disabled={disabled} onClick={onConfirm}>开始生成</Button>
      </div>
    </div>
  );
}

function ModelSelect({ modelList, model, placeholder, loading, disabled, onChange }) {
  const currentLabel = modelList.find((item) => item.value === model)?.label || model;
  return (
    <Select
      label="选择模型"
      menuMaxHeight={34 * 7.5 + 4 + 2} // 7.5 项 + 顶部内距 + 上下边框
      width="100%"
      value={model}
      displayValue={loading ? '加载中...' : (currentLabel || placeholder)}
      options={modelList.map((item) => ({ ...item, icon: <ModelIcon name={item.label} modelId={item.value} /> }))}
      startIcon={(
        <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: 16, height: 16, flexShrink: 0, opacity: 0.8 }}>
          <ModelIcon name={currentLabel} modelId={model} />
        </span>
      )}
      loading={loading}
      disabled={disabled}
      selectedOptionColor="#FFFFFF"
      selectedOptionBackground="rgba(255,255,255,0.08)"
      optionHoverBackground="rgba(255,255,255,0.05)"
      onChange={onChange}
    />
  );
}

function CapabilitySelect({ label, value, options, onChange }) {
  return (
    <Select
      label={label}
      width="100%"
      value={value}
      options={options}
      selectedOptionColor="#FFFFFF"
      selectedOptionBackground="rgba(255,255,255,0.08)"
      optionHoverBackground="rgba(255,255,255,0.05)"
      onChange={onChange}
    />
  );
}

function ModalShell({ title, onClose, children, actions }) {
  return (
    <ModalOverlay onClose={onClose}>
      <div style={{ display: 'flex', flexDirection: 'column', width: '400px', backgroundColor: '#161616', borderRadius: '16px', boxShadow: '0 8px 32px rgba(0,0,0,0.60)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px', justifyContent: 'space-between', padding: '16px 24px' }}>
          <span style={{ flex: 1, fontSize: '16px', lineHeight: '20px', color: '#FFFFFF', fontFamily: FONT_MEDIUM, fontWeight: 500 }}>{title}</span>
          <ModalCloseButton onClick={onClose} />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', padding: '8px 24px' }}>{children}</div>
        {actions}
      </div>
    </ModalOverlay>
  );
}

function CountRow({ label, count }) {
  return (
    <div style={{ display: 'flex', gap: '8px', alignSelf: 'stretch', alignItems: 'flex-start', justifyContent: 'space-between' }}>
      <span style={{ fontSize: '14px', lineHeight: '18px', color: 'rgba(255,255,255,0.60)', fontFamily: FONT, flexShrink: 0 }}>{label}</span>
      <span style={{ fontSize: '14px', lineHeight: '18px', color: '#FFFFFF', fontFamily: FONT, flexShrink: 0 }}>{count}个</span>
    </div>
  );
}


function durationOptionsFor(model) {
  const range = model?.durationRange;
  if (!range) return [];
  if (Array.isArray(range) && range.length === 2 && typeof range[0] === 'number' && typeof range[1] === 'number') {
    return Array.from({ length: range[1] - range[0] + 1 }, (_, index) => `${range[0] + index}s`);
  }
  return Array.isArray(range) ? range : [];
}

function mostCommonShotDuration(shots) {
  const counts = new Map();
  for (const shot of shots ?? []) {
    const raw = shot?.params?.duration;
    if (!raw) continue;
    const value = String(raw).endsWith('s') ? String(raw) : `${raw}s`;
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
}

export function BatchImageModal({ shots = [], shotCount, onClose, onConfirm, projectRatio }) {
  const { models, defaultModel, loading: modelsLoading, error: modelsError, retry: retryModels } = useAvailableModels('image');
  const defaultModelRef = defaultModel?.modelRef;
  const modelList = useMemo(() => normalizeStoryboardModelList(models, 'image', defaultModelRef), [models, defaultModelRef]);
  const [selectedModelRef, setSelectedModelRef] = useState('');
  const [selectedResolution, setResolution] = useState('');
  const [onlyUndrafted, setOnlyUndrafted] = useState(true);
  const selected = modelList.find(item => item.value === selectedModelRef) ?? modelList.find(item => item.is_default);
  const model = selected?.value ?? '';
  const resolutionOptions = storyboardResolutionOptions(selected, projectRatio);
  const resolution = resolutionOptions.includes(selectedResolution) ? selectedResolution : (resolutionOptions[0] ?? '');
  const canSelectModel = !modelsLoading && !modelsError && modelList.length > 0;
  const canGenerate = canSelectModel && Boolean(selected);

  const undraftedCount = shots.length > 0
    ? shots.filter(shot => !shot.finalImageCandidateId).length
    : shotCount || 0;

  function confirm() {
    if (!canGenerate) return;
    onConfirm?.({ model, resolution, only_undrafted: onlyUndrafted, imageParameters: selected.imageParameters });
    onClose?.();
  }

  return (
    <ModalShell title="批量生成分镜图" onClose={onClose} actions={<ModalActions disabled={!canGenerate} onClose={onClose} onConfirm={confirm} onlyUndrafted={onlyUndrafted} onOnlyUndraftedChange={setOnlyUndrafted} />}>
      <CountRow label="待生成的分镜图数量" count={onlyUndrafted ? undraftedCount : (shots.length || shotCount || 0)} />
      <ModelReadStatus loading={modelsLoading} error={modelsError} empty={!modelList.length} onRetry={retryModels} />
      {canSelectModel && !selected && (
        <p role="status" className="text-text-secondary text-font-size-14">请手动选择模型，或在首页 API 配置中设置默认图片模型。</p>
      )}
      <ModelSelect modelList={modelList} model={model} placeholder="请选择图片模型" loading={modelsLoading} disabled={!canSelectModel} onChange={setSelectedModelRef} />
      <CapabilitySelect label="分辨率" value={resolution} options={resolutionOptions} onChange={setResolution} />
    </ModalShell>
  );
}

export function BatchVideoModal({ shots, onClose, onConfirm, projectRatio }) {
  const { models, defaultModel, loading: modelsLoading, error: modelsError, retry: retryModels } = useAvailableModels('video');
  const defaultModelRef = defaultModel?.modelRef;
  const modelList = useMemo(() => normalizeStoryboardModelList(models, 'video', defaultModelRef), [models, defaultModelRef]);
  const [selectedModelRef, setSelectedModelRef] = useState('');
  const [selectedResolution, setResolution] = useState('');
  const [selectedDuration, setDuration] = useState('');
  const [sound, setSound] = useState(true);
  const [onlyUndrafted, setOnlyUndrafted] = useState(true);
  const selected = modelList.find(item => item.value === selectedModelRef) ?? modelList.find(item => item.is_default);
  const model = selected?.value ?? '';
  const resolutionOptions = storyboardResolutionOptions(selected, projectRatio);
  const resolution = resolutionOptions.includes(selectedResolution) ? selectedResolution : (resolutionOptions[0] ?? '');
  const durationOptions = durationOptionsFor(selected);
  const preferredDuration = selectedDuration || mostCommonShotDuration(shots);
  const duration = durationOptions.includes(preferredDuration) ? preferredDuration : (durationOptions[0] ?? '');
  const canSelectModel = !modelsLoading && !modelsError && modelList.length > 0;
  const canGenerate = canSelectModel && Boolean(selected);

  const undraftedCount = (shots || []).filter(shot => !shot.finalVideoCandidateId).length;

  function confirm() {
    if (!canGenerate) return;
    onConfirm?.({ model, resolution, duration, sound, only_undrafted: onlyUndrafted }, selected);
    onClose?.();
  }

  return (
    <ModalShell title="批量生成分镜视频" onClose={onClose} actions={<ModalActions disabled={!canGenerate} onClose={onClose} onConfirm={confirm} onlyUndrafted={onlyUndrafted} onOnlyUndraftedChange={setOnlyUndrafted} />}>
      <CountRow label="待生成的分镜视频数量" count={onlyUndrafted ? undraftedCount : (shots?.length || 0)} />
      <ModelReadStatus loading={modelsLoading} error={modelsError} empty={!modelList.length} onRetry={retryModels} />
      {canSelectModel && !selected && (
        <p role="status" className="text-text-secondary text-font-size-14">请手动选择模型，或在首页 API 配置中设置默认视频模型。</p>
      )}
      <ModelSelect modelList={modelList} model={model} placeholder="请选择视频模型" loading={modelsLoading} disabled={!canSelectModel} onChange={setSelectedModelRef} />
      <CapabilitySelect label="分辨率" value={resolution} options={resolutionOptions} onChange={setResolution} />
      <CapabilitySelect label="时长" value={duration} options={durationOptions} onChange={setDuration} />
      <div style={{ display: 'flex', gap: '8px', alignSelf: 'stretch', alignItems: 'center', justifyContent: 'space-between' }}>
        <span style={{ fontSize: '14px', lineHeight: '18px', color: 'rgba(255,255,255,0.60)', fontFamily: FONT, flexShrink: 0 }}>音效</span>
        <Toggle value={sound} onChange={setSound} />
      </div>
    </ModalShell>
  );
}
