/**
 * @file BatchGenerateModal.jsx
 * @structure-index
 *
 * ─── 常量与局部组件 ─────────────────────────────────────────────────
 *   GENERATION_MODES  批量生成方式；模型仅采用服务器可用目录
 *   CloseIcon                         弹窗关闭图标
 *   RadioGroup                        生成方式单选组
 *   BatchGenerateModal                模型、比例、分辨率和批量生成参数编排
 *
 * ─── 状态与数据流 ───────────────────────────────────────────────────
 *   modelList / modelsLoading         模型能力请求及加载状态
 *   model / ratio / resolution        当前模型和生成选项
 *   mode / onlyUndrafted              生成方式及未定稿筛选状态
 *   ratioOptions / resolutionOptions  按模型能力派生的选择项
 *
 * ─── 副作用与业务回调 ───────────────────────────────────────────────
 *   模型列表请求                     打开弹窗时读取 image 模型能力
 *   弹窗重置                         打开弹窗时按目录和参数模式恢复合法选项
 *   ESC 关闭                         弹窗打开时监听 Escape
 *   changeParams                     以当前有效选项为起点切换模型、分辨率和比例
 *   handleConfirm                    保持批量生成确认参数结构不变
 *
 * ─── 更新记录 ───────────────────────────────────────────────────────
 *   2026-09-08  增加单图参数模式，复用参数选择及样式，不提供批量选项
 *   2026-07-15  复用 components/ui/Select，移除批量生成弹窗内重复选择器
 *   2026-07-22  批量生成弹窗内模型、比例和分辨率选择器改为填满父级宽度
 *   2026-07-22  批量生成角色弹窗的多视图生成方式调整为首位
 *   2026-07-22  批量生成角色弹窗默认生成方式改为多视图
 *   2026-07-22  批量生成进行中允许通过关闭和取消按钮退出弹窗
 *   2026-07-23  批量生成弹窗默认选中“仅生成未定稿”
 *   2026-08-07  批量生成弹窗默认画面比例改为 16:9，不再继承项目画幅

 * 2026-10-23：模型目录仅采用服务器可用项，失败/空目录暂停提交并保留草稿。
 * 当前定义定位：CloseIcon L57；RadioGroup L66；BatchGenerateModal L108。
 *   2026-12-19  主体页按当前未定稿筛选项判断与进行中任务的交集，其他调用沿用 generating。
 *   2026-12-19  分辨率和画面比例由目录派生，参数模式严格校验，普通生成省略不支持的选项。
 */
import { useState, useEffect, useMemo, useCallback } from 'react';
// 模型能力直接从后端 capabilities 获取
import { useAvailableModels } from '../hooks/useAvailableModels';
import ModelReadStatus from './feedback/ModelReadStatus';
import { normalizeSubjectImageModels } from './subject/SubjectModelAdapter';
import { Select } from './ui';
import { subjectImageSelection } from '../api/SubjectGeneration';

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
                  className="rounded-full border border-solid outline outline-[1px] outline-[#00000080] w-[16px] h-[16px] transition-colors"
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

