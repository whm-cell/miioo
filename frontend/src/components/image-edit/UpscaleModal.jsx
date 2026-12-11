import { useRef, useState } from 'react';
import ImageEditChrome from './ImageEditChrome';
import { QualityOption, UpscaleFooter } from './UpscaleControls';
import { showGlobalToast } from '../../stores/toastStore';
import useImageEditSubmission from '../../hooks/useImageEditSubmission';
import { SMART_UPSCALE_SIZES } from '../../utils/MediaEditPolicy';
import './Upscale.css';
import ImageEditComparison, { ComparisonImage } from './ImageEditComparison';

export default function UpscaleModal({ card, onSave, onClose, onComplete = onClose, supportedSizes = SMART_UPSCALE_SIZES, sceneSource }) {
  const [qualityChoice, setQualityChoice] = useState();
  const sourceImage = useRef(null);
  const { busy, submit: generate, comparison } = useImageEditSubmission({ card, onSave, onComplete, keepOpen: true });
  const [view, setView] = useState({ zoom: 1, x: 0, y: 0 });
  const sourceUrl = card?.originalUrl || card?.original_url || card?.download_url || card?.downloadUrl
    || card?.fileUrl || card?.file_url || card?.imageUrl;
  const sizes = supportedSizes.filter(size => SMART_UPSCALE_SIZES.includes(size));
  const quality = sizes.includes(qualityChoice) ? qualityChoice : sizes[0];

  async function submit() {
    if (comparison.retrySave) { await generate(); return; }
    if (!sourceUrl) {
      showGlobalToast('未找到可用原图，请关闭后重试', 'error');
      return;
    }
    if (!quality) return;
    const sourceSize = sourceImage.current?.url === sourceUrl
      ? sourceImage.current.size : { width: card?.width, height: card?.height };
    try {
      await generate({
        mode: 'upscale',
        target_resolution: quality,
        sourceSize,
      });
    } catch (error) {
      showGlobalToast(error.message || '智能超清参数准备失败，请重试', 'error');
    }
  }

  return <ImageEditChrome
    title="智能超清"
    sceneSource={sceneSource}
    onClose={onClose}
    busy={busy}
    allowCloseWhileBusy
    baseWidth={1200}
    baseHeight={900}
    footer={<UpscaleFooter onClose={onClose} onSubmit={submit} disabled={busy || (!comparison.retrySave && (!sourceUrl || !quality))} label={comparison.retrySave ? comparison.retryLabel : 'AI生成'} closeLabel="关闭" />}
  >
    <div className="upscale-body">
      <ImageEditComparison comparison={comparison} busy={busy} onRetry={() => generate()} view={view} onViewChange={setView}>
        <ComparisonImage key={sourceUrl} src={sourceUrl} alt="智能超清原图" view={view} onViewChange={setView} onLoad={({ currentTarget }) => {
          sourceImage.current = { url: sourceUrl, size: { width: currentTarget.naturalWidth, height: currentTarget.naturalHeight } };
        }} />
      </ImageEditComparison>
      <div className="upscale-toolbar" inert={busy}>
        <span className="upscale-current-quality">当前画质：1K</span>
        <div className="upscale-quality-options" role="group" aria-label="选择输出画质">
          {sizes.map((value) => <QualityOption key={value} value={value} selected={quality === value} onClick={setQualityChoice} />)}
        </div>
      </div>
    </div>
  </ImageEditChrome>;
}
