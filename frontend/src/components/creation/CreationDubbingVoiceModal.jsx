/**
 * @file CreationDubbingVoiceModal.jsx
 * @structure-index
 *   列表适配 L45，入口与账号状态 L96，目录读取、轮询及清理 L155，恢复与刷新 L231。
 *   手动添加、确认、克隆、删除与收藏 L258，音色卡片 L418。
 *   2026-12-17 沿当前音色和任务合并克隆失败说明，保留恢复入口。
 *   2026-12-18 官方音色按原值筛选，展示分页进度，刷新只重读目录，确认前复核使用资格。
 */
import ListLoading from '../feedback/ListLoading';
import ConfirmDialog from '../ConfirmDialog';
import { createPortal } from "react-dom";
import { useCallback, useEffect, useRef, useState } from "react";
import { getAuthSessionGeneration } from '../../api/request';
import useAssetCursor from '../assets/useAssetCursor';
import useAssetSessionGeneration from '../assets/useAssetSessionGeneration';
import { apiSetVoiceFavorite, apiDeleteCustomVoice, apiGetAudioVoice, apiListAudioVoices, apiRefreshVoices, apiCreateCustomVoice, canUseDubbingVoice, readUsableDubbingVoice } from "../../api/voices";
import { useCustomVoiceStore } from '../../stores/customVoiceStore';
import Checkbox from '../Checkbox';
import newVoiceIcon from '../../assets/new-voice.svg';
import CreationNewVoiceModal from './CreationNewVoiceModal';
import { stopVoicePreview } from "../../utils/voicePreviewPlayer";
import { Button } from "../ui/Button";
import { Select, TextField } from "../ui";
import { getProviderModelMessage } from "../../utils/ProviderModelMessages.js";
import { CreationEmptyIconDubbing } from "./CreationEmptyState";
import DubbingVoiceCard from "./DubbingVoiceCard";
import DubbingVoiceFilters from "./DubbingVoiceFilters";
import { getLanguageFilterOptions } from "./DubbingVoiceLanguage";

const FONT = "'AlibabaPuHuiTi_2_55_Regular','Alibaba_PuHuiTi_2.0',system-ui,sans-serif";
const FONT_MEDIUM = "'AlibabaPuHuiTi_2_65_Medium','Alibaba_PuHuiTi_2.0',system-ui,sans-serif";

function ModalCloseIcon({ color = "#FFFFFF" }) {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2.667 2.667L13.333 13.333M2.667 13.333L13.333 2.667" stroke={color} strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function SearchIcon({ color = "#FFFFFF99" }) {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M7 12.667A5.667 5.667 0 1 0 7 1.333a5.667 5.667 0 0 0 0 11.334Z" stroke={color} strokeLinejoin="round" /><path d="m11.074 11.074 2.828 2.828" stroke={color} strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function FilterIcon({ color = "#FFFFFF" }) {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2 3h12L9.2 8.606V12.8L6.8 14V8.606L2 3Z" stroke={color} strokeLinejoin="round" /></svg>;
}

function normalizeOfficialVoice(voice, modelRef, providerId) {
  return {
    ...voice,
    id: voice.voiceRef,
    name: voice.name,
    mood: voice.style || (voice.source === 'system' ? '官方系统音色' : ''),
    description: voice.notes ?? (typeof voice.descriptions === 'string' ? voice.descriptions : Object.values(voice.descriptions ?? {}).filter(value => typeof value === 'string').join(' ')),
    tags: voice.tags ?? [],
    language: voice.language ?? '',
    accent: voice.accent ?? '',
    gender: voice.gender ?? '',
    ageGroup: voice.age ?? '',
    isFavorite: voice.favorite,
    unavailable: !canUseDubbingVoice(voice, modelRef, providerId),
  };
}

function canDeleteVoice(voice) {
  if (voice.providerId || voice.manual !== undefined) return voice.manual === true;
  return voice.localOnly || voice.source === 'voice_cloning' || voice.source === 'voice_generation';
}

function getUniqueValues(voices, getValue) {
  return [...new Set(voices.flatMap((voice) => {
    const value = getValue(voice);
    return Array.isArray(value) ? value : [value];
  }).filter(Boolean))].sort((first, second) => String(first).localeCompare(String(second), "zh-CN"));
}

