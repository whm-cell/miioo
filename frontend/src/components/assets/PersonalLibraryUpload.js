import {
  apiCancelPersonalLibraryUpload, apiCompletePersonalLibraryUpload, apiStartPersonalLibraryUploads,
  personalLibraryUploadMetadata, putPersonalLibraryUpload,
} from '../../api/AssetLibrary.js';
import { getAuthRequestSignal, getAuthSessionGeneration } from '../../api/request.js';

const uncertainReceipt = error => !error.status || error.status === 408 || error.status >= 500;

export function createPersonalLibraryUploadQueue({ onChange, onCompleted }) {
  const lifetime = new AbortController();
  const owner = getAuthSessionGeneration();
  const rows = new Map();
  const files = new Map();
  const pending = [];
  const running = new Map();

  const isCurrent = () => !lifetime.signal.aborted && owner === getAuthSessionGeneration();
  const publish = () => { if (isCurrent()) onChange([...rows.values()]); };
  const update = (id, patch) => {
    if (isCurrent()) {
      rows.set(id, { ...rows.get(id), ...patch });
      publish();
    }
  };

  function complete(id, item) {
    if (!isCurrent()) return;
    if (!item?.libraryItemId || !item.assetId || typeof item.name !== 'string' || !Object.hasOwn(item, 'folderId')) {
      throw new Error('服务端回执缺少已入库文件信息');
    }
    const { targetFolderId } = rows.get(id);
    const file = files.get(id);
    rows.delete(id);
    files.delete(id);
    publish();
    onCompleted(item, targetFolderId, file);
  }

  async function cancelSigned(id, assetId) {
    if (!isCurrent()) return;
    try {
      // The cancel request must have a current account signal independent of the interrupted transfer.
      const signal = getAuthRequestSignal(lifetime.signal);
      const result = await apiCancelPersonalLibraryUpload(assetId, { signal });
      if (result.status === 'completed') complete(id, result.item);
      else if (result.status === 'cancelled') {
        files.delete(id);
        update(id, { status: 'cancelled' });
      } else throw new Error('服务端尚未确认取消结果');
    } catch (error) {
      update(id, { status: 'cancelFailed', error: error.message, assetId });
    }
  }

  async function confirmUpload(id, assetId, controller, signal) {
    update(id, { status: 'completing', assetId, error: null });
    try {
      const receipt = await apiCompletePersonalLibraryUpload(assetId, { signal });
      signal.throwIfAborted();
      if (receipt.status !== 'completed') throw new Error('服务端尚未确认文件入库');
      complete(id, receipt.item);
    } catch (error) {
      if (!isCurrent()) return;
      if (controller.signal.aborted) {
        await cancelSigned(id, assetId);
      } else if (uncertainReceipt(error)) {
        update(id, { status: 'completeUnknown', assetId, error: error.message });
      } else {
        files.delete(id);
        update(id, { status: 'failed', error: error.message });
      }
    }
  }

  async function transfer({ id, file, folderId, policy }, controller, signal) {
    let assetId;
    const transferSignal = AbortSignal.any([signal, controller.signal]);
    try {
      update(id, { status: 'preparing' });
      const result = await apiStartPersonalLibraryUploads({ targetFolderId: folderId, files: [file], policy, signal });
      const [signing] = result.items;
      if (!signing?.assetId || !signing.uploadUrl) throw new Error('服务端未返回有效的上传地址');
      assetId = signing.assetId;
      transferSignal.throwIfAborted();
      update(id, { status: 'uploading' });
      await putPersonalLibraryUpload(file, signing, {
        signal: transferSignal, policy,
        onProgress: ({ loaded }) => update(id, { loaded }),
      });
      transferSignal.throwIfAborted();
      update(id, { loaded: file.size });
    } catch (error) {
      if (!isCurrent()) return;
      if (controller.signal.aborted && assetId) await cancelSigned(id, assetId);
      else {
        files.delete(id);
        update(id, { status: 'failed', error: signal.aborted ? '登录请求期间上传已中止' : error.message });
      }
      return;
    }
    await confirmUpload(id, assetId, controller, transferSignal);
  }

  function startNext() {
    while (isCurrent() && pending.length && running.size < 3) {
      const job = pending.shift();
      const controller = new AbortController();
      const signal = getAuthRequestSignal(lifetime.signal);
      running.set(job.id, controller);
      void transfer(job, controller, signal).finally(() => {
        running.delete(job.id);
        startNext();
      });
    }
  }

  return {
    enqueue(fileList, folderId, folderPath, policy) {
      if (!isCurrent()) return;
      for (const file of fileList) {
        const id = crypto.randomUUID();
        const row = { id, name: file.name, folderPath, targetFolderId: folderId, size: file.size, loaded: 0 };
        try {
          personalLibraryUploadMetadata(file, policy);
          rows.set(id, { ...row, status: 'queued' });
          files.set(id, file);
          pending.push({ id, file, folderId, policy });
        } catch (error) {
          rows.set(id, { ...row, status: 'rejected', error: error.message });
        }
      }
      publish();
      startNext();
    },
    recheck(id) {
      const row = rows.get(id);
      if (!isCurrent() || row?.status !== 'completeUnknown' || running.has(id)) return;
      const controller = new AbortController();
      const signal = getAuthRequestSignal(AbortSignal.any([lifetime.signal, controller.signal]));
      running.set(id, controller);
      void confirmUpload(id, row.assetId, controller, signal).finally(() => {
        running.delete(id);
        startNext();
      });
    },
    cancel(id) {
      const row = rows.get(id);
      if (!row || !isCurrent()) return;
      if (['cancelFailed', 'completeUnknown'].includes(row.status)) {
        update(id, { status: 'cancelling', error: null });
        void cancelSigned(id, row.assetId);
      } else if (row.status === 'queued') {
        const index = pending.findIndex(job => job.id === id);
        if (index >= 0) pending.splice(index, 1);
        files.delete(id);
        update(id, { status: 'cancelled' });
      } else if (['preparing', 'uploading', 'completing'].includes(row.status)) {
        update(id, { status: 'cancelling' });
        running.get(id)?.abort();
      }
    },
    remove(id) {
      if (!['cancelled', 'cancelFailed', 'failed', 'rejected'].includes(rows.get(id)?.status)) return;
      rows.delete(id);
      files.delete(id);
      publish();
    },
    dispose() {
      lifetime.abort();
      files.clear();
    },
  };
}

export function recordLibraryUpload(revisions, folderId) {
  return new Map(revisions).set(folderId, (revisions.get(folderId) ?? 0) + 1);
}
