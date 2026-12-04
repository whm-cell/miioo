import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { createPersonalLibraryUploadQueue } from './PersonalLibraryUpload.js';

export default function usePersonalLibraryUpload(onCompleted) {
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
    enqueue: (...args) => queue.current?.enqueue(...args),
    recheck: id => queue.current?.recheck(id),
    cancel: id => queue.current?.cancel(id),
    remove: id => queue.current?.remove(id),
  };
}
