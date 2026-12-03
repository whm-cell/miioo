/**
 * @file GlobalSettings.jsx
 * @structure-index
 *   基础样式和封面上传  L30–L155
 *   主体概况卡片与统计  L177–L374
 *   保存、全局旁白和剧本工作区编排  L383–L513
 *   资产概况、项目信息与正式分集管理  L520–L673
 *
 * 更新记录
 *   2026-11-27 项目名称字数上限调整为 50。
 *   2026-12-03 总览、分集、封面、风格及全局旁白接入 Mio。
 */
import { lazy, Suspense, useCallback, useState, useRef, useEffect } from 'react';

const ScriptPage = lazy(() => import('./ScriptPage'));
import { apiUploadProjectCover } from '../api/project';
import { apiGetAudioVoice } from '../api/voices.js';
import { DubbingVoiceModal } from '../components/creation';
import { normalizeImageUrl } from '../utils/imageUrl';
import { Button, Tabs, TextField, OptionTabs } from '../components/ui';
import DramaOverviewMedia from '../components/project/DramaOverviewMedia';
import ProjectEpisodes from '../components/project/ProjectEpisodes';
import ProjectVisualStyles from '../components/project/ProjectVisualStyles';
import { ScriptProgress } from '../components/project';
import { CharIcon, SceneIcon, PropIcon } from '../components/subject/SubjectTypeIcons';
import { NEW_VISUAL_STYLE_GROUPS, VISUAL_STYLE_LIST } from '../config/visualStyles';

// ─────────────────────────────────────────────────────────────────────────────

const FONT = "'AlibabaPuHuiTi_2_55_Regular','Alibaba_PuHuiTi_2.0',system-ui,sans-serif";
const FONT_MEDIUM = "'AlibabaPuHuiTi_2_65_Medium','Alibaba_PuHuiTi_2.0',system-ui,sans-serif";

// 新风格优先覆盖同 value 的历史风格，未进入新库的历史风格仍保留旧封面。
const VISUAL_STYLES = {
  custom: { label: '自定义', coverImg: null },
  // 与新建项目弹窗保持同一套封面；历史列表仅为旧项目值提供兜底。
  ...Object.fromEntries(VISUAL_STYLE_LIST.map((style) => [style.value, style])),
  ...Object.fromEntries(NEW_VISUAL_STYLE_GROUPS.flatMap((group) => group.styles).map((style) => [style.value, style])),
};

// ── Cover upload ───────────────────────────────────────────────────────────