function VoiceListEmptyState({ message }) {
  return (
    <div style={{ gridColumn: "1 / -1", alignSelf: "stretch", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "12px", minHeight: "100%" }}>
      <CreationEmptyIconDubbing />
      <span style={{ color: "#FFFFFF66", fontFamily: FONT, fontSize: "14px", lineHeight: "18px", textAlign: "center" }}>{message}</span>
    </div>
  );
}

export function DubbingVoiceFileCard({ voiceName, onRemove, onOpenModal }) {
  const [hovered, setHovered] = useState(false);

  return (
    <div style={{ position: "relative", flexShrink: 0 }} onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
      <button type="button" onClick={onOpenModal} style={{ display: "flex", alignItems: "center", height: "60px", padding: "0 16px", borderRadius: "8px", background: "#1D1E1E", border: "1px solid #FFFFFF14", cursor: "pointer", outline: "none" }}>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", minWidth: 0 }}><span style={{ overflow: "hidden", color: "#FFFFFF", fontFamily: FONT, fontSize: "14px", lineHeight: "18px", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{voiceName}</span><span style={{ marginTop: "2px", color: "#FFFFFF66", fontFamily: FONT, fontSize: "12px", lineHeight: "16px" }}>音频参考</span></div>
      </button>
      {hovered && onRemove && <button type="button" onClick={(event) => { event.stopPropagation(); onRemove(); }} aria-label="移除音频参考" style={{ position: "absolute", top: "-6px", right: "-6px", width: "18px", height: "18px", padding: 0, border: "1px solid #FFFFFF14", borderRadius: "50%", background: "#2D2D2D", color: "#FFFFFF99", cursor: "pointer" }}>×</button>}
    </div>
  );
}

export default function DubbingVoiceModal(props) {
  const generation = useAssetSessionGeneration();
  return props.open ? <AccountDubbingVoiceModal key={`${generation}:${props.modelRef ?? ''}`} {...props} /> : null;
}

