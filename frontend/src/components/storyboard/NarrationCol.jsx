/**
 * @file NarrationCol.jsx
 * @structure-index
 * 2026-12-18  NarrationCol L17 读取台词，L33 保存原角色身份，L46 删除，L85 打开音色弹窗，L97 页面桥接。
 * 分镜旁白列的编辑状态和展示组合；镜头数据通过显式 props 写回页面。
 * 更新记录：2026-09-04 台词记录增加 role_type、subject_id、voice 字段，移除语速/音量及全局应用回调。
 */

import { useState } from 'react';
import { AddSlotBtn } from './NarrationAtoms';
import NarrationAddButton from './NarrationAddButton';
import { NarrationItem } from './NarrationItems';
import VoiceDubModal from './VoiceDubModal';

const FONT = "'AlibabaPuHuiTi_2_55_Regular','Alibaba_PuHuiTi_2.0',system-ui,sans-serif";

function NarrationCol({ segments, onChange, chars, globalVoiceParams, onVoiceChange }) {
  const list = segments.filter(segment => segment.lines?.trim());
  const hasContent = list.length > 0;
  const [editingIdx, setEditingIdx] = useState(null);
  const [modalOpen, setModalOpen] = useState(false);

  function openAdd() {
    setEditingIdx(null);
    setModalOpen(true);
  }

  function openEdit(idx) {
    setEditingIdx(idx);
    setModalOpen(true);
  }

  function handleConfirm({ role, subjectId, voiceRef, lines }) {
    const next = [...list];
    const index = editingIdx ?? next.length;
    // 只写台词本身指定的音色，不把项目或角色默认值固化到台词中。
    const previous = next[index];
    next[index] = {
      role, role_type: role === '旁白' ? 'narrator' : 'subject',
      subject_id: subjectId ?? (previous?.role === role ? previous.subject_id : null),
      voice_id: voiceRef, lines, emotion: previous?.emotion, speed: previous?.speed,
    };
    onChange(next);
  }

  function handleDelete(idx) {
    onChange(list.filter((_, index) => index !== idx));
  }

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
        {hasContent && (
          <NarrationAddButton onClick={openAdd} />
        )}
      </div>

      {/* 内容区 */}
      {!hasContent ? (
        <AddSlotBtn onClick={openAdd} />
      ) : (
        <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '8px', minHeight: 0 }}>
          {list.map((item, idx) => (
            <NarrationItem
              key={idx}
              item={item}
              onEdit={() => openEdit(idx)}
              onDelete={() => handleDelete(idx)}
            />
          ))}
        </div>
      )}

      {modalOpen && <VoiceDubModal
        onClose={() => setModalOpen(false)}
        chars={chars}
        initialData={list[editingIdx]}
        globalVoices={globalVoiceParams}
        onVoiceChange={onVoiceChange}
        onConfirm={handleConfirm}
      />}
    </div>
  );
}

function NarrationColWrapper({ shot, onChange, chars, globalVoiceParams, onVoiceChange }) {
  return (
    <NarrationCol
      segments={shot.narration.segments}
      onChange={(segs) => onChange({ ...shot, narration: { segments: segs } })}
      chars={chars}
      globalVoiceParams={globalVoiceParams}
      onVoiceChange={onVoiceChange}
    />
  );
}

export { NarrationCol, NarrationColWrapper };
