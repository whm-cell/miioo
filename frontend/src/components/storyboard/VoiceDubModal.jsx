/**
 * @file VoiceDubModal.jsx
 * @structure-index
 *   2026-10-26  试听完整状态、旋转等待及刷新；恢复仅重载，保留主动播放。
 *
 * 台词分配弹窗：编辑配音角色、全局默认音色和台词内容。
 * 语速、音量已从台词分配数据模型中移除；音色选择复用创作域二级弹窗。
 * 更新记录：2026-09-04 移除语速/音量和旧保存按钮，新增选择/重选音色及确定/取消流程；
 *               未选择角色时提示先选角色并打开角色菜单，避免空角色触发全局音色保存异常；
 *               重选按钮改用 secondary 变体，移除 primary 双层内层结构，还原设计稿尺寸；
 *               选择音色输入框补齐悬停态，并支持通过耳机图标试听当前音色；
 *               拆分耳机图标和音色名称的悬停状态，保证两者各自可触发高亮且耳机可点击试听。
 * 2026-12-18 HeadsetIcon L31，VoiceField L35 读取当前资格，L76 点击试听，VoiceDubModal L155 分开编辑单句和默认音色。
 */
import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, RefreshCw } from 'lucide-react';
import { createPortal } from 'react-dom';
import { DubbingVoiceModal } from '../creation';
import { showGlobalToast } from '../../stores/toastStore';
import { Button } from '../ui/Button';
import { Select } from '../ui';
import TextField from '../ui/TextField';
import { apiGetAudioVoice, apiResolveVoicePreview, canUseDubbingVoice } from '../../api/voices';
import { getAuthSessionGeneration } from '../../api/request';
import { getVoicePreviewState, subscribeVoicePreviewState, toggleVoicePreview, stopVoicePreview } from '../../utils/voicePreviewPlayer';
import { PlayingWaveIcon } from '../subject/SubjectVoiceSelectModal';

const FONT = "'AlibabaPuHuiTi_2_55_Regular','Alibaba PuHuiTi 2.0',system-ui,sans-serif";
const FONT_MEDIUM = "'AlibabaPuHuiTi_2_65_Medium','Alibaba PuHuiTi 2.0',system-ui,sans-serif";

