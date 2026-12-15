/**
 * @file VideoResultsPanel.jsx
 * @structure-index
 *
 * ─── 组件职责 ───────────────────────────────────────────────
 *   视频上传/结果接线   连接上传卡片和视频结果展示卡
 *   视频结果列表       展示生成/上传的视频并维护列表状态
 *   视频结果操作       暴露查看、定稿和下载事件，不持有页面任务状态
 *
 * ─── 依赖边界 ───────────────────────────────────────────────
 *   通过 props 接收镜头、项目、结果列表、UI 按钮和业务回调；
 *   不读取 GenerateVideoPanel 或 StoryboardPage 的闭包变量；视频直链
 *   下载通过全局下载 Toast/进度反馈承接。
 *
 * ─── 更新记录 ───────────────────────────────────────────────
 *   2026-09-18  下载入口接入全局下载 Toast/进度反馈
 *   2026-12-09  私有直传完成后由页面写队列登记视频候选。
 *   2026-12-15  视频结果按编号渲染，下载和选库保留原件。
 * 当前定义定位：VideoResultsPanel L28；handleVideoDownload L72；handleVideoUpload L77；handleVideoAssetsSelected L91。
 */
import { uploadAssetToCos } from '../../api/assets.js';
import { storyboardAssetMedia } from './StoryboardMediaSources.js';
import { downloadUrlWithFeedback } from '../../utils/downloadFeedback';
import { mergeStoryboardMediaItems } from '../../utils/storyboardMediaDedup';
import VideoResultCard from './VideoResultCard';
import VideoUploadCard from './VideoUploadCard';

export default function VideoResultsPanel({
  projectId,
  generatedVideos = [],
  onSetGeneratedVideos,
  onSettleVideo,
  onShowToast,
  onViewVideo,
  onCandidateMedia,
}) {
  return (
    <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '12px', paddingLeft: '12px', paddingRight: '24px', paddingTop: '8px', paddingBottom: '8px', background: '#161616', height: '100%', boxSizing: 'border-box' }}>
      <VideoUploadCard
        projectId={projectId}
        onUpload={(file) => handleVideoUpload(file, {
          onSetGeneratedVideos,
          onSettleVideo,
          onShowToast,
          onCandidateMedia,
        })}
        onAssetsSelected={(assets) => handleVideoAssetsSelected(assets, onSetGeneratedVideos, onCandidateMedia)}
      />
      {generatedVideos.map((video, index) => (
        <VideoResultCard
          key={video.id || video.assetId || video.asset_id || index}
          videoUrl={video.originalUrl || video.url}
          media={video}
          settled={video.settled}
          onSettledChange={(newSettled) => {
            onSetGeneratedVideos?.((prev) =>
              prev.map((item, itemIndex) => itemIndex === index
                ? { ...item, settled: newSettled }
                : { ...item, settled: newSettled ? false : item.settled })
            );
            if (newSettled && video.url) onSettleVideo?.(video.url);
          }}
          onView={() => onViewVideo?.(video, index)}
          onDownload={handleVideoDownload}
        />
      ))}
    </div>
  );
}

// 下载属于浏览器副作用，仍由业务结果面板统一编排。
async function handleVideoDownload(videoUrl) {
  if (!videoUrl) return;
  await downloadUrlWithFeedback(videoUrl, videoUrl.split('/').pop() || 'video.mp4');
}

async function handleVideoUpload(file, { onSetGeneratedVideos, onSettleVideo, onShowToast, onCandidateMedia }) {
  try {
    if (!onCandidateMedia) throw new Error('当前镜头未连接候选保存');
    const { assetId, status } = await uploadAssetToCos(file);
    if (status !== 'ready' || !assetId) throw new Error('视频尚未完成登记');
    const candidate = await onCandidateMedia({ assetId, media_type: 'video', source: 'local-upload' });
    if (!candidate?.url) return;
    onSetGeneratedVideos?.((prev) => mergeStoryboardMediaItems(prev, [{ ...candidate, settled: candidate.is_finalized }]));
    onSettleVideo?.(candidate.url, null);
  } catch (error) {
    if (error.name !== 'AbortError') onShowToast?.(error.message || '视频上传失败', 'error');
  }
}

function handleVideoAssetsSelected(assets, onSetGeneratedVideos, onCandidateMedia) {
  const newItems = (assets || []).map((asset) => {
    const media = storyboardAssetMedia(asset);
    return media.url ? { ...media, settled: false, id: asset.id || media.assetId, media_type: 'video', source: 'asset-library' } : null;
  }).filter(Boolean);
  onSetGeneratedVideos?.((prev) => mergeStoryboardMediaItems(prev, newItems));
  newItems.forEach((item) => onCandidateMedia?.(item));
}
