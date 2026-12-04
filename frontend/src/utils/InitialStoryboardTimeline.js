import { containTransform } from './CompositionTransform';
import { getFinalizedStoryboardMedia, resolveFinalizedStoryboardAssets } from './FinalizedStoryboardAssets';

export function buildInitialStoryboardTimeline(assets) {
  let start = 0;
  return assets.flatMap((asset) => {
    const duration = Number(asset.duration);
    if (asset.asset_type !== 'video' || !asset.id || !asset.file_url
      || !Number.isFinite(duration) || duration < 0.5 || duration > 3600) return [];
    const segment = { type: 'video', clip_id: asset.id, track: 'V1', start, duration, offset: 0, speed: 1, has_audio: true, visual_transform: containTransform() };
    start = Math.round((start + duration) * 1000000) / 1000000;
    return [segment];
  });
}

export async function prepareInitialStoryboardTimeline(projectId, episodeId) {
  const finalized = (await getFinalizedStoryboardMedia(projectId, episodeId))
    .filter(({ media }) => (media.mediaType ?? media.media_type) === 'video');
  const { assets } = resolveFinalizedStoryboardAssets(finalized);
  const timeline = buildInitialStoryboardTimeline(assets);
  return { timeline, skipped: finalized.length - timeline.length };
}
