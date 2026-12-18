/**
 * @file NarrationCol.jsx
 * @structure-index
 * 2026-12-18 编辑旧句保留原有说话人和角色引用，显示名称不作为新增绑定依据。
 * 分镜旁白列的编辑状态和展示组合；镜头数据通过显式 props 写回页面。
 * 2026-12-04 从当前镜头读取逐句音色、语速及配音。
 * 2026-12-12 NarrationCol L42 按本镜记录已删音色，提交整组台词时移除匹配引用。
 */

import { useState } from 'react';
import { AddSlotBtn } from './NarrationAtoms';
import NarrationAddButton from './NarrationAddButton';
import { NarrationItem } from './NarrationItems';
import VoiceDubModal from './VoiceDubModal';
import { TextButton } from '../ui';

const FONT = "'AlibabaPuHuiTi_2_55_Regular','Alibaba_PuHuiTi_2.0',system-ui,sans-serif";

function normalizeVoice(voice) {
  if (!voice) return null;
  const voiceId = voice.voice_id || voice.voiceId || voice.id;
  if (!voiceId) return null;
  return {
    voice_id: voiceId,
    voice_name: voice.voice_name || voice.voiceName || voice.name || voiceId,
    voice_preview_url: voice.voice_preview_url || voice.voicePreviewUrl || voice.preview_url || voice.previewUrl || voice.audioUrl || null,
  };
}

function normalizeSegment(segment) {
  const role = segment?.role ?? '';
  return {
    ...segment,
    role,
    role_type: segment?.role_type || (role === '旁白' ? 'narrator' : 'subject'),
    subject_id: segment?.subject_id || segment?.subjectId || null,
    voice: segment.voiceRef ? normalizeVoice(segment.voice ?? { voice_id: segment.voiceRef }) : null,
    lines: segment?.lines ?? '',
  };
}

function NarrationCol({ segments, onChange, chars, globalVoiceParams = {}, onVoiceChange, onGenerateAudio, audioTaskState, readOnly }) {
  // editingIdx: null=新增, number=编辑第几条
  const [editingIdx, setEditingIdx] = useState(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [deletedVoiceIds, setDeletedVoiceIds] = useState(() => new Set());

  const list = segments.filter(segment => segment.lines?.trim()).map(normalizeSegment);
  const hasContent = list.length > 0;

  function serializeSegment(segment) {
    const voice = deletedVoiceIds.has(segment.voice?.voice_id) ? null : segment.voice;
    return { ...segment, voice, voiceRef: voice?.voice_id ?? null };
  }

  function openAdd() {
    setEditingIdx(null);
    setModalOpen(true);
  }

  function openEdit(idx) {
    setEditingIdx(idx);
    setModalOpen(true);
  }

  function buildNext(data) {
    const next = [...list];
    const previous = list[editingIdx];
    const audioByVoice = previous?.lines === data.lines && previous.speed === data.speed && previous.role === data.role
      && previous.subject_id === (data.subjectId ?? null)
      ? previous.audioByVoice : undefined;
    const entry = {
      ...data,
      role_type: data?.role === '旁白' ? 'narrator' : 'subject',
      subject_id: data.subjectId ?? null,
      voice: normalizeVoice(data?.voice),
      audioByVoice,
    };
    if (editingIdx === null) {
      next.push(entry);
    } else {
      next[editingIdx] = entry;
    }
    return next;
  }

  async function handleConfirm(data) {
    const next = buildNext(data);
    onChange(next.map(serializeSegment));
    setModalOpen(false);
    return true;
  }

  function handleDelete(idx) {
    const next = list.flatMap((item, index) => index === idx ? [] : [{ ...item, audioByVoice: index < idx ? item.audioByVoice : undefined }]);
    onChange(next.map(serializeSegment));
  }

  const modalInitialData = list[editingIdx] ?? { role: '', voice: null, lines: '' };

  return (
    <div style={{
      width: 'calc(10% - 1px)',
      minWidth: '120px',
      display: 'flex',
      flexDirection: 'column',
      gap: '8px',
      padding: '12px',
      borderRight: '1px solid rgba(255,255,255,0.08)',
      alignSelf: 'stretch',
    }}>
      {/* 标题行 */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flex: '0 1 auto', height: '20px' }}>
        <span style={{ fontSize: '12px', color: 'rgba(255,255,255,0.60)', fontFamily: FONT }}>台词分配</span>
        {hasContent && !readOnly && (
          <NarrationAddButton onClick={openAdd} />
        )}
      </div>

      {/* 内容区 */}
      {!hasContent ? (
        (!readOnly && <AddSlotBtn onClick={openAdd} />)
      ) : (
        <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '8px', minHeight: 0 }}>
          {list.map((item, idx) => {
            const effectiveVoice = item.voice ?? normalizeVoice(globalVoiceParams[item.subject_id ?? item.role]);
            const clip = item.audioByVoice?.[effectiveVoice?.voice_id];
            return <div key={idx}>
              <NarrationItem item={item} onEdit={readOnly ? undefined : () => openEdit(idx)}
                onDelete={readOnly ? undefined : () => handleDelete(idx)} />
              {clip?.url && <audio className="w-full h-[28px]" aria-label={`第 ${idx + 1} 句配音`} controls preload="none" src={clip.url} />}
            </div>;
          })}
        </div>
      )}

      {hasContent && onGenerateAudio && <TextButton variant="link" disabled={audioTaskState === 'running'} onClick={onGenerateAudio}>
        {audioTaskState === 'running' ? '正在配音' : audioTaskState === 'pending' ? '查询原配音任务' : '生成本镜配音'}
      </TextButton>}
      {modalOpen && <VoiceDubModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        chars={chars}
        initialData={modalInitialData}
        globalVoices={globalVoiceParams}
        deletedVoiceIds={deletedVoiceIds}
        onVoiceDeleted={id => setDeletedVoiceIds(previous => new Set(previous).add(id))}
        onVoiceChange={onVoiceChange}
        onConfirm={handleConfirm}
      />}
    </div>
  );
}

function NarrationColWrapper({ shot, onChange, chars, globalVoiceParams, onVoiceChange, onGenerateAudio, audioTaskState, readOnly }) {
  return (
    <NarrationCol
      segments={shot.narration.segments}
      onChange={(segs) => onChange({ ...shot, narration: { segments: segs } })}
      chars={chars}
      globalVoiceParams={globalVoiceParams}
      onVoiceChange={onVoiceChange}
      onGenerateAudio={onGenerateAudio}
      audioTaskState={audioTaskState}
      readOnly={readOnly}
    />
  );
}

export { NarrationCol, NarrationColWrapper };