function CoverUpload({ coverUrl, onUpload, isSaving, showToast }) {
  const [hovered, setHovered] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const fileInputRef = useRef(null);

  const handleChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) { alert('抱歉，平台暂不支持上传20M以上的图片资源！'); e.target.value = ''; return; }
    e.target.value = '';

    setIsUploading(true);
    try {
      onUpload(await apiUploadProjectCover(file));
    } catch (err) {
      showToast?.(err.message, 'error');
    } finally {
      setIsUploading(false);
    }
  };

  const busy = isUploading || isSaving;

  return (
    <>
      <div
        role="button"
        tabIndex={0}
        aria-label={coverUrl ? '更换项目封面' : '上传项目封面'}
        onClick={() => !busy && fileInputRef.current?.click()}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); !busy && fileInputRef.current?.click(); } }}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          // 设计稿 h-65 = 260px；有封面时保持同高
          height: '260px',
          borderRadius: '8px',
          gap: '8px',
          alignSelf: 'stretch',
          background: coverUrl ? 'transparent' : '#1D1E1E',
          // 设计稿 border-width:1.5px dashed border-[#FFFFFF1A]；悬停时变亮
          border: coverUrl ? 'none' : `1.5px dashed ${hovered ? '#FFFFFF33' : '#FFFFFF1A'}`,
          cursor: busy ? 'not-allowed' : 'pointer',
          overflow: 'hidden',
          position: 'relative',
          transition: 'border-color 0.2s',
          opacity: busy ? 0.6 : 1,
          boxSizing: 'border-box',
        }}
      >
        {coverUrl ? (
          <>
            <img src={normalizeImageUrl(coverUrl)} alt="项目封面" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
            {busy && (
              <div style={{
                position: 'absolute', inset: 0,
                background: 'rgba(0,0,0,0.7)',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                flexDirection: 'column', gap: '8px',
              }}>
                <div style={{
                  width: '24px', height: '24px',
                  border: '2px solid #FFFFFF33',
                  borderTopColor: '#FFFFFF',
                  borderRadius: '50%',
                  animation: 'spin 0.8s linear infinite',
                }} />
                <span style={{ fontFamily: FONT, fontSize: '13px', lineHeight: '18px', color: '#FFFFFF99' }}>
                  {isUploading ? '上传中...' : '保存中...'}
                </span>
              </div>
            )}
            {hovered && !busy && (
              <div style={{
                position: 'absolute', inset: 0,
                background: 'rgba(0,0,0,0.5)',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                flexDirection: 'column', gap: '8px',
              }}>
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" style={{ flexShrink: 0 }}>
                  <rect x="3" y="3" width="18" height="18" rx="3" stroke="#FFFFFF99" strokeWidth="1.5" />
                  <circle cx="8.5" cy="8.5" r="1.5" stroke="#FFFFFF99" strokeWidth="1.5" />
                  <path d="M3 15l5-5 4 4 3-3 6 6" stroke="#FFFFFF99" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span style={{ fontFamily: FONT, fontSize: '13px', lineHeight: '18px', color: '#FFFFFF99' }}>点击更换封面</span>
              </div>
            )}
          </>
        ) : (
          <>
            {/* 图标：静默态 #FFFFFF33，悬停态 #FFFFFF66 */}
            <svg width="24" height="24" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" style={{ overflow: 'visible', flexShrink: 0 }}>
              <rect x="3" y="3" width="18" height="18" rx="3" fill="none" stroke={hovered ? '#FFFFFF66' : '#FFFFFF33'} strokeWidth="1.5" style={{ transition: 'stroke 0.2s' }} />
              <circle cx="8.5" cy="8.5" r="1.5" fill="none" stroke={hovered ? '#FFFFFF66' : '#FFFFFF33'} strokeWidth="1.5" style={{ transition: 'stroke 0.2s' }} />
              <path d="M3 15l5-5 4 4 3-3 6 6" fill="none" stroke={hovered ? '#FFFFFF66' : '#FFFFFF33'} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ transition: 'stroke 0.2s' }} />
            </svg>
            {/* 文字：gap-0.5 = 2px */}
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '2px' }}>
              <span style={{ fontFamily: FONT, fontSize: '13px', lineHeight: '18px', color: hovered ? '#FFFFFF99' : '#FFFFFF66', transition: 'color 0.2s' }}>点击上传封面图片</span>
              <span style={{ fontFamily: FONT, fontSize: '12px', lineHeight: '16px', color: '#FFFFFF33' }}>支持 JPG、PNG，建议尺寸 16:9</span>
            </div>
          </>
        )}
      </div>
      <input ref={fileInputRef} type="file" accept="image/*" className="hidden" onChange={handleChange} />
    </>
  );
}

// 与新建项目弹窗一致的自定义风格入口图标。
function AdjustIcon() {
  return (
    <svg viewBox="0 0 102.4 102.4" width="20" height="20" fill="none" aria-hidden="true">
      <path d="M71.015 37.529l16.844-16.845-6.144-6.143-16.845 16.844 6.145 6.144zM96.768 20.684c0 1.024-.358 1.895-1.024 2.612L21.709 97.28c-.665.665-1.638 1.075-2.612 1.023-.973.051-1.895-.358-2.611-1.023L5.12 85.862c-.665-.665-1.075-1.075-1.025-2.611 0-1.024.358-1.895 1.025-2.611L79.155 6.656c.665-.665 1.638-1.075 2.611-1.024 1.024 0 1.895.358 2.611 1.024L95.744 18.073c.665.665 1.024 1.536 1.024 2.611zM18.995 9.728l5.632 1.741-5.632 1.74-1.74 5.633-1.741-5.633-5.632-1.74 5.632-1.741 1.741-5.632 1.74 5.632z m20.173 9.318l11.264 3.43-11.264 3.431-3.431 11.264-3.43-11.264-11.264-3.431 11.264-3.43 3.43-11.264 3.431 11.264zM92.672 46.541l5.632 1.741-5.632 1.74-1.741 5.632-1.741-5.632-5.632-1.74 5.632-1.741 1.741-5.632 1.741 5.632zM55.859 9.728l5.632 1.741-5.632 1.74-1.741 5.633-1.741-5.633-5.632-1.74 5.632-1.741 1.741-5.632 1.74 5.632z" fill="#FFFFFFCC" />
    </svg>
  );
}

