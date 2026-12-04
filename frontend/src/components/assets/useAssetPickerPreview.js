import { useEffect, useRef, useState } from 'react';
import { resolveAssets } from '../../api/AssetLibrary.js';

export default function useAssetPickerPreview(initialPreview, { assetId, materialId }) {
  const [stored, setStored] = useState(null);
  const request = useRef(null);
  const current = stored?.initialPreview === initialPreview ? stored : null;

  useEffect(() => () => request.current?.abort(), []);

  const retry = async () => {
    if (request.current) return;
    const controller = new AbortController();
    const signal = controller.signal;
    request.current = controller;
    const view = { initialPreview, value: current?.value };
    setStored({ ...view, busy: true, error: null });
    try {
      const result = await resolveAssets({
        assetIds: assetId ? [assetId] : [], materialIds: materialId ? [materialId] : [], signal,
      });
      signal.throwIfAborted();
      const value = materialId
        ? result.materials.find(entry => entry.materialId === materialId)
        : result.assets.find(entry => entry.assetId === assetId);
      if (!value) throw new Error('服务端未返回该素材的预览状态');
      setStored({ ...view, value, busy: false, error: null });
    } catch (error) {
      if (!signal.aborted) setStored({ ...view, busy: false, error });
    } finally {
      if (request.current === controller) request.current = null;
    }
  };

  return { preview: current?.value ?? initialPreview, busy: current?.busy, error: current?.error, retry };
}
