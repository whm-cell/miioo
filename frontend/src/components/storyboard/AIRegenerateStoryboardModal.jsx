/**
 * @file AIRegenerateStoryboardModal.jsx
 * @structure-index
 *
 * ─── 组件职责 ───────────────────────────────────────────────────────
 *   收集 AI 重新分镜要求，并通过 props 触发当前分集的重新分镜动作
 *
 * ─── 依赖边界 ───────────────────────────────────────────────────────
 *   复用通用 TextField、Button；不读取页面状态，不直接调用 API。
 */
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, TextField } from '../ui';

const FONT = "'AlibabaPuHuiTi_2_55_Regular','Alibaba_PuHuiTi 2.0',system-ui,sans-serif";
const FONT_MEDIUM = "'AlibabaPuHuiTi_2_65_Medium','Alibaba_PuHuiTi 2.0',system-ui,sans-serif";

function CloseIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M2.667 2.667L13.333 13.333" stroke="currentColor" strokeLinecap="round" />
      <path d="M2.667 13.333L13.333 2.667" stroke="currentColor" strokeLinecap="round" />
    </svg>
  );
}

const fieldLabels = { description: '画面', framing: '景别', cameraMotion: '运镜', angle: '角度', composition: '构图',
  lighting: '光影', ambientSound: '环境音', dialogues: '对白', durationSeconds: '时长', imagePrompt: '图像词',
  videoPrompt: '视频词', subjectIds: '主体', shotGoal: '镜头目标', emotionalTone: '情绪', soundEffects: '音效', bgmMood: '配乐' };

export default function AIRegenerateStoryboardModal({ open, submitting = false, error = '', shots = [], workbook = false,
  analysis, onSubmit, onClose }) {
  const [instruction, setInstruction] = useState(analysis?.input.instruction ?? '');
  const [targetShotIds, setTargetShotIds] = useState(analysis?.input.targetShotIds ?? []);
  const [submitted, setSubmitted] = useState(false);
  const isProcessing = submitted || submitting;
  const localRework = targetShotIds.length > 0;
  const plan = analysis?.input.instruction === instruction.trim() && targetShotIds.length === analysis?.input.targetShotIds?.length
    && targetShotIds.every(id => analysis.input.targetShotIds.includes(id)) ? analysis.output : null;
  const canExecute = Boolean(plan?.targets?.length && !plan.needsClarification);

  if (!open) return null;

  const close = () => {
    if (!isProcessing) onClose?.();
  };

  const submit = async ({ source, mode } = {}) => {
    if (isProcessing) return;
    setSubmitted(true);
    try {
      const succeeded = await onSubmit?.({ instruction: instruction.trim(), targetShotIds, source, mode });
      if (succeeded !== false) onClose?.();
    } catch {
      // 失败时保留弹窗，错误信息由页面回传。
    } finally {
      setSubmitted(false);
    }
  };

  const toggleShot = (id, selected) => setTargetShotIds(previous => selected ? [...previous, id] : previous.filter(item => item !== id));

  return createPortal(
    <div
      role="presentation"
      onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}
      style={{ position: 'fixed', inset: 0, zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0, 0, 0, 0.62)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)' }}
    >
      <div role="dialog" aria-modal="true" aria-labelledby="ai-regenerate-storyboard-title" style={{ display: 'flex', width: '400px', maxWidth: 'calc(100vw - 32px)', flexDirection: 'column', overflow: 'hidden', borderRadius: '16px', background: '#161616', boxShadow: '0 8px 32px rgba(0, 0, 0, 0.6)', fontFamily: FONT, color: '#FFFFFF' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '16px', padding: '16px 24px', background: '#161616' }}>
          <h2 id="ai-regenerate-storyboard-title" style={{ flex: 1, margin: 0, fontFamily: FONT_MEDIUM, fontSize: '16px', lineHeight: '20px', fontWeight: 500 }}>AI重新分镜</h2>
          <button type="button" aria-label="关闭" onClick={close} disabled={isProcessing} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: '24px', height: '24px', padding: 0, border: 0, borderRadius: '6px', background: 'transparent', color: '#FFFFFF', cursor: isProcessing ? 'not-allowed' : 'pointer' }}><CloseIcon /></button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', padding: '8px 24px', background: '#161616' }}>
          <TextField label={localRework ? '返工要求' : '要求（选填）'} value={instruction} multiline height="120px" placeholder="比如：剧情更紧凑一点；减少对白镜头；多一些人物情绪特写等。" onChange={(event) => setInstruction(event.target.value)} disabled={isProcessing} />
          {shots.length > 0 && <details open={localRework || undefined}>
            <summary>选择返工镜头{localRework ? `（${targetShotIds.length}）` : ''}</summary>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '8px', maxHeight: '120px', overflow: 'auto', marginTop: '8px' }}>
              {shots.map(shot => <label key={shot.id} style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                <input type="checkbox" checked={targetShotIds.includes(shot.id)} disabled={isProcessing}
                  onChange={event => toggleShot(shot.id, event.target.checked)} />第 {shot.number} 镜
              </label>)}
            </div>
          </details>}
          {plan?.needsClarification && <div role="status">{plan.clarification}</div>}
          {canExecute && <ul aria-label="返工方案" style={{ margin: 0, maxHeight: '100px', overflow: 'auto', paddingLeft: '18px' }}>
            {plan.targets.map(target => <li key={target.shotId}>第 {target.shotNumber} 镜：{target.fields.map(field => fieldLabels[field] ?? field).join('、')}</li>)}
          </ul>}
          {!localRework && <div style={{ color: '#FFFFFF99', fontSize: '14px', lineHeight: '18px' }}>整集重做会创建一个新的分镜版本。</div>}
          {workbook && !localRework && <Button type="button" variant="secondary" size="large" disabled={isProcessing}
            onClick={() => submit({ source: 'workbook' })}>基于该表生成分镜</Button>}
          {error && <div role="alert" style={{ color: '#F75F5F', fontSize: '12px', lineHeight: '18px', fontFamily: FONT }}>{error}</div>}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '16px', padding: '16px 24px', background: '#161616' }}>
          <Button type="button" variant="secondary" size="large" onClick={close} disabled={isProcessing}>取消</Button>
          <Button type="button" variant="primary" size="large"
            onClick={() => submit({ mode: localRework ? (canExecute ? 'execute' : 'analyze') : undefined })}
            disabled={localRework && (!instruction.trim() || plan?.needsClarification)} loading={isProcessing}>
            {localRework ? (canExecute ? '执行返工' : '分析返工要求') : '开始重新分镜'}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