// ── Subject Image Card ─────────────────────────────────────────────────────

const ArrowUpRightIcon = () => (
  <svg viewBox="0 0 81.92 81.92" width="16" height="16" xmlns="http://www.w3.org/2000/svg" style={{ flexShrink: 0 }}>
    <path d="M0-0.001h81.92v81.92H0z" fill="#000000" style={{ opacity: 0.01 }} />
    <path d="M24.148 64.038a2.94 2.94 0 0 1-4.155-0.091 2.94 2.94 0 0 1-0.123-4.114l0.036-0.037 36.505-36.509a2.94 2.94 0 0 1 4.155 0.091 2.94 2.94 0 0 1 0.123 4.119l-0.032 0.036-36.509 36.505z" fill="#FFFFFFCC" />
    <path d="M63.169 55.791a3.004 3.004 0 0 1-6.003 0.046V23.692a3.004 3.004 0 0 1 6.003-0.045v32.149z" fill="#FFFFFFCC" />
    <path d="M28.176 26.669a3.004 3.004 0 0 1-0.046-5.999H60.229a3.004 3.004 0 0 1 0.046 5.999H28.18z" fill="#FFFFFFCC" />
  </svg>
);

// 按主体类型返回对应占位图标
const SUBJECT_TYPE_ICON = {
  char:  (size) => <CharIcon size={size} />,
  scene: (size) => <SceneIcon size={size} />,
  prop:  (size) => <PropIcon size={size} />,
};

/**
 * SubjectImageCard
 * 主体概览卡片，支持三种交互态：
 *   default  — 静止态
 *   hovered  — 鼠标悬停，边框加亮 + 轻微白色蒙层
 *   active   — 鼠标按下 / selected，边框变蓝 + 轻压暗蒙层
 *
 * Props
 *   subject   { id, name, imageUrl }  主体数据
 *   type      'char' | 'scene' | 'prop'  决定无图占位图标
 *   selected  boolean                  激活态（蓝色边框）
 *   onClick   () => void               点击回调，不传则卡片不可交互
 */
function SubjectImageCard({ subject, type = 'char', selected = false, onClick }) {
  const [hovered, setHovered] = useState(false);
  const [pressed, setPressed] = useState(false);
  const hasImage = !!subject.imageUrl;
  const placeholderIcon = SUBJECT_TYPE_ICON[type] ?? SUBJECT_TYPE_ICON.char;
  const isClickable = !!onClick;

  // ── 边框颜色：激活 > 悬停 > 默认 ──────────────────────────────
  const borderColor = selected
    ? '#2DC3E1'
    : hovered
    ? '#FFFFFF26'
    : '#FFFFFF14';

  // ── 背景色：有图时压暗按下；无图时亮化悬停/压暗按下 ──────────
  const bgColor = hasImage
    ? 'transparent'
    : pressed ? '#2A2B2B' : '#262727';

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => { setHovered(false); setPressed(false); }}
      onMouseDown={() => isClickable && setPressed(true)}
      onMouseUp={() => setPressed(false)}
      onClick={onClick}
      style={{
        width: '100%',
        height: '140px',
        borderRadius: '8px',
        overflow: 'hidden',
        position: 'relative',
        background: bgColor,
        border: `1px solid ${borderColor}`,
        outline: selected ? '2px solid #2DC3E133' : 'none',
        outlineOffset: '1px',
        boxSizing: 'border-box',
        cursor: isClickable ? 'pointer' : 'default',
        transition: 'border-color 0.15s, background 0.12s',
        flexShrink: 0,
      }}
    >
      {/* 图片 */}
      {hasImage && (
        <img
          src={subject.imageUrl}
          alt={subject.name || ''}
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            display: 'block',
            opacity: pressed ? 0.82 : 1,
            transition: 'opacity 0.12s',
          }}
        />
      )}

      {/* 无图占位图标：水平居中，向上偏移避免与底部渐变重叠 */}
      {!hasImage && (
        <div style={{
          position: 'absolute',
          top: '50%',
          left: '50%',
          transform: 'translate(-50%, calc(-50% - 10px))',
          pointerEvents: 'none',
        }}>
          {placeholderIcon(32)}
        </div>
      )}

      {/* 底部渐变 + 主体名称（始终渲染，匹配 Paper 设计稿） */}
      <div style={{
        position: 'absolute',
        bottom: -1,
        left: -1,
        right: -1,
        height: '73px',          // h-18.25 × 4px = 73px
        paddingTop: '18px',      // pt-4.5
        paddingBottom: '12px',   // pb-3
        paddingLeft: '16px',     // 原设计稿水平内边距 16px
        paddingRight: '16px',
        display: 'flex',
        alignItems: 'flex-end',
        backgroundImage: 'linear-gradient(in oklab 180deg, oklab(0% 0 0 / 0%) 0%, oklab(0% 0 0) 100%)',
        borderRadius: '0 0 8px 8px',
        pointerEvents: 'none',
      }}>
        <span style={{
          fontFamily: FONT,
          fontSize: '14px',
          lineHeight: '16px',
          color: '#FFFFFF',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          display: 'block',
          flex: 1,
          minWidth: 0,
        }}>
          {subject.name || '未命名'}
        </span>
      </div>

      {/* 悬停 / 按下蒙层（图片卡片用，无图卡片靠背景色变化表达） */}
      {hasImage && hovered && (
        <div style={{
          position: 'absolute',
          inset: 0,
          background: pressed ? 'rgba(0,0,0,0.22)' : 'rgba(255,255,255,0.05)',
          pointerEvents: 'none',
          transition: 'background 0.12s',
        }} />
      )}
    </div>
  );
}