export default function BatchGenerateModal({ open, onClose, onConfirm, generating: submitting = false, isSelectionBusy, activeTab = 'char', parametersOnly = false, availableModels, initialParams }) {
  // ── 从后端拉取模型列表，与本地能力表合并 ──────────────────────
  const { models, loading, error: modelsError, retry: retryModels } = useAvailableModels('image', open && !availableModels);
  const modelList = useMemo(() => availableModels || normalizeSubjectImageModels(models), [availableModels, models]);
  const modelsLoading = !availableModels && loading;

  const [selection, setSelection] = useState({});
  const [mode, setMode] = useState('three_view');
  const [onlyUndrafted, setOnlyUndrafted] = useState(true);
  const generating = submitting || (open && isSelectionBusy?.(onlyUndrafted));

  const { currentModel: selected, model, ratio, resolution, parameterError,
    availableResolutions: resolutionOptions, availableRatios: ratioOptions,
  } = subjectImageSelection(modelList, selection, parametersOnly);
  const disabled = generating || modelsLoading || !!modelsError || !model || !!parameterError;

  const changeParams = change => setSelection({ model, ratio, resolution, ...change });
  const resetForm = useCallback(() => {
    setSelection(parametersOnly && initialParams ? initialParams : {});
    setMode('three_view');
    setOnlyUndrafted(true);
  }, [parametersOnly, initialParams]);

  useEffect(() => {
    if (!open) return;
    // 仅在打开或切换参数来源时重置，目录更新由当前选择派生。
    // eslint-disable-next-line react-hooks/set-state-in-effect
    resetForm();
  }, [open, resetForm]);

  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && !generating) onClose?.();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose, generating]);

  if (!open) return null;

  const handleConfirm = async () => {
    if (disabled) return;
    await onConfirm?.(parametersOnly ? { model, ratio, resolution } : { model, ratio, resolution, mode, only_undrafted: onlyUndrafted });
    // onClose 由父组件在成功后自行调用，避免异步请求未完成就关闭弹窗
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#00000066] backdrop-blur-[4px]"
      style={parametersOnly ? { zIndex: 1200 } : undefined}
      onClick={onClose}
    >
      <div
        className="[font-synthesis:none] flex flex-col items-start antialiased text-xs/4 w-[400px] rounded-large"
        style={{ boxShadow: '0px 8px 32px rgba(0,0,0,0.6)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center gap-[16px] justify-between w-full py-[16px] bg-[#161616] rounded-t-large px-[24px]">
          <div className="flex-1 text-base/5 font-medium text-white" style={{ fontFamily: FONT_MEDIUM }}>
            {parametersOnly ? '创作参数' : '批量生成'}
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
          <ModelReadStatus loading={modelsLoading} error={modelsError || parameterError} empty={!modelList.length} onRetry={parameterError || availableModels ? undefined : retryModels} />
          <Select
            label="选择模型"
            width="100%"
            value={model}
            displayValue={selected?.label || model}
            options={modelList}
            loading={modelsLoading}
            loadingText="加载模型中…"
            selectedOptionColor="#FFFFFF"
            selectedOptionBackground="rgba(255,255,255,0.08)"
            optionHoverBackground="rgba(255,255,255,0.05)"
            menuMaxHeight="240px"
            openBoxShadow="0px 0px 10px rgba(45,195,225,0.3)"
            openMixBlendMode="lighten"
            onChange={value => changeParams({ model: value })}
          />
          <Select
            label="比例"
            width="100%"
            value={ratio}
            options={ratioOptions}
            selectedOptionColor="#FFFFFF"
            selectedOptionBackground="rgba(255,255,255,0.08)"
            optionHoverBackground="rgba(255,255,255,0.05)"
            menuMaxHeight="240px"
            openBoxShadow="0px 0px 10px rgba(45,195,225,0.3)"
            openMixBlendMode="lighten"
            onChange={value => changeParams({ ratio: value })}
          />
          <Select
            label="分辨率"
            width="100%"
            value={resolution}
            options={resolutionOptions}
            selectedOptionColor="#FFFFFF"
            selectedOptionBackground="rgba(255,255,255,0.08)"
            optionHoverBackground="rgba(255,255,255,0.05)"
            menuMaxHeight="240px"
            openBoxShadow="0px 0px 10px rgba(45,195,225,0.3)"
            openMixBlendMode="lighten"
            onChange={value => changeParams({ resolution: value })}
          />
          {!parametersOnly && activeTab === 'char' && (
            <RadioGroup label="生成方式" value={mode} options={GENERATION_MODES} onChange={setMode} />
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center gap-[16px] justify-between w-full bg-[#161616] py-[16px] px-[24px] rounded-b-large">
          {/* 左侧：仅生成未定稿 checkbox（角色/场景/道具通用） */}
          {!parametersOnly && <label
            onClick={() => setOnlyUndrafted(v => !v)}
            className="flex items-center gap-[4px] cursor-pointer select-none"
          >
            <div className="flex items-center gap-0 p-[2px]">
              <div
                className={
                  "relative rounded-small shrink-0 border border-solid w-[16px] h-[16px] [outline:1px_solid_var(--color-stroke-outline)] outline-offset-0 " +
                  (onlyUndrafted
                    ? "bg-checkbox-bg-active border-checkbox-border-active"
                    : "bg-checkbox-bg-normal border-checkbox-border-normal")
                }
              >
                {onlyUndrafted && (
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none"
                    xmlns="http://www.w3.org/2000/svg"
                    style={{ position: "absolute", left: "50%", top: "50%", translate: "-50% -50%" }}>
                    <path d="M3.333 8L6.667 11.333L13.333 4.667"
                      stroke="#090909" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                )}
              </div>
            </div>
            <span className="text-sm/[18px] text-[#FFFFFFCC]" style={{ fontFamily: FONT }}>
              {activeTab === 'scene' ? '仅生成未定稿场景' : activeTab === 'prop' ? '仅生成未定稿道具' : '仅生成未定稿角色'}
            </span>
          </label>}
          <div className="flex items-center gap-[16px]" style={parametersOnly ? { marginLeft: 'auto' } : undefined}>
          <button
            type="button"
            onClick={onClose}
            className="flex items-center h-[36px] shrink-0 rounded-medium px-[16px] gap-[4px] bg-[#161616] border border-solid border-[#FFFFFF0D] outline outline-[1px] outline-[#00000080] transition-colors hover:bg-[#1D1E1E] active:bg-[#111111]"
            style={{ boxShadow: '#00000066 3px 3px 8px' }}
          >
            <span className="text-sm/[18px] text-[#FFFFFF99]" style={{ fontFamily: FONT }}>取消</span>
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={disabled}
            className="flex items-center h-[36px] shrink-0 rounded-medium px-[16px] gap-[4px] bg-[#2DC3E1] bg-origin-border border border-solid border-[#FFFFFF33] outline outline-[1px] outline-[#00000080] transition-colors hover:bg-[#53D3ED] active:bg-[#139EBA] disabled:opacity-50 disabled:cursor-not-allowed"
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
