import { resolveAssets } from './AssetLibrary.js';
import { assertAuthSessionGeneration, getAuthRequestSignal, getAuthSessionGeneration } from './request.js';

const SAFETY_SECONDS = 30;
const INCOMPLETE_VIDEO_CACHE_MS = 20_000;
let current;

function clearSession() {
  current = undefined;
}

// 同时打开多个项目封面时，迟到的请求只交给原调用者，不写回新项目。
export async function resolveDramaPreviews(projectId, assetIds, signal) {
  signal?.throwIfAborted();
  const generation = getAuthSessionGeneration();
  assertAuthSessionGeneration(generation);
  if (current?.generation !== generation) {
    getAuthRequestSignal().addEventListener('abort', clearSession, { once: true });
  }
  if (current?.projectId !== projectId || current.generation !== generation) {
    current = { projectId, generation, entries: new Map() };
  }
  const { entries } = current;
  const started = Date.now();
  const ids = [...new Set(assetIds)];
  const missing = ids.filter(id => {
    const entry = entries.get(id);
    return !entry?.pending && !(entry?.cacheUntil > started);
  });
  if (missing.length) {
    // 合签归会话所有。某张卡卸载不能打断其他卡正在等的同一笔签名。
    const pending = resolveAssets({ assetIds: missing, dramaProjectId: projectId }).then(({ assets }) => {
      assertAuthSessionGeneration(generation);
      const results = new Map();
      for (const asset of assets) {
        if (!asset.available) continue;
        results.set(asset.assetId, asset);
        const expiresAt = started + asset.expiresIn * 1000;
        const safeUntil = expiresAt - SAFETY_SECONDS * 1000;
        // 缺少派生时缩短复用窗口，下一次自然读取再检查，签名寿命不变。
        const incompleteVideo = asset.contentType?.startsWith('video/') && (!asset.posterUrl || !asset.previewVideoUrl);
        const cacheUntil = incompleteVideo ? Math.min(safeUntil, started + INCOMPLETE_VIDEO_CACHE_MS) : safeUntil;
        if (cacheUntil > started) entries.set(asset.assetId, { asset, expiresAt, cacheUntil });
      }
      return results;
    }).finally(() => {
      for (const id of missing) if (entries.get(id)?.pending === pending) entries.delete(id);
    });
    for (const id of missing) entries.set(id, { pending });
  }
  const pairs = await Promise.all(ids.map(async id => {
    const entry = entries.get(id);
    if (entry.pending) return [id, (await entry.pending).get(id)];
    // 下游剪辑预览会据此计算自己的截止时间，命中不能延长有效期。
    return [id, { ...entry.asset, expiresIn: Math.floor((entry.expiresAt - started) / 1000) }];
  }));
  signal?.throwIfAborted();
  assertAuthSessionGeneration(generation);
  return new Map(pairs.filter(([, asset]) => asset));
}