function SubjectOverviewCard({ label, type = 'char', subjects = [], counts, emptyLabel, onNavigate }) {
  const finalizedCount = counts?.finalized ?? '—';
  const total = counts?.total ?? '—';
  const emptyIcon = SUBJECT_TYPE_ICON[type] ?? SUBJECT_TYPE_ICON.char;
  return (
    <div style={{ width: '1000px', borderRadius: '8px', padding: '16px', background: '#1D1E1E', display: 'flex', flexDirection: 'column', gap: '12px', boxSizing: 'border-box', flexShrink: 0 }}>
      {/* 标题栏 */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <span style={{ fontFamily: FONT_MEDIUM, fontSize: '14px', color: '#FFFFFF' }}>{label}</span>
          <span style={{ fontFamily: FONT, fontSize: '12px', color: '#FFFFFF80' }}>定稿：{finalizedCount}/{total}</span>
        </div>
        {onNavigate && (
          <button
            type="button"
            title={`打开${label}主体页`}
            aria-label={`打开${label}主体页`}
            onClick={onNavigate}
            style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', flexShrink: 0, lineHeight: 0 }}
          >
            <ArrowUpRightIcon />
          </button>
        )}
      </div>

      {/* 内容区 */}
      {total === 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '8px', padding: '24px 0' }}>
          {emptyIcon(32)}
          <span style={{ fontFamily: FONT, fontSize: '12px', lineHeight: '16px', color: '#FFFFFF33' }}>
            {emptyLabel || `暂无${label}`}
          </span>
        </div>
      ) : (
        /* 间距 8px，对应 Paper 设计稿 */
        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
          alignContent: 'start',
          gap: '8px',
          maxHeight: '288px',
          overflowY: 'auto',
          overflowX: 'hidden',
          paddingRight: '2px',
          boxSizing: 'border-box',
        }}>
          {subjects.map((subject) => (
            <SubjectImageCard
              key={subject.id}
              subject={subject}
              type={type}
              onClick={onNavigate}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// ── Overview tab constants ─────────────────────────────────────────────────

const TAB_OPTIONS = [
  { value: 'overview', label: '资产概况' },
  { value: 'info', label: '项目信息' },
];

// ── Main ───────────────────────────────────────────────────────────────────

export default function GlobalSettings({
  ownerId,
  projectName = '',
  projectId,
  projectDescription = '',
  projectCoverUrl = '',
  projectOverview,
  projectRevision,
  projectNarratorVoiceRef = null,
  projectRatio = '16:9',
  projectStyle = 'xianxia-3d',
  projectCreationType = 'dialogue',
  onProjectUpdate,
  showToast,
  onBack,
  activeStep,
  onGoToSubject,
  isSubjectUnlocked = false,
  onScriptPublished,
  onEpisodesChange,
  chars = [],
  scenes = [],
  props = [],
  episodes = [],
  onGoToStoryboard,
  onGoToEdit,
  episodeStatuses = {},
}) {
  const [draft, setDraft] = useState({});
  const [isSaving, setIsSaving] = useState(false);
  const [activeTab, setActiveTab] = useState('overview');
  const [voicePickerOpen, setVoicePickerOpen] = useState(false);
  const [narrator, setNarrator] = useState(null);
  const saveTimerRef = useRef(null);
  const editRevision = useRef(null);
  const onProjectUpdateRef = useRef(onProjectUpdate);
  const archived = projectOverview?.project.status === 'archived';
  useEffect(() => { onProjectUpdateRef.current = onProjectUpdate; }, [onProjectUpdate]);

  useEffect(() => {
    if (activeTab !== 'info' || !projectNarratorVoiceRef) return;
    const controller = new AbortController();
    apiGetAudioVoice(projectNarratorVoiceRef, { signal: controller.signal }).then(voice => {
      if (!controller.signal.aborted) setNarrator({ id: voice.voiceRef, name: voice.name });
    }).catch(error => {
      if (!controller.signal.aborted) showToast?.(error.message, 'warning');
    });
    return () => controller.abort();
  }, [activeTab, projectNarratorVoiceRef, showToast]);

  const edit = (key, value) => {
    editRevision.current ??= projectRevision;
    setDraft(previous => ({ ...previous, [key]: value }));
  };

  const persist = useCallback(async (changes, baseRevision) => {
    if (!projectId || archived || !onProjectUpdateRef.current) return false;
    setIsSaving(true);
    try {
      await onProjectUpdateRef.current(changes, baseRevision);
      return true;
    } catch (error) {
      showToast?.(error.message, 'error');
      return false;
    } finally {
      setIsSaving(false);
    }
  }, [archived, projectId, showToast]);

  const saveImmediately = useCallback(async () => {
    clearTimeout(saveTimerRef.current);
    if (!Object.keys(draft).length) return true;
    if (!await persist(draft, editRevision.current)) return false;
    setDraft(current => Object.fromEntries(Object.entries(current).filter(([key, value]) => value !== draft[key])));
    return true;
  }, [draft, persist]);

  useEffect(() => {
    if (!Object.keys(draft).length) {
      editRevision.current = null;
      return;
    }
    saveTimerRef.current = setTimeout(saveImmediately, 800);
    return () => clearTimeout(saveTimerRef.current);
  }, [draft, saveImmediately]);

  const setNarratorVoice = async (voiceRef, label) => {
    if (!await persist({ narratorVoiceRef: voiceRef }, projectRevision)) return false;
    setNarrator(voiceRef ? { id: voiceRef, name: label } : null);
    setVoicePickerOpen(false);
    return true;
  };

  const name = draft.name ?? projectName;
  const description = draft.description ?? projectDescription;
  const ratio = draft.aspectRatio ?? projectRatio;
  const creationMode = draft.creationMode ?? projectCreationType;
  const visualStyle = draft.visualStyle ?? projectStyle;

  if (activeStep === 'script') {
    return (
      <div
        style={{
          flex: '1 1 0%',
          overflow: 'hidden',
          padding: '0px 24px 24px 0px',
          height: '100%',
          minHeight: 0,
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <Suspense fallback={<div style={{ flex: '1 1 0%', minHeight: 0 }} />}>
          <ScriptPage
            projectId={projectId}
            ownerId={ownerId}
            archived={projectOverview?.project.status === 'archived'}
            projectName={projectName}
            projectVisualStyle={projectStyle}
            projectAspectRatio={projectRatio}
            projectCreationType={projectCreationType}
            onGoToSubject={onGoToSubject}
            isSubjectUnlocked={isSubjectUnlocked}
            onScriptPublished={onScriptPublished}
            onEpisodesChange={onEpisodesChange}
          />
        </Suspense>
      </div>
    );
  }

  const style = VISUAL_STYLES[visualStyle];
  const isCustomStyle = visualStyle === 'custom' || visualStyle.startsWith('custom:') || !style;
  const customStyleText = visualStyle.startsWith('custom:') ? '自定义风格' : visualStyle;
  const narratorLabel = narrator?.id === projectNarratorVoiceRef ? narrator.name : '已选择音色';

  return (
    <div style={{ flex: '1 1 0%', minHeight: 0, minWidth: 0, overflow: 'hidden', padding: '0px 24px 24px 0px', height: '100%', boxSizing: 'border-box', display: 'flex' }}>
      <div style={{ borderRadius: '16px', padding: '16px 24px 0px', background: '#161616', border: '1px solid #FFFFFF14', minHeight: 0, minWidth: 0, height: '100%', flex: '1 1 0%', boxSizing: 'border-box', overflow: 'hidden', display: 'flex', flexDirection: 'column', gap: 0 }}>

        {/* 面包屑：返回箭头 + 项目名称 + 分割线 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '20px', alignSelf: 'stretch', paddingBottom: '12px', paddingTop: '6px', borderBottom: '1px solid #FFFFFF14' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: 1 }}>
            <svg width="24" height="24" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"
              style={{ flexShrink: 0, rotate: '90deg', transformOrigin: '50% 50%', cursor: 'pointer' }}
              onClick={async () => { if (await saveImmediately()) onBack?.(); }}>
              <path d="M12 6L8 10L4 6" stroke="#FFFFFF" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span style={{ fontFamily: FONT_MEDIUM, fontWeight: 500, fontSize: '16px', lineHeight: '20px', color: '#FFFFFF' }}>{name || '项目名称'}</span>
          </div>
        </div>

        {/* Tab 分页器 */}
        <Tabs options={TAB_OPTIONS} value={activeTab} onChange={setActiveTab} variant="underline-ghost" gap="24px" />

        {/* 资产概况 Tab */}
        {activeTab === 'overview' && (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '16px', paddingTop: '16px', paddingBottom: '0px', alignSelf: 'stretch', flex: '1 1 0%', minHeight: 0, overflowY: 'auto', overflowX: 'hidden', boxSizing: 'border-box' }}>
            <DramaOverviewMedia overview={projectOverview} />
            <ProjectEpisodes projectId={projectId} episodes={episodes} archived={projectOverview?.project.status === 'archived'}
              onChange={items => { onEpisodesChange?.(items); onScriptPublished?.(items); }} />
            <ScriptProgress episodes={episodes} episodeStatuses={episodeStatuses} onEpisodeClick={onGoToStoryboard} onEditEpisodeClick={onGoToEdit} />
            <SubjectOverviewCard label="角色" type="char" subjects={chars} counts={projectOverview?.subjects.character} onNavigate={isSubjectUnlocked || chars.length > 0 ? () => onGoToSubject?.('char', { fromOverview: true }) : undefined} />
            <SubjectOverviewCard label="场景" type="scene" subjects={scenes} counts={projectOverview?.subjects.scene} onNavigate={isSubjectUnlocked || scenes.length > 0 ? () => onGoToSubject?.('scene', { fromOverview: true }) : undefined} />
            <SubjectOverviewCard label="道具" type="prop" subjects={props} counts={projectOverview?.subjects.prop} emptyLabel="暂无道具" onNavigate={isSubjectUnlocked || props.length > 0 ? () => onGoToSubject?.('prop', { fromOverview: true }) : undefined} />
          </div>
        )}

        {/* 项目信息 Tab */}
        {activeTab === 'info' && (
          // py-5 = 20px，gap-5 = 20px，水平居中，内容宽度 600px (w-150)
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '20px', paddingTop: '20px', paddingBottom: '20px', alignSelf: 'stretch', flex: '1 1 0%', minHeight: 0, minWidth: 0, overflowY: 'auto', overflowX: 'hidden', boxSizing: 'border-box' }}>

            {/* 项目名称 */}
            <div style={{ display: 'flex', gap: '14px', width: '600px', alignItems: 'center' }}>
              <div style={{ width: '56px', flexShrink: 0, fontFamily: FONT, fontSize: '14px', lineHeight: '18px', color: '#FFFFFFB3' }}>项目名称</div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <TextField
                  value={name}
                  readOnly={archived}
                  onChange={event => edit('name', event.target.value)}
                  placeholder="输入项目名称"
                  maxLength={50}
                />
              </div>
            </div>

            {/* 项目描述 */}
            <div style={{ display: 'flex', gap: '14px', width: '600px' }}>
              <div style={{ width: '56px', flexShrink: 0, fontFamily: FONT, fontSize: '14px', lineHeight: '18px', color: '#FFFFFFB3', paddingTop: '9px' }}>项目描述</div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <TextField
                  multiline
                  height="100px"
                  value={description}
                  readOnly={archived}
                  onChange={event => edit('description', event.target.value)}
                  placeholder="简单描述一下这个项目…"
                  maxLength={300}
                />
              </div>
            </div>

            {/* 视觉风格 */}
            <div style={{ display: 'flex', gap: '14px', width: '600px', height: '200px', flexShrink: 0 }}>
              <div style={{ fontFamily: FONT, fontSize: '14px', lineHeight: '18px', color: '#FFFFFFB3', paddingTop: '2px', flexShrink: 0 }}>视觉风格</div>
              {/* 风格卡片 — 只读展示，200×200 */}
              <div
                style={{
                  width: '200px', height: '200px', flexShrink: 0, borderRadius: '6px', overflow: 'hidden', position: 'relative',
                  background: '#2A2A2A',
                  boxSizing: 'border-box',
                }}
              >
                {isCustomStyle ? (
                  <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '10px', padding: '20px 16px', boxSizing: 'border-box' }}>
                    <AdjustIcon />
                    <span style={{ maxWidth: '168px', maxHeight: '96px', overflow: 'hidden', textAlign: 'center', fontFamily: FONT, fontSize: '12px', lineHeight: '18px', color: '#FFFFFF66', wordBreak: 'break-word' }}>
                      {customStyleText}
                    </span>
                  </div>
                ) : style?.coverImg && (
                  <img src={style.coverImg} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                )}
                <div style={{ position: 'absolute', bottom: -1, left: 0, right: 0, height: '104px', padding: '18px 16px 12px', display: 'flex', alignItems: 'flex-end', backgroundImage: 'linear-gradient(in oklab 180deg, oklab(0% 0 0 / 0%) 0%, oklab(0% 0 0) 100%)', borderRadius: '0 0 6px 6px' }}><span style={{ fontFamily: FONT, fontSize: '14px', lineHeight: '16px', color: '#FFFFFF' }}>{isCustomStyle ? '自定义风格' : style?.label ?? visualStyle}</span></div>
              </div>
              <ProjectVisualStyles value={visualStyle} disabled={archived} onApply={value => edit('visualStyle', value)} />
            </div>

            {/* 画面比例 */}
            <div style={{ display: 'flex', gap: '14px', width: '600px', alignItems: 'center' }}>
              <div style={{ fontFamily: FONT, fontSize: '14px', lineHeight: '18px', color: '#FFFFFFB3', flexShrink: 0 }}>画面比例</div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <OptionTabs
                  layout="flex"
                  showRatioIcon
                  value={ratio}
                  onChange={archived ? undefined : value => edit('aspectRatio', value)}
                  options={[
                    { value: '16:9', label: '16:9' },
                    { value: '9:16', label: '9:16' },
                    { value: '1:1', label: '1:1' },
                  ]}
                />
              </div>
            </div>

            {/* 创作类型 */}
            <div style={{ display: 'flex', gap: '14px', width: '600px', alignItems: 'center' }}>
              <div style={{ fontFamily: FONT, fontSize: '14px', lineHeight: '18px', color: '#FFFFFFB3', flexShrink: 0 }}>创作类型</div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <OptionTabs
                  layout="flex"
                  value={creationMode}
                  onChange={archived ? undefined : value => edit('creationMode', value)}
                  options={[
                    { value: 'dialogue', label: '剧情对白' },
                    { value: 'narration', label: '旁白解说' },
                  ]}
                />
              </div>
            </div>

            <div className="flex w-[600px] items-center gap-[14px]">
              <span>全局旁白</span>
              <Button size="small" variant="secondary" disabled={isSaving || archived} onClick={() => setVoicePickerOpen(true)}>
                {projectNarratorVoiceRef ? narratorLabel : '选择旁白音色'}
              </Button>
              {projectNarratorVoiceRef && <Button size="small" variant="secondary" disabled={isSaving || archived}
                onClick={() => setNarratorVoice(null, null)}>解绑旁白</Button>}
            </div>

            {/* 项目封面 */}
            <div style={{ display: 'flex', gap: '14px', width: '600px' }}>
              <div style={{ fontFamily: FONT, fontSize: '14px', lineHeight: '18px', color: '#FFFFFFB3', flexShrink: 0, paddingTop: '2px' }}>项目封面</div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <CoverUpload coverUrl={projectCoverUrl} onUpload={assetId => edit('coverAssetId', assetId)} isSaving={isSaving || archived} showToast={showToast} />
              </div>
            </div>

          </div>
        )}

      </div>
      {voicePickerOpen && <DubbingVoiceModal open currentVoice={projectNarratorVoiceRef}
        onClose={() => setVoicePickerOpen(false)} onConfirm={setNarratorVoice}
        showToast={(type, message) => showToast?.(message, type)} /> }
    </div>
  );
}
