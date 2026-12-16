import ImageFormatPlaceholder from '../ImageFormatPlaceholder';
import AsyncImagePreview from '../AsyncImagePreview';
import RecoverableVideoPreview from '../creation/RecoverableVideoPreview';
import { normalizeImageUrl } from '../../utils/imageUrl';
import { storyboardPreviewSources } from './StoryboardMediaSources.js';
import StoryboardVideoViewport from './StoryboardVideoViewport';

export default function StoryboardMediaPreview({ media, alt = '', style, className, hovered = false, retryOnError = false, timeoutMs = null }) {
  const { video, original, cover, previewVideo, placeholder } = storyboardPreviewSources(media);
  if (placeholder && !cover) return <ImageFormatPlaceholder label={placeholder} />;
  const objectFit = style?.objectFit || 'cover';
  return <div className={className} style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden', ...style }}>
    {video && !cover
      ? <StoryboardVideoViewport key={media.assetId || media.asset_id || media.id}>
          <RecoverableVideoPreview src={normalizeImageUrl(previewVideo || original)} hovered={hovered && Boolean(previewVideo)}
            objectFit={objectFit} timeoutMs={timeoutMs} showRetry={retryOnError} />
        </StoryboardVideoViewport>
      : <AsyncImagePreview retryOnError={retryOnError} showRetry={retryOnError} timeoutMs={timeoutMs} visual plain
          src={normalizeImageUrl(cover)} fallbackSrc={!video ? normalizeImageUrl(original) : undefined} alt={alt} imageStyle={{ objectFit }} />}
  </div>;
}
