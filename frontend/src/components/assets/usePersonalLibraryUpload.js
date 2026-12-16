import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { apiGetPersonalLibraryUploadPolicy } from '../../api/AssetLibrary.js';
import { createPersonalLibraryUploadQueue } from './PersonalLibraryUpload.js';

export default function usePersonalLibraryUpload(active, onCompleted) {
  const [policy, setPolicy] = useState(null);
  const [policyError, setPolicyError] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const { signal } = controller;
    apiGetPersonalLibraryUploadPolicy({ signal }).then(result => {
      if (signal.aborted) return;
      if (!result?.items?.length || !result.maxBytes) throw new Error('上传策略不可用');
      setPolicy(result);
    }).catch(() => {
      if (!signal.aborted) setPolicyError(true);
    });
    return () => {
      controller.abort();
      setPolicy(null);
      setPolicyError(false);
    };
  }, [active, revision]);

  const [rows, setRows] = useState([]);
  const queue = useRef(null);
  const completed = useEffectEvent(onCompleted);

  useEffect(() => {
    const current = createPersonalLibraryUploadQueue({
      onChange: setRows,
      onCompleted: (item, targetFolderId, file) => completed(item, targetFolderId, file),
    });
    queue.current = current;
    return () => {
      current.dispose();
      queue.current = null;
    };
  }, []);

  return {
    rows,
    accept: policy?.items.flatMap(item => item.extensions).join(','),
    policyError,
    retryPolicy: () => setRevision(current => current + 1),
    enqueue: (...args) => policy && queue.current?.enqueue(...args, policy),
    recheck: id => queue.current?.recheck(id),
    cancel: id => queue.current?.cancel(id),
    remove: id => queue.current?.remove(id),
  };
}