function HeadsetIcon({ color = 'var(--color-white-100)' }) {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.333 12V8C3.333 5.423 5.423 3.333 8 3.333C10.577 3.333 12.667 5.423 12.667 8V12M3.333 8.667H2C1.632 8.667 1.333 8.965 1.333 9.333V12C1.333 12.368 1.632 12.667 2 12.667H3.333V8.667ZM12.667 8.667H14C14.368 8.667 14.667 8.965 14.667 9.333V12C14.667 12.368 14.368 12.667 14 12.667H12.667V8.667Z" stroke={color} strokeLinecap="round" strokeLinejoin="round" /><path d="M5.333 10.667H6.667L7.333 8.667L8.667 12.667L9.333 10.667H10.667" stroke={color} strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function VoiceField({ voiceRef, onClick }) {
  const session = getAuthSessionGeneration();
  const [voice, setVoice] = useState(null);
  const [loading, setLoading] = useState(false);
  const request = useRef(null);
  const selected = Boolean(voiceRef);
  const canPlay = Boolean(voice?.previewUrl || voice?.previewAssetId);
  const [hovered, setHovered] = useState(false);
  const [headsetHovered, setHeadsetHovered] = useState(false);
  const [nameHovered, setNameHovered] = useState(false);
  const [playback, setPlayback] = useState(getVoicePreviewState);
  const previewKey = `storyboard-voice-field:${session}:${voiceRef}`;
  const status = loading ? 'loading' : playback.key === previewKey ? playback.status : 'idle';
  const playing = status === 'playing';
  const buttonClassName = selected
    ? '!box-border !h-[24px] !min-h-[24px] !px-[8px] !rounded-[6px] !gap-[4px]'
    : '!box-border !h-[24px] !min-h-[24px] !px-[0px] !rounded-[6px]';
  const buttonContentClassName = selected ? '!text-[12px] !leading-[16px]' : '!h-[22px] !min-h-[22px] !px-[7px] !rounded-[5px] !text-[12px] !leading-[16px]';

  useEffect(() => subscribeVoicePreviewState(setPlayback), []);

  useEffect(() => {
    if (!voiceRef) return;
    const controller = new AbortController();
    const { signal } = controller;
    apiGetAudioVoice(voiceRef, { signal }).then(detail => {
      if (!signal.aborted && session === getAuthSessionGeneration()) {
        setVoice(canUseDubbingVoice(detail) ? detail : { name: '音色不可用，请重选' });
      }
    }).catch(error => {
      if (signal.aborted || session !== getAuthSessionGeneration()) return;
      setVoice({ name: '音色不可用，请重选' });
      if (error.status !== 404) showGlobalToast(error.message || '音色读取失败，请重试', 'error');
    });
    return () => {
      controller.abort();
      request.current?.abort();
      stopVoicePreview(previewKey);
    };
  }, [voiceRef, previewKey, session]);

  const handlePreviewClick = async (event) => {
    event.stopPropagation();
    const current = getVoicePreviewState();
    if (request.current || (current.key === previewKey && current.status === 'loading')) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const refresh = current.key === previewKey && current.status === 'error';
    try {
      let url = voice.previewUrl || voice.playbackUrl;
      if (!voice.previewUrl && (!url || refresh)) {
        setLoading(true);
        url = await apiResolveVoicePreview(voice.previewAssetId, { signal });
        if (signal.aborted || session !== getAuthSessionGeneration()) return;
        setVoice({ ...voice, playbackUrl: url });
      }
      await toggleVoicePreview({ key: previewKey, url, preloadOnly: refresh });
    } catch (error) {
      if (!signal.aborted && error.name !== 'AbortError') showGlobalToast(error.message || '音色试听失败', 'error');
    } finally {
      if (!signal.aborted) {
        request.current = null;
        setLoading(false);
      }
    }
  };

  const inputBackground = hovered ? '#222222' : '#1D1E1E';
  const inputBorder = hovered ? '#FFFFFF33' : '#FFFFFF14';
  const voiceHighlighted = headsetHovered || nameHovered || playing;
  const voiceColor = voiceHighlighted ? '#2DC3E1' : 'var(--color-text-primary)';

  return <div className="flex flex-col gap-[8px] self-stretch" style={{ fontFamily: FONT }}>
    <span className="text-[13px] leading-[18px] text-[#FFFFFF99]">选择音色</span>
    <div
      className="flex h-[36px] shrink-0 items-center justify-between gap-[8px] rounded-medium border border-solid pl-[12px] pr-[6px] [outline:1px_solid_#00000080]"
      style={{ backgroundColor: inputBackground, borderColor: inputBorder, transition: 'background-color 120ms, border-color 120ms' }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <div className="flex min-w-0 flex-1 items-center gap-[4px]">
        {selected && (
          <button
            type="button"
            aria-label={status === 'loading' ? '试听加载中' : status === 'error' ? '重新加载试听' : playing ? '暂停音色试听' : '播放音色试听'}
            aria-disabled={status === 'loading'} aria-busy={status === 'loading'}
            title={!canPlay ? '暂无试听音频' : undefined}
            disabled={!canPlay}
            onClick={handlePreviewClick}
            onMouseEnter={() => setHeadsetHovered(true)}
            onMouseLeave={() => setHeadsetHovered(false)}
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: '16px', height: '16px', padding: 0, flexShrink: 0, border: 0, background: 'transparent', cursor: canPlay ? 'pointer' : 'default' }}
          >
            {status === 'loading' ? <LoaderCircle size={16} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : status === 'error' ? <RefreshCw size={16} aria-hidden="true" /> : playing ? <PlayingWaveIcon color="#2DC3E1" size={16} /> : <HeadsetIcon color={voiceColor} />}
          </button>
        )}
        <span
          className={`min-w-0 truncate text-[14px] leading-[18px] ${selected ? '[color:var(--color-text-primary)]' : 'text-[#FFFFFF66]'}`}
          style={selected ? { flex: '0 1 auto', maxWidth: '100%', color: voiceColor, transition: 'color 120ms' } : { flex: 1 }}
          title={voice?.name}
          onMouseEnter={() => selected && setNameHovered(true)}
          onMouseLeave={() => selected && setNameHovered(false)}
        >
          {selected ? voice?.name || '正在读取音色…' : '请选择音色'}
        </span>
      </div>
      <Button
        variant={selected ? 'secondary' : 'accent'}
        size="small"
        className={buttonClassName}
        contentClassName={buttonContentClassName}
        onClick={onClick}
      >
        {selected ? '重选' : '选择'}
      </Button>
    </div>
  </div>;
}