function AccountDubbingVoiceModal({ onClose, onConfirm, onDeleted, showToast, currentVoice, zIndex = 110, modelRef, providerId, cloneJobs = [], onRecoverClone }) {
  const generation = getAuthSessionGeneration();
  const isCustom = modelRef?.startsWith('custom:') === true;
  const jobs = useCustomVoiceStore(state => state.jobs);
  const submitVoice = useCustomVoiceStore(state => state.submit);
  const removeJob = useCustomVoiceStore(state => state.remove);
  const [deletingId, setDeletingId] = useState('');
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleteError, setDeleteError] = useState('');
  const [reload, setReload] = useState(0);
  const [remoteError, setRemoteError] = useState('');
  const [overrides, setOverrides] = useState({});
  const [favoriteUpdates, setFavoriteUpdates] = useState({});
  const [addedVoiceRef, setAddedVoiceRef] = useState('');
  const [activeTab, setActiveTab] = useState('official');
  const [customSource, setCustomSource] = useState('voice_cloning');
  const [hoveredTab, setHoveredTab] = useState('');
  const [searchValue, setSearchValue] = useState('');
  const [onlyStarred, setOnlyStarred] = useState(false);
  const [newVoiceOpen, setNewVoiceOpen] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualId, setManualId] = useState('');
  const [manualName, setManualName] = useState('');
  const [manualError, setManualError] = useState('');
  const [manualSaving, setManualSaving] = useState(false);
  const manualLock = useRef(false);
  const cloningOpen = !isCustom && newVoiceOpen;
  const [selectedVoiceId, setSelectedVoiceId] = useState(currentVoice ?? '');
  const [favoriteUpdatingId, setFavoriteUpdatingId] = useState('');
  const [recoveringId, setRecoveringId] = useState('');
  const [searchHovered, setSearchHovered] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  const [filtersVisible, setFiltersVisible] = useState(true);
  const [voiceFilters, setVoiceFilters] = useState({ language: '不限', accent: '不限', gender: '不限', ageGroup: '不限' });
  const [filterOptions, setFilterOptions] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const confirmation = useRef(null);
  const [closeHovered, setCloseHovered] = useState(false);
  const [closePressed, setClosePressed] = useState(false);
  const [search, setSearch] = useState('');
  const recoveryLock = useRef(false);
  const activeRef = useRef(true);
  const current = () => activeRef.current && generation === getAuthSessionGeneration();

  useEffect(() => {
    activeRef.current = true;
    return () => { activeRef.current = false; confirmation.current?.abort(); stopVoicePreview(); };
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setSearch([...searchValue.trim()].slice(0, 100).join('')), 200);
    return () => clearTimeout(timer);
  }, [searchValue]);

  const queryKey = JSON.stringify([modelRef, activeTab, customSource, search, onlyStarred, voiceFilters]);
  const read = useCallback(async ({ cursor, signal }) => {
    const filters = {};
    if (activeTab === 'official') {
      for (const [key, value] of Object.entries(voiceFilters)) {
        if (value !== '不限') filters[key === 'ageGroup' ? 'age' : key] = value;
      }
    }
    const result = await apiListAudioVoices({
      source: activeTab === 'official' ? 'system' : customSource, ...filters,
      search: search || undefined, favorite: onlyStarred ? true : undefined,
      limit: activeTab === 'official' && !isCustom ? 100 : 30, cursor, modelRef, signal,
    });
    if (!cursor && !signal?.aborted && activeTab === 'official') setFilterOptions(result.filterOptions ?? null);
    return { ...result, context: result.total };
  }, [modelRef, activeTab, isCustom, customSource, onlyStarred, search, voiceFilters]);
  const revision = !isCustom && activeTab === 'custom' && customSource === 'voice_cloning'
    ? JSON.stringify([reload, jobs.map(job => job.voiceRef), cloneJobs.filter(job => !job.active).map(job => [job.id, job.status])])
    : reload;
  const page = useAssetCursor(read, { queryKey, revision });
  const officialLoading = page.loading;
  const officialError = page.error ? getProviderModelMessage(page.error.code, page.error.message) : remoteError;
  const addedVoice = isCustom && activeTab === 'official' && !search && !onlyStarred && Object.values(voiceFilters).every(value => value === '不限')
    ? overrides[addedVoiceRef] : null;
  const voiceItems = addedVoice && !page.items.some(item => item.voiceRef === addedVoiceRef)
    ? [addedVoice, ...page.items] : page.items;
  const officialVoices = voiceItems.flatMap(item => {
    const favorite = favoriteUpdates[item.voiceRef];
    // 只覆盖原页中的这一条。更改筛选条件后返回的新记录必须重新判断资格。
    const voice = overrides[item.voiceRef] !== undefined ? overrides[item.voiceRef] : favorite?.row === item ? favorite.updated : item;
    return voice ? [normalizeOfficialVoice(voice, modelRef, providerId)] : [];
  });
  const visibleJobs = !isCustom && activeTab === 'custom' && customSource === 'voice_cloning' && !onlyStarred ? jobs.filter(job =>
    !job.voiceRef && (!search || job.name.toLocaleLowerCase('zh-CN').includes(search.toLocaleLowerCase('zh-CN')))
  ) : [];
  const tabVoices = [...visibleJobs.map(job => ({
    ...job, tags: job.tags ?? [], description: job.notes, unavailable: true,
    generationError: job.error, localOnly: true,
  })), ...officialVoices];
  const visibleVoices = tabVoices.filter(voice => !onlyStarred || voice.isFavorite);
  const officialFilterOptions = {
    languages: getLanguageFilterOptions(filterOptions?.languages ?? getUniqueValues(officialVoices, voice => voice.language)),
    accents: filterOptions?.accents ?? getUniqueValues(officialVoices, voice => voice.accent),
    genders: filterOptions?.genders ?? getUniqueValues(officialVoices, voice => voice.gender),
    ageGroups: filterOptions?.ages ?? getUniqueValues(officialVoices, voice => voice.ageGroup),
  };
  const pendingIds = JSON.stringify(officialVoices.filter(voice => voice.cloneStatus === 'pending').map(voice => voice.id));
  useEffect(() => {
    if (isCustom || activeTab !== 'custom') return;
    const ids = JSON.parse(pendingIds);
    if (!ids.length) return;
    const controller = new AbortController();
    let fetching = false;
    const tick = async () => {
      if (fetching) return;
      fetching = true;
      try {
        const updates = await Promise.all(ids.map(async id => {
          try { return [id, await apiGetAudioVoice(id, { signal: controller.signal })]; }
          catch (error) { if (error.status === 404) return [id, null]; throw error; }
        }));
        if (!controller.signal.aborted) {
          setRemoteError('');
          setOverrides(previous => {
            const next = { ...previous };
            for (const [id, value] of updates) if (previous[id] !== null) next[id] = value;
            return next;
          });
        }
      } catch (error) { if (!controller.signal.aborted && error.name !== 'AbortError') setRemoteError(getProviderModelMessage(error.code, error.message)); }
      finally { fetching = false; }
    };
    const timer = setInterval(tick, 4000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [isCustom, activeTab, pendingIds]);

  const recoverVoice = async (job, voice) => {
    if (recoveryLock.current) return;
    recoveryLock.current = true;
    setRecoveringId(job.id);
    try {
      const recovered = await onRecoverClone?.(job);
      if (!current() || !recovered) return;
      const item = await apiGetAudioVoice(voice.id);
      if (current()) setOverrides(previous => previous[voice.id] === null ? previous : { ...previous, [voice.id]: item });
    } catch (error) { if (current()) showToast?.('error', getProviderModelMessage(error.code, error.message)); }
    finally {
      recoveryLock.current = false;
      if (current()) setRecoveringId('');
    }
  };

  const refresh = async () => {
    try {
      if (isCustom || activeTab === 'custom') await apiRefreshVoices({ modelRef });
      if (!current()) return;
      setRemoteError('');
      // 分页重读期间及失败时仍展示旧列表，保留已确认删除的行标记。
      setOverrides(previous => Object.fromEntries(Object.entries(previous).filter(([, item]) => item === null)));
      setReload(value => value + 1);
    } catch (error) { if (current()) setRemoteError(getProviderModelMessage(error.code, error.message)); }
  };

  const addManualVoice = async () => {
    if (!isCustom || manualLock.current || !manualId.trim() || !manualName.trim()) return;
    manualLock.current = true;
    setManualSaving(true);
    setManualError('');
    try {
      const item = await apiCreateCustomVoice({ modelRef, upstreamId: manualId.trim(), name: manualName.trim() });
      if (!current()) return;
      setSelectedVoiceId(item.voiceRef);
      setAddedVoiceRef(item.voiceRef);
      setSearchValue('');
      setSearch('');
      setOnlyStarred(false);
      setVoiceFilters({ language: '不限', accent: '不限', gender: '不限', ageGroup: '不限' });
      setManualOpen(false);
      setManualId('');
      setManualName('');
      setOverrides(previous => ({ ...previous, [item.voiceRef]: item }));
      setReload(value => value + 1);
    } catch (error) {
      if (current()) setManualError(getProviderModelMessage(error.code, '添加音色失败，请检查 ID 和名称后重试'));
    } finally {
      manualLock.current = false;
      if (current()) setManualSaving(false);
    }
  };

  const handleConfirm = async () => {
    let voice = visibleVoices.find(item => item.id === selectedVoiceId);
    if (!voice || voice.unavailable || confirmation.current) return;
    const controller = new AbortController();
    confirmation.current = controller;
    setConfirming(true);
    try {
      if (voice.modelRefs !== undefined) {
        const detail = await readUsableDubbingVoice(voice.id, modelRef, providerId, controller.signal);
        if (!current() || controller.signal.aborted) return;
        voice = normalizeOfficialVoice(detail, modelRef, providerId);
      }
      const result = await onConfirm?.(voice.id, voice.name, activeTab, voice.source, voice);
      if (result !== false && current()) onClose?.();
    } catch (error) {
      if (!current() || controller.signal.aborted) return;
      setRemoteError(getProviderModelMessage(error.code, error.message));
      setReload(value => value + 1);
    } finally {
      confirmation.current = null;
      if (current()) setConfirming(false);
    }
  };

  const handleGenerate = input => {
    submitVoice(input);
    setNewVoiceOpen(false);
    setActiveTab('custom');
    setCustomSource('voice_cloning');
    setSearchValue('');
    setOnlyStarred(false);
    setSelectedVoiceId('');
  };
  const handleDelete = async voice => {
    if (deletingId || voice.submitting || !canDeleteVoice(voice)) return;
    setDeletingId(voice.id);
    setDeleteError('');
    try {
      if (!voice.localOnly) await apiDeleteCustomVoice(voice.id);
      if (!current()) return;
      removeJob(voice.id);
      setOverrides(previous => ({ ...previous, [voice.id]: null }));
      setSelectedVoiceId(id => id === voice.id ? '' : id);
      onDeleted?.(voice.id);
      stopVoicePreview();
      setDeleteTarget(null);
      showToast?.('success', '已删除音色');
    } catch (error) { if (current()) setDeleteError(getProviderModelMessage(error.code, error.message)); }
    finally { if (current()) setDeletingId(''); }
  };
  const handleTabChange = tabId => {
    setActiveTab(tabId);
    setSearchValue('');
    setSearch('');
    setVoiceFilters({ language: '不限', accent: '不限', gender: '不限', ageGroup: '不限' });
  };
  const handleVoiceSelect = voice => {
    if (!confirming && !voice.unavailable) setSelectedVoiceId(id => id === voice.id ? '' : voice.id);
  };
  const handleFilterChange = (key, value) => setVoiceFilters(previous => ({ ...previous, [key]: value }));
  const handleFavoriteToggle = async voice => {
    if (favoriteUpdatingId || voice.localOnly) return;
    setFavoriteUpdatingId(voice.id);
    try {
      const item = await apiSetVoiceFavorite(voice.id, !voice.isFavorite);
      if (!current()) return;
      if (item.modelRefs === undefined) {
        setOverrides(previous => previous[voice.id] === null ? previous : { ...previous, [voice.id]: item });
      } else if (!onlyStarred) {
        const row = page.items.find(entry => entry.voiceRef === voice.id);
        setFavoriteUpdates(previous => ({ ...previous, [voice.id]: { row, updated: item } }));
      }
      if (onlyStarred || (item.modelRefs === undefined && item.favorite)) setReload(value => value + 1);
      showToast?.('success', item.favorite ? '已添加星标' : '已取消星标');
    } catch (error) { if (current()) showToast?.('error', getProviderModelMessage(error.code, error.message)); }
    finally { if (current()) setFavoriteUpdatingId(''); }
  };
  const tabs = [{ id: 'official', label: '官方音色库' }, { id: 'custom', label: '我的音色' }];
  const isSearchActive = searchHovered || searchFocused;

  return createPortal(
    <div onClick={(event) => event.stopPropagation()} style={{ position: "fixed", inset: 0, zIndex, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,0.5)", backdropFilter: "blur(12px)", WebkitBackdropFilter: "blur(12px)" }}>
<div inert={cloningOpen} aria-hidden={cloningOpen || undefined} role="dialog" aria-modal={!cloningOpen} aria-labelledby="dubbing-voice-modal-title" style={{ width: "min(800px, calc(100vw - 48px))", height: "min(600px, calc(100vh - 48px))", display: cloningOpen ? "none" : "flex", flexDirection: "column", overflow: "hidden", border: "1px solid #FFFFFF14", borderRadius: "20px", background: "#161616", boxSizing: "border-box" }}>
        <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "16px", padding: "16px 24px", flexShrink: 0, background: "#161616" }}>
          <h2 id="dubbing-voice-modal-title" style={{ flex: 1, margin: 0, color: "#FFFFFF", fontFamily: FONT_MEDIUM, fontSize: "16px", fontWeight: 500, lineHeight: "20px" }}>选择音色</h2>
          <button type="button" onClick={onClose} onMouseEnter={() => setCloseHovered(true)} onMouseLeave={() => { setCloseHovered(false); setClosePressed(false); }} onMouseDown={() => setClosePressed(true)} onMouseUp={() => setClosePressed(false)} aria-label="关闭选择音色弹窗" style={{ width: "16px", height: "16px", display: "flex", alignItems: "center", justifyContent: "center", padding: 0, border: 0, background: "transparent", cursor: "pointer", opacity: closePressed ? 0.6 : 1, transition: "opacity 120ms" }}><ModalCloseIcon color={closeHovered ? "#FFFFFF" : "#FFFFFF99"} /></button>
        </header>
        <main style={{ display: "flex", flexDirection: "column", gap: "16px", minHeight: 0, padding: "8px 24px", flex: 1, background: "#161616", overflow: "hidden" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "16px", flexShrink: 0 }}>
            <div role="tablist" aria-label="音色来源" style={{ display: "flex", alignItems: "center", gap: "24px", height: "36px", flex: 1, minWidth: 0 }}>
              {tabs.map((tab) => {
                const isActive = activeTab === tab.id;
                const isHovered = hoveredTab === tab.id;

                return <button key={tab.id} type="button" role="tab" aria-selected={isActive} onClick={() => handleTabChange(tab.id)} onMouseEnter={() => setHoveredTab(tab.id)} onMouseLeave={() => setHoveredTab("")} style={{ height: "36px", padding: 0, border: 0, background: "transparent", color: isActive ? "#FFFFFF" : isHovered ? "#FFFFFFCC" : "#FFFFFF99", cursor: "pointer", fontFamily: isActive ? FONT_MEDIUM : FONT, fontSize: "16px", fontWeight: isActive ? 500 : 400, lineHeight: isActive ? "20px" : "18px", transition: "color 120ms" }}>{tab.label}</button>;
              })}
            </div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: "16px", flex: 1, minWidth: 0 }}>
              <div onMouseEnter={() => setSearchHovered(true)} onMouseLeave={() => setSearchHovered(false)} style={{ flex: 1, minWidth: 0, height: "36px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", padding: "0 12px", border: `1px solid ${searchFocused ? "rgba(45,195,225,0.6)" : isSearchActive ? "#FFFFFF33" : "#FFFFFF14"}`, outline: searchFocused ? "3px solid rgba(45,195,225,0.08)" : "1px solid #00000080", borderRadius: "8px", background: searchFocused ? "rgba(45,195,225,0.04)" : isSearchActive ? "#222222" : "#1D1E1E", boxSizing: "border-box", transition: "background 120ms, border-color 120ms, outline 120ms" }}>
                <input value={searchValue} onChange={(event) => setSearchValue(event.target.value)} onFocus={() => setSearchFocused(true)} onBlur={() => setSearchFocused(false)} placeholder={activeTab === 'custom' ? '输入音色名称，搜索我的音色' : '输入关键词，搜索音色库'} aria-label={activeTab === 'custom' ? '搜索我的音色名称' : '搜索音色库'} style={{ flex: 1, minWidth: 0, padding: 0, border: 0, outline: "none", background: "transparent", color: "#FFFFFF", caretColor: "#2DC3E1", fontFamily: FONT, fontSize: "14px", lineHeight: "18px" }} className="placeholder:text-[#FFFFFF66]" />
                <span style={{ display: "flex", flexShrink: 0 }}><SearchIcon color={searchFocused ? "#FFFFFF" : isSearchActive ? "#FFFFFFCC" : "#FFFFFF99"} /></span>
              </div>
              {activeTab === 'official' && <Button variant="primary" icon={<span style={{ display: "flex", width: "16px", height: "16px", flexShrink: 0 }}><FilterIcon color={filtersVisible ? "#2DC3E1" : "#FFFFFF"} /></span>} iconOnly aria-label={filtersVisible ? "收起音色筛选" : "展开音色筛选"} aria-pressed={filtersVisible} onClick={() => setFiltersVisible((current) => !current)} style={{ width: "36px", height: "36px" }} />}
            </div>
          </div>
          {isCustom && activeTab === 'official' && (manualOpen ? <>
            <div className="flex items-center gap-[8px]">
              <TextField aria-label="音色 ID" placeholder="音色 ID" value={manualId} disabled={manualSaving}
                wrapperClassName="min-w-0 flex-1" onChange={event => setManualId(event.target.value)} />
              <TextField aria-label="名称" placeholder="名称" value={manualName} disabled={manualSaving}
                wrapperClassName="min-w-0 flex-1" onChange={event => setManualName(event.target.value)} />
              <Button variant="primary" disabled={manualSaving || !manualId.trim() || !manualName.trim()} onClick={addManualVoice}>添加</Button>
              <Button variant="secondary" disabled={manualSaving} onClick={() => { setManualOpen(false); setManualError(''); }}>取消</Button>
            </div>
            {manualError && <p role="alert" className="m-0 text-text-danger text-font-size-12">{manualError}</p>}
          </> : <div><Button variant="link" onClick={() => setManualOpen(true)}>＋ 手动添加音色</Button></div>)}
          {activeTab === 'custom' && <Select width="auto" menuAriaLabel="我的音色来源" value={customSource}
            options={[{ value: 'voice_cloning', label: '录音克隆' }, { value: 'voice_generation', label: '生成音色' }]}
            onChange={source => { setCustomSource(source); setSelectedVoiceId(''); }} />}
          {activeTab === 'official' && filtersVisible && <DubbingVoiceFilters filters={voiceFilters} options={officialFilterOptions} onChange={handleFilterChange} />}
          {officialError && <div role="alert" style={{ display: 'flex', alignItems: 'center', gap: '12px', fontSize: '12px', color: 'var(--color-text-secondary)' }}><span>{officialError}</span><Button variant="link" onClick={page.error ? page.retry : refresh}>重新查询</Button></div>}
          <div style={{ minHeight: 0, flex: 1 }}>
            {officialLoading && visibleVoices.length === 0 && <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100%" }}><ListLoading /></div>}
            {!officialLoading && officialError && visibleVoices.length === 0 && <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100%" }}><span style={{ color: "#FFFFFF66", fontFamily: FONT, fontSize: "14px", lineHeight: "18px", textAlign: "center" }}>{officialError}</span></div>}
            {!officialLoading && !officialError && visibleVoices.length === 0 && <div style={{ display: "flex", flexDirection: 'column', gap: '24px', alignItems: "center", justifyContent: "center", height: "100%" }}>
              {!isCustom && activeTab === 'custom' && customSource === 'voice_cloning' && !searchValue.trim() && tabVoices.length === 0 ? <>
                <img src={newVoiceIcon} alt="" width={32} height={32} />
                <Button variant="primary" onClick={() => setNewVoiceOpen(true)}>＋ 新建音色</Button>
              </> : <VoiceListEmptyState message={searchValue.trim() ? "没有匹配的音色" : onlyStarred ? "暂无星标音色" : "暂无音色"} />}
            </div>}
            {(visibleVoices.length > 0 || page.nextCursor) && <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", alignContent: "start", gap: "12px", minHeight: 0, height: "100%", overflowY: "auto", overflowX: "hidden", paddingRight: "4px" }}>{visibleVoices.map(voice => {
              const job = isCustom ? undefined : cloneJobs.find(item => item.voiceRef === voice.id
                && (item.recoverable || (item.status === 'failed' && voice.cloneStatus === 'failed')));
              return <DubbingVoiceCard key={voice.id} voice={job ? {
                ...voice, errorCode: job.errorCode ?? voice.errorCode, errorMessage: job.errorMessage ?? voice.errorMessage,
              } : voice}
                selected={selectedVoiceId === voice.id} favorited={voice.isFavorite}
                favoriteLoading={favoriteUpdatingId === voice.id} onSelect={handleVoiceSelect} onFavoriteToggle={handleFavoriteToggle}
                onDelete={canDeleteVoice(voice) ? setDeleteTarget : undefined} deleting={deletingId === voice.id}
                onRecover={job?.recoverable && onRecoverClone ? () => recoverVoice(job, voice) : undefined} recovering={job && recoveringId === job.id} />;
            })}{page.nextCursor && <Button variant="link" disabled={officialLoading} onClick={page.loadMore}>加载更多</Button>}</div>}
          </div>
        </main>
        <footer style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: "16px", padding: "10px 24px 16px", flexShrink: 0, background: "#161616" }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginRight: 'auto', color: 'var(--color-text-secondary)', fontSize: '14px', fontFamily: FONT }}>
            <Checkbox checked={onlyStarred} onChange={() => setOnlyStarred((value) => !value)} aria-label="仅显示星标" />
            <span onClick={() => setOnlyStarred((value) => !value)} style={{ cursor: 'pointer' }}>仅显示星标</span>
            {!isCustom && activeTab === 'official' && Number.isInteger(page.context) && (
              <span className="text-font-size-12 text-text-secondary">{`已加载 ${visibleVoices.length} / ${page.context}`}</span>
            )}
          </div>
          {!isCustom && activeTab === 'custom' && <Button variant="primary" onClick={() => setNewVoiceOpen(true)}>＋ 创建音色</Button>}
          <Button variant="link" onClick={refresh}>刷新音色</Button><Button variant="secondary" onClick={onClose}>取消</Button><Button variant="primary" disabled={confirming || !visibleVoices.some(voice => voice.id === selectedVoiceId && !voice.unavailable)} onClick={handleConfirm}>确认</Button>
        </footer>
      </div>
      {cloningOpen && <CreationNewVoiceModal onClose={() => setNewVoiceOpen(false)} onNext={handleGenerate} />}
      {deleteTarget && <ConfirmDialog
        title="删除音色"
        confirmText="删除"
        cancelText="取消"
        busy={Boolean(deletingId)}
        manageFocus
        zIndex={zIndex + 10}
        onConfirm={() => handleDelete(deleteTarget)}
        onCancel={() => { setDeleteTarget(null); setDeleteError(''); }}
      >
        <p className="m-0">确定删除音色“{deleteTarget.name}”吗？删除后无法恢复。</p>
        {deleteError && <p role="alert" className="m-0 text-text-danger">{deleteError}</p>}
      </ConfirmDialog>}
    </div>,
    document.body,
  );
}
