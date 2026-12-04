/**
 * @file BatchGenerateModal.jsx
 * @structure-index
 *   生成方式与局部展示  L22–L76
 *   模型、尺寸和可选主体  L78–L95
 *   关闭和提交  L97–L107
 *   批量生成弹窗与定稿筛选  L109–L215
 *
 * 更新记录
 *   2026-12-04  批量生图接受有效默认或手选，缺模型时保留选择并暂停提交。
 */
import { useState, useEffect } from 'react';
import Checkbox from './Checkbox';
import ModelReadStatus from './feedback/ModelReadStatus';
import { Select } from './ui';

const FONT = "'AlibabaPuHuiTi_2_55_Regular','Alibaba_PuHuiTi_2.0',system-ui,sans-serif";
const FONT_MEDIUM = "'AlibabaPuHuiTi_2_65_Medium','Alibaba_PuHuiTi_2.0',system-ui,sans-serif";
const ACCENT_BUTTON_GRADIENT =
  'linear-gradient(in oklab 107.50999999999999deg, oklab(84.6% -0.114 0.031 / 30%) 8.14%, oklab(84.6% -0.114 0.031 / 0%) 54.48%)';

const GENERATION_MODES = [
  { label: '多视图', value: 'three_view' },
  { label: '主视图', value: 'single' },
];

function CloseIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" className="shrink-0">
      <path d="M2.667 2.667L13.333 13.333" stroke="#FFFFFF" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M2.667 13.333L13.333 2.667" stroke="#FFFFFF" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function RadioGroup({ label, value, options, onChange }) {
  return (
    <div className="flex flex-col gap-[8px] self-stretch">
      <div className="text-sm/[18px] text-[#FFFFFF99]" style={{ fontFamily: FONT }}>
        {label}
      </div>
      <div className="flex gap-[24px] self-stretch items-center">
        {options.map((opt) => {
          const checked = opt.value === value;
          return (
            <button
              key={opt.value}
              type="button"
              onClick={() => onChange(opt.value)}
              className="flex items-center gap-[8px] p-0 bg-transparent border-0 cursor-pointer"
            >
              <div className="shrink-0 relative w-[16px] h-[16px]">
                <div
                  className="rounded-full border border-solid outline outline-1 outline-[#00000080] w-[16px] h-[16px] transition-colors"
                  style={{ backgroundColor: checked ? '#2DC3E1' : '#090909', borderColor: '#FFFFFF33' }}
                />
                {checked && (
                  <div
                    className="absolute rounded-full bg-[#0A0A0A] w-[6px] h-[6px]"
                    style={{ left: '50%', top: '50%', translate: '-50% -50%' }}
                  />
                )}
              </div>
              <span
                className="text-sm/[18px] transition-colors"
                style={{ fontFamily: FONT, color: checked ? '#FFFFFF' : '#FFFFFF99' }}
              >
                {opt.label}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default function BatchGenerateModal({
  onClose, onConfirm, generating = false, activeTab = 'char', models, modelsLoading, modelsError, retryModels,
  subjects, unavailable, limit,
}) {
  const [modelChoice, setModelChoice] = useState('');
  const [sizeChoice, setSizeChoice] = useState('');
  const [mode, setMode] = useState('three_view');
  const [onlyWithoutPrimary, setOnlyWithoutPrimary] = useState(true);
  const [selection, setSelection] = useState(null);
  const model = models.find(item => item.value === modelChoice) ?? models.find(item => item.isDefault) ?? null;
  const sizes = model?.resolutions ?? [];
  const defaultSize = sizes.includes(model?.defaultResolution) ? model.defaultResolution : sizes[0];
  const resolution = sizes.includes(sizeChoice) ? sizeChoice : defaultSize;
  const eligible = subjects.filter(item => !unavailable[item.id] && (!onlyWithoutPrimary || item.primaryCandidateId === null));
  const subjectIds = selection === null
    ? (eligible.length <= limit ? eligible.map(item => item.id) : [])
    : eligible.filter(item => selection.includes(item.id)).map(item => item.id);
  const canSubmit = !generating && !modelsLoading && Boolean(model && subjectIds.length);

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === 'Escape' && !generating) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, generating]);

  const handleConfirm = async () => {
    if (canSubmit) await onConfirm({ model, resolution, mode, subjectIds, onlyWithoutPrimary });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#00000066] backdrop-blur-[4px]"
      onClick={onClose}
    >
      <div
        className="[font-synthesis:none] flex flex-col items-start antialiased text-xs/4 w-[400px] rounded-2xl"
        style={{ boxShadow: '0px 8px 32px rgba(0,0,0,0.6)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center gap-[16px] justify-between w-full py-[16px] bg-[#161616] rounded-t-2xl px-[24px]">
          <div className="flex-1 text-base/5 font-medium text-white" style={{ fontFamily: FONT_MEDIUM }}>
            批量生成
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex items-center justify-center transition-opacity hover:opacity-70 active:opacity-40"
            aria-label="关闭"
          >
            <CloseIcon />
          </button>
        </div>

        {/* Body */}
        <div className="flex flex-col items-start gap-[16px] py-[8px] w-full px-[24px] bg-[#161616]">
          <ModelReadStatus loading={modelsLoading} error={modelsError} empty={!models.length} onRetry={retryModels} />
          <Select
            label="选择模型"
            width="100%"
            value={model?.value ?? ''}
            displayValue={model?.label ?? '请选择图片模型'}
            options={models}
            loading={modelsLoading}
            loadingText="加载模型中…"
            selectedOptionColor="#FFFFFF"
            selectedOptionBackground="rgba(255,255,255,0.08)"
            optionHoverBackground="rgba(255,255,255,0.05)"
            menuMaxHeight="240px"
            openBoxShadow="0px 0px 10px rgba(45,195,225,0.3)"
            openMixBlendMode="lighten"
            onChange={setModelChoice}
          />
          {sizes.length > 0 && <Select
            label="尺寸"
            width="100%"
            value={resolution}
            options={sizes}
            selectedOptionColor="#FFFFFF"
            selectedOptionBackground="rgba(255,255,255,0.08)"
            optionHoverBackground="rgba(255,255,255,0.05)"
            menuMaxHeight="240px"
            openBoxShadow="0px 0px 10px rgba(45,195,225,0.3)"
            openMixBlendMode="lighten"
            onChange={setSizeChoice}
          />}
          <RadioGroup label="生成方式" value={mode} options={GENERATION_MODES} onChange={setMode} />
          <div className="w-full space-y-[8px] text-sm text-[#FFFFFFCC]">
            <p>{eligible.length ? `已选 ${subjectIds.length} 个主体，每次最多 ${limit} 个` : '暂无可批量生成的主体'}</p>
            <div className="max-h-[168px] space-y-[8px] overflow-auto">
              {eligible.map(item => {
                const checked = subjectIds.includes(item.id);
                return <div key={item.id} className="flex items-center gap-[8px]">
                  <Checkbox aria-label={item.name} checked={checked} disabled={!checked && subjectIds.length === limit}
                    onChange={() => setSelection(checked ? subjectIds.filter(id => id !== item.id) : [...subjectIds, item.id])} />
                  <span>{item.name}</span>
                </div>;
              })}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center gap-[16px] justify-between w-full bg-[#161616] py-[16px] px-[24px] rounded-b-2xl">
          <div className="flex items-center gap-[4px] select-none">
            <Checkbox aria-label="仅生成未定稿主体" checked={onlyWithoutPrimary} onChange={() => setOnlyWithoutPrimary(value => !value)} />
            <span className="text-sm/[18px] text-[#FFFFFFCC]" style={{ fontFamily: FONT }}>
              {activeTab === 'scene' ? '仅生成未定稿场景' : activeTab === 'prop' ? '仅生成未定稿道具' : '仅生成未定稿角色'}
            </span>
          </div>
          <div className="flex items-center gap-[16px]">
          <button
            type="button"
            onClick={onClose}
            className="flex items-center h-[36px] shrink-0 rounded-lg px-[16px] gap-[4px] bg-[#161616] border border-solid border-[#FFFFFF0D] outline outline-1 outline-[#00000080] transition-colors hover:bg-[#1D1E1E] active:bg-[#111111]"
            style={{ boxShadow: '#00000066 3px 3px 8px' }}
          >
            <span className="text-sm/[18px] text-[#FFFFFF99]" style={{ fontFamily: FONT }}>取消</span>
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={!canSubmit}
            className="flex items-center h-[36px] shrink-0 rounded-lg px-[16px] gap-[4px] bg-[#2DC3E1] bg-origin-border border border-solid border-[#FFFFFF33] outline outline-1 outline-[#00000080] transition-colors hover:bg-[#53D3ED] active:bg-[#139EBA] disabled:opacity-50 disabled:cursor-not-allowed"
            style={{ backgroundImage: ACCENT_BUTTON_GRADIENT }}
          >
            <span className="text-sm/[18px] font-medium text-[#090909]" style={{ fontFamily: FONT_MEDIUM }}>
              {generating ? '生成中…' : '开始生成'}
            </span>
          </button>
          </div>
        </div>
      </div>
    </div>
  );
}
