import { useEffect, useRef } from 'react';
import PropertySlider from './PropertySlider';
import { Button } from '../ui';
import { useCompositionEditorStore } from '../../stores/compositionEditorStore';
import { containTransform, canvasRatio, scaleVisualTransform, visualScalePercent } from '../../utils/CompositionTransform';

const fitButtonStyle = { fontFamily: "AlibabaPuHuiTi_2_55_Regular, 'Alibaba_PuHuiTi_2.0', system-ui, sans-serif", outline: '1px solid var(--color-stroke-outline)', paddingTop: '8px', paddingBottom: '8px', alignSelf: 'auto', height: 'auto' };

/** 尺寸调整复用属性滑杆；一次手势对应一次构图撤销。 */
export default function VisualSizeControl({ segment }) {
  const sourceRatio = useCompositionEditorStore(s => s.sourceRatios[segment.id]);
  const aspectRatio = useCompositionEditorStore(s => s.aspectRatio);
  const locked = useCompositionEditorStore(s => s.trackSettings[segment.track || 'V1']?.locked);
  const canvasId = useCompositionEditorStore(s => s.canvasId);
  const beforeRef = useRef(null);
  const outputRatio = canvasRatio(aspectRatio);
  const disabled = !sourceRatio || locked;
  const percent = visualScalePercent(segment.visualTransform, sourceRatio, outputRatio);
  // 裁切铺满可能超出手动构图的边长上限，中间倍率无法保存。
  const fixedCover = canvasId && segment.visualTransform?.mode === 'cover' && percent > 100;
  const begin = () => {
    if (!beforeRef.current) beforeRef.current = useCompositionEditorStore.getState();
  };
  const preview = (percent) => {
    if (disabled || fixedCover) return;
    begin();
    const original = beforeRef.current.segments.find(s => s.id === segment.id);
    const next = scaleVisualTransform(original.visualTransform, sourceRatio, outputRatio, percent);
    if (next) useCompositionEditorStore.getState().previewTransform(segment.id, next);
  };
  const finish = (cancel = false) => {
    if (!beforeRef.current) return;
    useCompositionEditorStore.getState().commitTransform(beforeRef.current, cancel);
    beforeRef.current = null;
  };
  useEffect(() => () => {
    if (beforeRef.current) useCompositionEditorStore.getState().commitTransform(beforeRef.current);
  }, []);
  const max = canvasId && segment.visualTransform?.mode === 'manual'
    ? Math.min(200, percent / Math.max(segment.visualTransform.width, segment.visualTransform.height))
    : canvasId ? Math.max(100, percent) : 200;
  return <div className="flex flex-col gap-[8px]">
    <PropertySlider label="尺寸调整" min={1} max={max} middleValue={100} step={1} precision={0} unit="%"
      hint={fixedCover ? '裁切铺满时尺寸固定，恢复默认后可调整' : undefined}
      value={percent} disabled={disabled || fixedCover} onChange={preview} onCommit={value => { preview(value); finish(); }}
      sliderProps={{ onPointerDown: event => { begin(); event.currentTarget.setPointerCapture(event.pointerId); },
        onPointerUp: () => finish(), onPointerCancel: () => finish(true), onLostPointerCapture: () => finish(),
        onKeyUp: () => finish(), onBlur: () => finish() }} />
    <div className="mt-[8px] flex gap-[8px] w-full">
      <Button className="flex-1 min-w-0" variant="secondary" size="small" style={fitButtonStyle} disabled={disabled} onClick={() => useCompositionEditorStore.getState().fitVisualAxis(segment.id, 'width')}>宽度铺满</Button>
      <Button className="flex-1 min-w-0" variant="secondary" size="small" style={fitButtonStyle} disabled={disabled} onClick={() => useCompositionEditorStore.getState().fitVisualAxis(segment.id, 'height')}>高度铺满</Button>
      <Button className="flex-1 min-w-0" variant="secondary" size="small" style={fitButtonStyle} disabled={locked} onClick={() => useCompositionEditorStore.getState().updateSegment(segment.id, { visualTransform: containTransform() })}>恢复默认</Button>
    </div>
  </div>;
}