function VoiceDubModal({ onClose, chars, initialData = {}, globalVoices, onVoiceChange, onConfirm }) {
  const [speaker, setSpeaker] = useState({ role: initialData.role ?? '', subjectId: initialData.subject_id ?? initialData.subjectId });
  const { role, subjectId } = speaker;
  const [voiceRef, setVoiceRef] = useState(initialData.voiceRef ?? initialData.voice_id ?? null);
  const [lines, setLines] = useState(initialData.lines ?? '');
  const [roleOpen, setRoleOpen] = useState(false);
  const [voiceModalOpen, setVoiceModalOpen] = useState(false);
  const matches = role === '旁白' ? [] : chars.filter(item => subjectId ? item.id === subjectId : item.name === role);
  const selectedCharacter = matches.length === 1 ? matches[0] : null;
  const selectedRoleId = role === '旁白' ? '旁白' : selectedCharacter?.id;
  const currentVoiceId = voiceRef ?? globalVoices.get(selectedRoleId);
  const handleVoiceFieldClick = () => {
    if (!role.trim()) {
      showGlobalToast('请先选择配音角色', 'warning');
      setRoleOpen(true);
      return;
    }
    setVoiceModalOpen(true);
  };

  const roleOptions = [
    { value: '旁白', label: '旁白' },
    ...chars.map((character) => ({ value: character.id, label: character.name })),
  ];

  function handleRoleChange(nextId) {
    if (nextId !== (role === '旁白' ? '旁白' : subjectId)) {
      const option = roleOptions.find(item => item.value === nextId);
      setSpeaker({ role: option.label, subjectId: nextId === '旁白' ? null : nextId });
      setVoiceRef(null);
    }
    setRoleOpen(false);
  }

  const [savingDefault, setSavingDefault] = useState(false);
  const handleVoiceConfirm = (voiceId) => {
    if (!role.trim()) {
      showGlobalToast('请先选择配音角色', 'warning');
      return false;
    }
    setVoiceRef(voiceId);
    setVoiceModalOpen(false);
    return true;
  };
  const changeDefault = async (id) => {
    if (!selectedRoleId || savingDefault) return;
    setSavingDefault(true);
    try {
      await onVoiceChange(role, id, selectedCharacter);
    } finally { setSavingDefault(false); }
  };
  const handleConfirm = async () => {
    // 姓名匹配只用于默认音色展示。未换人时保留原句中的说话人姓名和角色 ID。
    const result = await onConfirm({ role, subjectId, voiceRef, lines });
    if (result !== false) onClose?.();
  };

  return createPortal(
    <div style={{ position: 'fixed', inset: 0, zIndex: 1200, display: 'flex', alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(12px)', WebkitBackdropFilter: 'blur(12px)' }} onClick={onClose}>
      <div style={{ width: '400px', borderRadius: '16px', overflow: 'visible', display: 'flex', flexDirection: 'column', background: '#161616', border: '1px solid rgba(255,255,255,0.08)' }} onClick={(event) => event.stopPropagation()}>
        <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 24px', borderTopLeftRadius: '16px', borderTopRightRadius: '16px', background: '#161616', flexShrink: 0 }}>
          <h2 style={{ margin: 0, fontFamily: FONT_MEDIUM, fontWeight: 500, fontSize: '16px', lineHeight: '20px', color: '#FFFFFF' }}>台词分配</h2>
          <button type="button" aria-label="关闭台词分配弹窗" onClick={onClose} style={{ background: 'transparent', border: 'none', cursor: 'pointer', padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', width: '28px', height: '28px', borderRadius: '6px', color: '#FFFFFF66' }}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M12 4L4 12M4 4l8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
          </button>
        </header>
        <main style={{ display: 'flex', flexDirection: 'column', gap: '16px', padding: '8px 24px', background: '#161616' }}>
          <Select
            label="配音角色"
            value={role === '旁白' ? '旁白' : subjectId ?? ''}
            displayValue={role || '请选择角色'}
            displayTextStyle={{ color: role ? 'rgba(255,255,255,0.80)' : 'rgba(255,255,255,0.25)' }}
            options={roleOptions}
            width="100%"
            menuMaxHeight="300px"
            open={roleOpen}
            onOpenChange={setRoleOpen}
            onChange={handleRoleChange}
          />
          <VoiceField key={getAuthSessionGeneration() + ':' + currentVoiceId} voiceRef={currentVoiceId} onClick={handleVoiceFieldClick} />
          {currentVoiceId && <div className="flex gap-[8px]">
            {voiceRef && <Button variant="secondary" size="small" onClick={() => setVoiceRef(null)}>使用默认音色</Button>}
            {selectedRoleId && <Button variant="secondary" size="small" disabled={savingDefault}
              onClick={() => changeDefault(voiceRef || null)}>{voiceRef ? '设为默认音色' : '清除默认音色'}</Button>}
          </div>}
          <TextField label="台词" value={lines} multiline height="100px" placeholder="输入台词内容…" onChange={(event) => setLines(event.target.value)} />
        </main>
        <footer style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '12px', padding: '16px 24px', borderBottomLeftRadius: '16px', borderBottomRightRadius: '16px', background: '#161616' }}>
          <Button variant="secondary" onClick={onClose}>取消</Button>
          <Button variant="primary" onClick={handleConfirm}>确定</Button>
        </footer>
      </div>
      <DubbingVoiceModal open={voiceModalOpen} currentVoice={currentVoiceId} zIndex={1300} onClose={() => setVoiceModalOpen(false)} onConfirm={handleVoiceConfirm}
        showToast={(type, message) => showGlobalToast(message, type)} />
    </div>,
    document.body,
  );
}

export default VoiceDubModal;
