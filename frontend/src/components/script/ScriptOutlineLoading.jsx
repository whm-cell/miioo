/**
 * @file ScriptOutlineLoading.jsx
 * @structure-index
 *
 * ─── 组件职责 ───────────────────────────────────────────────────────
 *   阶段文案与骨架区块 L19–L78，剧本编排加载反馈 L80–L97
 *
 * ─── 更新记录 ───────────────────────────────────────────────────────
 *   2026-07-21  新增编排页结构化内容加载态
 *   2026-07-22  调整解析加载态主体分组标题的水平内边距为 0
 *   2026-07-22  移除解析加载态外层内边距和描边
 *   2026-08-03  为解析加载态的表单骨架补齐 12px 外轮廓圆角
 *   2026-09-18  修复骨架表单单元格描边叠加，改为外框加单线分隔
 *   2026-09-28  横向扫光复用公共 ShimmerEffect，骨架布局和呼吸效果不变
 *   2026-12-14  区分分镜表导入、任务恢复与梳理，加载期间不显示占位数量
 */
import { ShimmerEffect } from '../ui';

const SHIMMER_STYLE = `
  @keyframes script-outline-sweep {
    0%, 100% { opacity: .08; }
    50% { opacity: .26; }
  }
`;

const sectionRows = {
  '整体设定': ['视觉风格', '画面比例', '创作类型'],
  '剧本设计': ['故事梗概', '故事背景', '世界观设定', '核心冲突'],
};

const stageLabels = {
  'storyboard-import': '正在上传并导入分镜表…',
  checking: '正在读取剧本任务进度…',
  blueprint: '正在根据分镜表梳理剧本设计与主体…',
  outline: '正在解析剧本…',
};

function SkeletonTable({ labels }) {
  return (
    <div style={{ display: 'flex', width: '100%', flexDirection: 'column', overflow: 'hidden', border: '1px solid #3E3D3D', borderRadius: '12px', boxSizing: 'border-box' }}>
      {labels.map((label, index) => (
        <div key={label} style={{ display: 'flex', minHeight: '48px', borderTop: index === 0 ? 'none' : '1px solid #3E3D3D' }}>
          <div style={{ width: '160px', flexShrink: 0, display: 'flex', alignItems: 'center', padding: '8px 16px', background: '#222222', borderRight: '1px solid #3E3D3D', color: '#FFFFFFCC', fontSize: '14px', lineHeight: '18px' }}>{label}</div>
          <div className="script-outline-skeleton-cell" style={{ position: 'relative', flex: 1, display: 'flex', alignItems: 'center', padding: '12px', overflow: 'hidden', background: '#080808' }}>
            <div style={{ height: '20px', width: '100%', background: 'linear-gradient(270deg, #222222, #454545, #3F3F3F)', animation: 'script-outline-sweep 2.2s ease-in-out infinite' }} />
            <ShimmerEffect />
          </div>
        </div>
      ))}
    </div>
  );
}

function SkeletonSection({ title, labels }) {
  return (
    <section style={{ width: '100%' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '8px 0', color: '#FFFFFF', fontSize: '18px', lineHeight: '22px', fontWeight: 600 }}>
        <span style={{ width: '2px', height: '18px', flexShrink: 0, background: '#FFFFFF' }} />
        {title}
      </div>
      <SkeletonTable labels={labels} />
    </section>
  );
}

function SkeletonSubjectSection() {
  return (
    <section style={{ width: '100%' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '8px 0', color: '#FFFFFF', fontSize: '18px', lineHeight: '22px', fontWeight: 600 }}><span style={{ width: '2px', height: '18px', background: '#FFFFFF' }} />主体</div>
      {['角色', '场景', '道具'].map((label) => (
        <div key={label} style={{ marginBottom: '8px' }}>
          <div style={{ padding: '4px 0', color: '#FFFFFFCC', fontSize: '16px', lineHeight: '20px' }}>{label}</div>
          <SkeletonTable labels={['']} />
        </div>
      ))}
    </section>
  );
}

export default function ScriptOutlineLoading({ stage = 'outline', finalSectionTitle = '分集剧情' }) {
  return (
    <>
      <style>{SHIMMER_STYLE}</style>
      <div style={{ position: 'relative', display: 'flex', width: 'min(960px, 100%)', minHeight: '100%', flexDirection: 'column', gap: '12px', overflow: 'visible', padding: 0, borderRadius: '16px', background: 'var(--color-dark-bg)', color: 'var(--color-text-primary)', boxSizing: 'border-box' }}>
        <div role="status" className="text-text-primary text-[length:var(--font-size-16)] leading-[24px]">{stageLabels[stage]}</div>
        <SkeletonSection title="整体设定" labels={sectionRows['整体设定']} />
        <SkeletonSection title="剧本设计" labels={sectionRows['剧本设计']} />
        <SkeletonSubjectSection />
        <section style={{ width: '100%' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '8px 0', color: 'var(--color-text-primary)', fontSize: '18px', lineHeight: '22px', fontWeight: 600 }}><span style={{ width: '2px', height: '18px', background: 'var(--color-text-primary)' }} />{finalSectionTitle}</div>
          <div style={{ height: '60px', overflow: 'hidden', padding: '12px', border: '1px solid #3E3D3D', borderRadius: '12px', background: '#080808', boxSizing: 'border-box' }}><div style={{ height: '20px', background: 'linear-gradient(270deg, #222222, #454545, #3F3F3F)', animation: 'script-outline-sweep 2.2s ease-in-out infinite' }} /></div>
        </section>
        <ShimmerEffect variant="line" />
      </div>
    </>
  );
}
