/**
 * @file AssetPickerModal.jsx
 * @structure-index
 *
 *   AssetPickerModal 账号及调用方上下文 L27
 *   AccountAssetPickerModal 跨来源选择、校验和异步确认 L37
 *   AssetPickerSources 分别读取生成历史、我的资产和 Seedance 认证素材
 *   2026-12-16 选中和确认重签后均核对当前模型格式
 *   2026-12-02 接入 Mio 来源与稳定编号，沿用已有选材回调
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { getAuthRequestSignal, getAuthSessionGeneration } from '../api/request';
import { useCreationStore } from '../stores/creationStore';
import { referenceFormatIssue } from '../utils/MediaInputFormats.js';
import ConfirmDialog from './ConfirmDialog';
import { assetPickerCertifiedTypes, assetPickerTypes, createAssetPickerConfirmation, matchesAssetPickerReference } from './assets/AssetPickerData.js';
import { HistoryPickerSource, LibraryPickerSource, SeedancePickerSource } from './assets/AssetPickerSources';
import useAssetSessionGeneration from './assets/useAssetSessionGeneration';
import { Tabs, TextButton } from './ui';

const SOURCES = [
  { value: 'history', label: '生成历史' },
  { value: 'library', label: '我的资产' },
  { value: 'seedance', label: 'Seedance 认证素材库' },
];

export default function AssetPickerModal(props) {
  const ownerId = useCreationStore(state => state.ownerId);
  const sessionGeneration = useAssetSessionGeneration();
  const types = useMemo(() => assetPickerTypes(props.accept ?? 'all'), [props.accept]);
  const certifiedTypes = assetPickerCertifiedTypes(types, props);
  const sessionKey = JSON.stringify([ownerId, sessionGeneration, props.projectId, props.accept,
    props.selectionMode, props.strictAssetType, certifiedTypes]);
  return props.open ? <AccountAssetPickerModal key={sessionKey} {...props} certifiedTypes={certifiedTypes} types={types} /> : null;
}

function AccountAssetPickerModal({
  certifiedTypes, types, accept, allowedInputFormats, selectionMode = 'multiple', strictAssetType, assetFilter, validateSelection,
  preSelectedIds, preSelectedUrls, preSelectedSubjectIds, excludedAssetIds, excludedAssetUrls,
  onConfirm, onClose,
}) {
  const [active, setActive] = useState('history');
  const [selected, setSelected] = useState(new Map());
  const [status, setStatus] = useState({ busy: false, error: '' });
  const [confirm] = useState(() => createAssetPickerConfirmation(setStatus));
  const lifetime = useRef(null);
  const conditions = useRef(null);
  const tabId = useId();

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = { controller, owner: getAuthSessionGeneration() };
    return () => controller.abort();
  }, []);

  const formatIssue = asset => referenceFormatIssue(asset, allowedInputFormats);
  const accepts = asset => !formatIssue(asset) && (!strictAssetType || asset.assetType === accept) && (!assetFilter || assetFilter(asset));
  const isPreselected = asset => matchesAssetPickerReference(asset, { ids: preSelectedIds, urls: preSelectedUrls, subjectIds: preSelectedSubjectIds });
  const isExcluded = asset => matchesAssetPickerReference(asset, { ids: excludedAssetIds, urls: excludedAssetUrls });
  const isEligible = asset => accepts(asset) && !isPreselected(asset) && !isExcluded(asset);
  const eligibleEntries = [...selected.values()].filter(entry => isEligible(entry.asset));
  useLayoutEffect(() => {
    conditions.current = { isEligible, validateSelection };
  });
  const toggle = entry => {
    const { asset } = entry;
    const key = asset.pickerId;
    if (status.busy) return;
    if (selected.has(key)) {
      const next = new Map(selected);
      next.delete(key);
      setSelected(next);
      return;
    }
    if (!isEligible(asset)) return;
    const next = selectionMode === 'single' ? new Map() : new Map(selected);
    next.set(key, entry);
    if (validateSelection && !validateSelection([...next.values()].map(item => item.asset).filter(isEligible))) return;
    setSelected(next);
  };
  const selection = { selected, toggle, accepts, formatIssue, isPreselected, isExcluded };
  const options = certifiedTypes.length ? SOURCES : SOURCES.slice(0, 2);
  const close = () => {
    const controller = lifetime.current?.controller;
    if (!controller || controller.signal.aborted) return;
    controller.abort();
    onClose?.();
  };
  const submit = () => {
    const session = lifetime.current;
    if (!session || session.owner !== getAuthSessionGeneration()) return;
    void confirm({
      entries: eligibleEntries, signal: getAuthRequestSignal(session.controller.signal), onConfirm, onClose: close,
      isCurrent: () => !session.controller.signal.aborted && session.owner === getAuthSessionGeneration(),
      isEligible: asset => conditions.current.isEligible(asset),
      validateSelection: assets => conditions.current.validateSelection ? conditions.current.validateSelection(assets) : true,
    });
  };
  const panels = [
    ['history', HistoryPickerSource], ['library', LibraryPickerSource],
    ...(certifiedTypes.length ? [['seedance', SeedancePickerSource]] : []),
  ];

  return (
    <ConfirmDialog title="选择素材" manageFocus dialogWidth="960px"
      confirmDisabled={status.busy || !eligibleEntries.length} confirmVariant="accent"
      confirmText={status.busy ? '正在确认…' : eligibleEntries.length ? `确认选择（${eligibleEntries.length}）` : '确认选择'}
      onConfirm={submit} onCancel={close}>
      {status.busy && <span role="status" className="sr-only">正在核对所选素材</span>}
      <div className="mx-[-24px] flex min-h-[180px] h-[min(55vh,540px)] flex-col gap-[12px]" inert={status.busy}>
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-[6px] px-[24px]">
          <Tabs options={options} value={active} onChange={setActive} idPrefix={tabId} ariaLabel="素材来源" variant="underline-ghost" />
          {selected.size > 0 && <TextButton onClick={() => setSelected(new Map())}>清除选择</TextButton>}
        </div>
        {status.error && <p role="alert" className="px-[24px] text-text-danger">{status.error}</p>}
        {panels.map(([key, Panel]) => (
          <section key={key} id={`${tabId}-panel-${key}`} role="tabpanel" aria-labelledby={`${tabId}-tab-${key}`}
            className={active === key ? 'flex min-h-[0px] flex-1 flex-col gap-[8px]' : 'hidden'}>
            <Panel active={active === key} types={key === 'seedance' ? certifiedTypes : types} selection={selection} />
          </section>
        ))}
      </div>
    </ConfirmDialog>
  );
}
