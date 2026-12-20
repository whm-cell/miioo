/**
 * @file AIRegenerateStoryboardModal.jsx
 * @structure-index
 * 2026-12-20  局部改写按 Unicode 码点提示超限，保留完整输入。
 * 2026-12-20  整集重拆、局部选镜要求与分析范围确认。
 *
 * ─── 组件职责 ───────────────────────────────────────────────────────
 *   收集 AI 重新分镜要求，并通过 props 触发当前分集的重新分镜动作
 *
 * ─── 依赖边界 ───────────────────────────────────────────────────────
 *   复用通用 TextField、Button；不读取页面状态，不直接调用 API。
 */
import { useState } from 'react';
import { createPortal } from 'react-dom';
import Checkbox from '../Checkbox';
import { Button, TextField } from '../ui';

const FONT = "'AlibabaPuHuiTi_2_55_Regular','Alibaba_PuHuiTi 2.0',system-ui,sans-serif";
const FONT_MEDIUM = "'AlibabaPuHuiTi_2_65_Medium','Alibaba_PuHuiTi 2.0',system-ui,sans-serif";

const FIELD_LABELS = {
  description: '画面描述', framing: '景别', cameraMotion: '运镜', angle: '视角', composition: '构图',
  lighting: '光影', durationSeconds: '时长', ambientSound: '环境音', dialogues: '对白',
  imagePrompt: '图片提示词', videoPrompt: '视频提示词', shotGoal: '镜头目标', emotionalTone: '情绪',
  soundEffects: '音效', bgmMood: '配乐情绪', subjectIds: '主体引用',
};

function CloseIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M2.667 2.667L13.333 13.333" stroke="currentColor" strokeLinecap="round" />
      <path d="M2.667 13.333L13.333 2.667" stroke="currentColor" strokeLinecap="round" />
    </svg>
  );
}

export default function AIRegenerateStoryboardModal({
  open, submitting = false, error = '', onSubmit, onClose, local, analysis, onDiscardAnalysis,
}) {
  const [instruction, setInstruction] = useState(analysis?.operation.instruction ?? '');
  const [selected, setSelected] = useState(() => analysis?.targets.map(row => row.shotId));
  const [submitted, setSubmitted] = useState(false);
  const isProcessing = submitted || submitting;

  if (!open) return null;

  const overLimit = local && Array.from(instruction.trim()).length > 8000;
  const message = overLimit ? '改写要求不能超过 8000 字' : error;
  const disabled = local && (overLimit || !instruction.trim() || (analysis && (analysis.clarification || !selected.length)));
  const close = () => {
    if (!isProcessing) onClose?.();
  };

  const submit = async () => {
    if (isProcessing || disabled) return;
    setSubmitted(true);
    try {
      await onSubmit({ instruction: instruction.trim(), confirmedIds: analysis ? selected : undefined });
    } finally {
      setSubmitted(false);
    }
  };

  return createPortal(
    <div
      role="presentation"
      onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}
      style={{ position: 'fixed', inset: 0, zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0, 0, 0, 0.62)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)' }}
    >
      <div role="dialog" aria-modal="true" aria-labelledby="ai-regenerate-storyboard-title" style={{ display: 'flex', width: '400px', maxHeight: 'calc(100vh - 32px)', maxWidth: 'calc(100vw - 32px)', flexDirection: 'column', overflow: 'hidden', borderRadius: '16px', background: '#161616', boxShadow: '0 8px 32px rgba(0, 0, 0, 0.6)', fontFamily: FONT, color: '#FFFFFF' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '16px', padding: '16px 24px', background: '#161616' }}>
          <h2 id="ai-regenerate-storyboard-title" style={{ flex: 1, margin: 0, fontFamily: FONT_MEDIUM, fontSize: '16px', lineHeight: '20px', fontWeight: 500 }}>{local ? '局部改写' : 'AI重新分镜'}</h2>
          <button type="button" aria-label="关闭" onClick={close} disabled={isProcessing} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: '24px', height: '24px', padding: 0, border: 0, borderRadius: '6px', background: 'transparent', color: '#FFFFFF', cursor: isProcessing ? 'not-allowed' : 'pointer' }}><CloseIcon /></button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', padding: '8px 24px', overflowY: 'auto', background: '#161616' }}>
          <TextField label={local ? '改写要求' : '要求（选填）'} value={instruction} multiline height="120px"
            placeholder={local ? '说明希望如何调整选中的镜头' : '比如：剧情更紧凑一点；减少对白镜头；多一些人物情绪特写等。'}
            onChange={event => {
              if (analysis) onDiscardAnalysis();
              setInstruction(event.target.value);
            }} disabled={isProcessing} />
          {!local && <div style={{ color: '#D13B3B', fontSize: '14px', lineHeight: '18px', fontFamily: FONT }}>重新分镜将创建新版本，原版本会保留。</div>}
          {analysis && (analysis.clarification
            ? <div role="status" style={{ fontSize: 14 }}>{analysis.clarification}</div>
            : <div style={{ maxHeight: '35vh', overflowY: 'auto', fontSize: 14 }}>
                <div>确认改写范围</div>
                {analysis.targets.map(({ shotId, number, description, fields }) => (
                  <div key={shotId} style={{ display: 'flex', gap: 10, paddingTop: 12 }}>
                    <Checkbox aria-label={'第' + number + '镜'} checked={selected.includes(shotId)} disabled={isProcessing}
                      onChange={() => setSelected(ids => ids.includes(shotId) ? ids.filter(id => id !== shotId) : [...ids, shotId])} />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>第{number}镜 · {description}</div>
                      <div style={{ fontSize: 12, color: '#FFFFFFAA' }}>{fields.map(field => FIELD_LABELS[field] ?? field).join('、')}</div>
                    </div>
                  </div>
                ))}
              </div>)}
          {message && <div role="alert" style={{ color: '#F75F5F', fontSize: '12px', lineHeight: '18px', fontFamily: FONT }}>{message}</div>}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '16px', padding: '16px 24px', background: '#161616' }}>
          <Button type="button" variant="secondary" size="large" onClick={close} disabled={isProcessing}>取消</Button>
          <Button type="button" variant="primary" size="large" onClick={submit} loading={isProcessing} disabled={Boolean(disabled)}>
            {!local ? '开始重新分镜' : analysis && !analysis.clarification ? '确认改写' : '分析范围'}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
