import { getDramaMedia } from './project';
import { resolveAssets } from './AssetLibrary';
import { readWorkbenchAsset } from './WorkbenchUpload';
import { assertAuthSessionGeneration, getAuthSessionGeneration } from './request';

// 在取得签名的请求上计时。命中不续期，未给期限的直传回执只供本轮消费。
export function signedCompositionVideo(asset, startedAt, scope) {
  return {
    scope,
    expiresAt: asset.expiresIn > 0 ? startedAt + asset.expiresIn * 1000 : 0,
    originalUrl: asset.originalUrl,
    downloadUrl: asset.downloadUrl,
    previewVideoUrl: asset.previewVideoUrl,
    thumbnailUrl: asset.thumbnailUrl,
    posterUrl: asset.posterUrl,
    ratio: asset.width > 0 && asset.height > 0 ? { num: asset.width, den: asset.height } : null,
  };
}

async function resolveVideo(projectId, assetId, signal, scope, onUnavailable) {
  const startedAt = Date.now();
  let asset = (await getDramaMedia(projectId, [assetId], { signal })).get(assetId);
  let origin = 'project';
  // 已有项目持有的素材失效后不能通过其他入口找回旧地址。未保存选材、直传保留原有读取路径。
  if (!asset && (!scope || scope === 'library')) {
    origin = 'library';
    asset = (await resolveAssets({ assetIds: [assetId], signal })).assets.find(item => item.assetId === assetId && item.available);
  }
  if (!asset && (!scope || scope === 'upload')) {
    const uploaded = await readWorkbenchAsset(assetId, { signal });
    if (uploaded.assetId === assetId && uploaded.status === 'ready') {
      origin = 'upload';
      asset = { contentType: uploaded.contentType, originalUrl: uploaded.playbackUrl, downloadUrl: uploaded.downloadUrl };
    }
  }
  signal?.throwIfAborted();
  if (!asset?.contentType?.startsWith('video/')) {
    onUnavailable?.(assetId);
    throw new Error('预览视频暂不可用');
  }
  const video = signedCompositionVideo(asset, startedAt, origin);
  if (!video.originalUrl && !video.downloadUrl) throw new Error('预览视频地址不可用');
  if (video.expiresAt && video.expiresAt <= Date.now()) throw new Error('预览视频地址已过期');
  return video;
}

// 一次打开工程只持有一组地址。共享解析属于素材，单个播放器离开不取消其他消费者的请求。
export function createCompositionVideoSources(projectId, assets, onUnavailable) {
  const generation = getAuthSessionGeneration();
  const entries = new Map();
  const lifetime = new AbortController();

  function add(items) {
    lifetime.signal.throwIfAborted();
    assertAuthSessionGeneration(generation);
    for (const { id, videoSource } of items) {
      if (videoSource && !entries.has(id)) entries.set(id, { scope: videoSource.scope, video: videoSource });
    }
  }
  add(assets);

  function remove(id) {
    entries.get(id)?.controller?.abort();
    entries.delete(id);
  }

  async function read(id) {
    lifetime.signal.throwIfAborted();
    assertAuthSessionGeneration(generation);
    const entry = entries.get(id);
    if (entry?.pending) return entry.pending;
    if (entry?.video?.expiresAt > Date.now()) return entry.video;

    const controller = new AbortController();
    const scope = entry?.scope;
    const pending = resolveVideo(projectId, id, controller.signal, scope, onUnavailable).then(video => {
      controller.signal.throwIfAborted();
      assertAuthSessionGeneration(generation);
      entries.set(id, { scope: video.scope, video: video.expiresAt ? video : null });
      return video;
    }).finally(() => {
      if (entries.get(id)?.controller === controller) entries.set(id, { scope });
    });
    entries.set(id, { scope, pending, controller });
    return pending;
  }

  return {
    projectId, generation, add, read, remove,
    expire(id, url) {
      const entry = entries.get(id);
      if (entry?.video && [entry.video.originalUrl, entry.video.downloadUrl, entry.video.previewVideoUrl].includes(url)) {
        entries.set(id, { scope: entry.scope });
      }
    },
    dispose() {
      lifetime.abort();
      for (const id of entries.keys()) remove(id);
    },
  };
}

export async function apiCompositionPreview(projectId, assetId, { signal, quality, sources } = {}) {
  if (sources && sources.projectId !== projectId) throw new DOMException('工程已切换', 'AbortError');
  const video = sources ? await sources.read(assetId) : await resolveVideo(projectId, assetId, signal);
  signal?.throwIfAborted();
  const original = video.originalUrl || video.downloadUrl;
  const url = quality === 'original' ? original : video.previewVideoUrl || original;
  return { url, ratio: video.ratio };
}
