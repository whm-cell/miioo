import { useEffect, useState } from 'react';
import { getDramaMedia } from '../api/project.js';

export function useDramaSnapshotReferences(projectId, references) {
  const [resolved, setResolved] = useState(null);

  useEffect(() => {
    if (!projectId || !Array.isArray(references) || references.length === 0) return;

    const controller = new AbortController();
    const { signal } = controller;
    const assetIds = references.map(ref => ref.assetId);
    getDramaMedia(projectId, assetIds, { signal, reuse: true }).then(assets => {
      if (signal.aborted) return;
      const images = references.flatMap(({ assetId, role, name }) => {
        const asset = assets.get(assetId);
        if (!asset) return [];
        const { thumbnailUrl, originalUrl } = asset;
        return [{ assetId, role, name, url: thumbnailUrl || originalUrl, thumbnailUrl, originalUrl }];
      });
      setResolved({ projectId, references, images });
    }).catch(() => {
      if (!signal.aborted) setResolved(null);
    });

    return () => {
      controller.abort();
      setResolved(null);
    };
  }, [projectId, references]);

  // 切图的首次渲染早于旧 effect 清理，只允许当前项目的这组参考图上屏。
  return resolved && resolved.projectId === projectId && resolved.references === references ? resolved.images : [];
}
