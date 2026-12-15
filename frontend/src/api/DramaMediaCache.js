import { resolveAssets } from './AssetLibrary.js';
import { assertAuthSessionGeneration, getAuthRequestSignal, getAuthSessionGeneration } from './request.js';

const SAFETY_SECONDS = 30;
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
    return !entry?.pending && !(entry?.expiresAt > started + SAFETY_SECONDS * 1000);
  });
  if (missing.length) {
    // 合签归会话所有。某张卡卸载不能打断其他卡正在等的同一笔签名。
    const pending = resolveAssets({ assetIds: missing, dramaProjectId: projectId }).then(({ assets }) => {
      assertAuthSessionGeneration(generation);
      const results = new Map();
      for (const asset of assets) {
        if (!asset.available) continue;
        results.set(asset.assetId, asset);
        // 视频原片可能比两档派生先就绪，不能把过渡态当作完整预览复用十分钟。
        const deriving = asset.contentType?.startsWith('video/') && (!asset.posterUrl || !asset.previewVideoUrl);
        if (!deriving && asset.expiresIn > SAFETY_SECONDS)
          entries.set(asset.assetId, { asset, expiresAt: started + asset.expiresIn * 1000 });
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
