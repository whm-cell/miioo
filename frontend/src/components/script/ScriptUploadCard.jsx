/**
 * @file ScriptUploadCard.jsx
 * @structure-index
 *
 * ─── 组件职责 ───────────────────────────────────────────────────────
 *   剧本模式和分镜脚本入口卡片的导出视觉、动态阴影、文件选择与模板动作
 *   文件选择和透传 L18–L37，卡片与文件输入 L39–L95
 *
 * ─── 更新记录 ───────────────────────────────────────────────────────
 *   2026-07-21  新增三种剧本创作入口的上传卡片
 *   2026-07-21  接入用户提供的 @2x 卡片导出图，保留代码交互层
 *   2026-12-13  卡片只选择文件，导入前由 API 统一预检。
 *   2026-12-14  导入时显示提示并暂停鼠标和键盘选取。
 */
import { useRef, useState } from 'react';
import { IconButton } from '../ui';

const SCRIPT_ACCEPT = '.txt,.md,.markdown,.pdf,.docx';
const UPLOADING_LABEL = '正在上传并导入…';

function ScriptUploadCard({
  title, accept = SCRIPT_ACCEPT, file, uploading = false, onFileSelect, onRemove, extraAction, layer = 1, variant = 'script',
}) {
  const inputRef = useRef(null);
  const [hovered, setHovered] = useState(false);
  const storyboard = variant === 'storyboard';
  const cardImage = storyboard ? '/script/storyboard-upload-card.avif' : '/script/script-upload-card.avif';

  const selectFile = () => {
    if (!uploading) inputRef.current?.click();
  };

  const handleChange = (event) => {
    const selected = event.target.files?.[0];
    event.target.value = '';
    if (!uploading && selected) onFileSelect?.(selected);
  };

  return (
    <div
      role="button"
      tabIndex={uploading ? -1 : 0}
      aria-disabled={uploading}
      aria-busy={uploading}
      aria-label={`${title}，${uploading ? UPLOADING_LABEL : '点击选择文件'}`}
      onClick={selectFile}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          selectFile();
        }
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        position: 'relative',
        top: storyboard ? '-24px' : '0',
        zIndex: hovered ? 10 : layer,
        boxSizing: 'border-box',
        width: '200px',
        height: '240px',
        flex: '0 0 200px',
        padding: 0,
        overflow: 'visible',
        borderRadius: '16px',
        cursor: uploading ? 'progress' : 'pointer',
        background: `url("${cardImage}") center / 100% 100% no-repeat`,
        transform: `${storyboard ? 'rotate(7.41deg)' : 'rotate(-6.65deg)'} scale(${hovered ? 1.05 : 1})`,
        transformOrigin: 'top left',
        boxShadow: hovered
          ? `0 26px 58px rgba(0, 0, 0, .6), ${storyboard ? '50px 50px 100px 30px #1351AB99' : '-50px -50px 100px 30px #6B035E99'}`
          : `0 16px 38px rgba(0, 0, 0, .3), ${storyboard ? '50px 50px 100px 30px #1351AB4D' : '-50px -50px 100px 30px #6B035E4D'}`,
        transition: 'transform 300ms cubic-bezier(0.34, 1.56, 0.64, 1), box-shadow 300ms ease',
        outline: 'none',
      }}
    >
      <input ref={inputRef} type="file" accept={accept} className="hidden" disabled={uploading} onChange={handleChange} />
      <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', borderRadius: '16px' }}>
        <div style={{ position: 'absolute', inset: 0 }} aria-hidden="true" />
        <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
          {uploading && (
            <div className="absolute inset-[0px] flex items-center justify-center bg-surface-overlay backdrop-blur-[20px] text-text-primary text-[length:var(--font-size-14)]">
              {UPLOADING_LABEL}
            </div>
          )}
          {!uploading && file && <div style={{ position: 'absolute', top: '158px', left: '16px', right: '16px', display: 'flex', alignItems: 'center', gap: '5px', padding: '5px 7px', borderRadius: '6px', background: '#FFFFFF14' }}>
            <span title={file.name} style={{ minWidth: 0, flex: 1, overflow: 'hidden', color: '#FFFFFFCC', fontSize: '10px', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{file.name}</span>
            <IconButton size="small" variant="secondary" aria-label={`移除文件 ${file.name}`} onClick={(event) => { event.stopPropagation(); onRemove?.(); }} className="!h-[20px] !w-[20px] !rounded-full !p-0 !shadow-none" contentClassName="!h-full !w-full !rounded-full !p-0">×</IconButton>
          </div>}
          {extraAction && <button type="button" onClick={(event) => { event.stopPropagation(); extraAction.onClick?.(event); }} style={{ position: 'absolute', top: '142px', border: 0, padding: 0, background: 'transparent', color: 'var(--color-brand-main)', cursor: 'pointer', fontFamily: "'AlibabaPuHuiTi_2_55_Regular','Alibaba_PuHuiTi_2.0',system-ui,sans-serif", fontSize: '12px', lineHeight: '20px', transform: 'translateX(14px)', textDecoration: 'none', zIndex: 2 }}>{extraAction.label}</button>}
        </div>
      </div>
    </div>
  );
}

export default ScriptUploadCard;
