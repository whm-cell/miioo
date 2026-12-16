import { useCallback, useEffect, useRef, useState } from 'react';
import { placeholderImageLabel } from '../../utils/MediaInputFormats.js';
import { mediaFile } from '../../api/WorkbenchUpload.js';
import { MAX_CREATION_IMAGE_BYTES } from './CreationFileUtils.js';
import { checkImageReferenceSizes } from '../../utils/WorkbenchParameters.js';

export function referenceFromPicker(asset, slot) {
  const materialId = asset.materialId;
  return {
    _uid: crypto.randomUUID(),
    name: asset.name,
    slot,
    assetId: materialId ? undefined : asset.assetId,
    materialId,
    mediaType: asset.mediaType ?? asset.assetType ?? asset.asset_type,
    contentType: asset.contentType,
    originalUrl: asset.originalUrl ?? asset.sourceUrl,
    previewUrl: asset.previewUrl,
    thumbnailUrl: asset.thumbnailUrl,
    posterUrl: asset.posterUrl,
    previewVideoUrl: asset.previewVideoUrl,
    size: asset.size,
    available: true,
    previewUnavailable: materialId ? !(asset.originalUrl ?? asset.sourceUrl) : false,
  };
}

export function referenceForDraft(entry) {
  const { _uid, assetId, materialId, mediaType, contentType, slot, size, name, role, subject, file, inputHistoryId, available } = entry;
  return { _uid, assetId, materialId, mediaType, contentType, slot, size, name, role, subject, file, inputHistoryId, available };
}

export function useWorkbenchReferences(type, report) {
  const [items, setItems] = useState([]);
  const current = useRef([]);
  const localUrls = useRef(new Map());
  const disposed = useRef(false);

  const replace = useCallback(entries => {
    if (disposed.current) return;
    const live = new Set(entries.flatMap(entry => entry.file ? [entry._uid] : []));
    for (const [key, url] of localUrls.current) {
      if (!live.has(key)) {
        URL.revokeObjectURL(url);
        localUrls.current.delete(key);
      }
    }
    const next = entries.map(entry => {
      if (entry.available === false || entry.previewUnavailable) {
        return { ...referenceForDraft(entry), previewUnavailable: entry.previewUnavailable, readError: entry.readError, isAsset: !entry.file };
      }
      let originalUrl = entry.originalUrl;
      if (entry.file) {
        if (!localUrls.current.has(entry._uid)) localUrls.current.set(entry._uid, URL.createObjectURL(entry.file));
        originalUrl = localUrls.current.get(entry._uid);
      }
      // 提示词提及列表将 previewUrl / url 用作背景图，视频播放源只交给悬浮预览。
      const video = entry.mediaType === 'video';
      const placeholder = placeholderImageLabel(entry);
      const previewUrl = video ? entry.posterUrl ?? entry.thumbnailUrl
        : placeholder ? entry.thumbnailUrl : entry.thumbnailUrl ?? entry.previewUrl ?? originalUrl;
      return { ...entry, originalUrl, url: video || placeholder ? previewUrl : originalUrl, previewUrl,
        type: entry.contentType ?? (entry.mediaType ? `${entry.mediaType}/unknown` : undefined), isAsset: !entry.file };
    });
    current.current = next;
    setItems(next);
  }, []);

  useEffect(() => {
    const urls = localUrls.current;
    disposed.current = false;
    return () => {
      disposed.current = true;
      for (const url of urls.values()) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  const add = useCallback((entries, validate, slot) => {
    try {
      const previous = current.current.filter(item => !slot || item.slot !== slot);
      const next = [...previous, ...entries];
      const ids = next.filter(item => !item.slot).map(item => item.assetId ?? item.materialId ?? item._uid);
      if (new Set(ids).size !== ids.length) throw new Error('请勿重复添加同一个参考素材');
      if (type === 'image') checkImageReferenceSizes(next);
      else if (entries.some(entry => entry.file && entry.mediaType === 'image' && entry.size > MAX_CREATION_IMAGE_BYTES)) {
        throw new Error('每张参考图片须不超过 20 MiB');
      }
      validate(next);
      replace(next);
      return true;
    } catch (error) {
      report('warning', error.message);
      return false;
    }
  }, [replace, report, type]);

  const addFiles = useCallback((inputs, validate, slot, transform = entry => entry) => {
    try {
      const entries = inputs.map(input => {
        const file = mediaFile(input);
        if (slot === 'mask' && file.type !== 'image/png') throw new Error('请选择 PNG 蒙版');
        return transform({ _uid: crypto.randomUUID(), file, name: file.name, contentType: file.type, mediaType: file.type.split('/')[0], size: file.size, slot });
      });
      return add(entries, validate, slot);
    } catch (error) {
      report('warning', error.message);
      return false;
    }
  }, [add, report]);

  const remove = useCallback(id => replace(current.current.filter(item => item._uid !== id)), [replace]);
  return { items, replace, add, addFiles, remove };
}
