import { useLayoutEffect, useRef, useState } from 'react';
import { awaitingCanvasSubmission, createCanvasAutosave } from './CanvasAutosave';
import { hasPendingClipReplacement } from './ClipProject';
import { serializeCanvasDocument } from './CanvasDocument';
import { pendingMediaResults } from './CanvasUploadHistory';

export function useCanvasAutosave({ enabled, nodes, edges, viewport, persist, paused, acknowledgeRef, canvasId, onSaveError }) {
  const controller = useRef(null);
  const risk = useRef(false);
  const [confirmation, setConfirmation] = useState(null);
  const pending = useRef(null);
  const [status, setStatus] = useState('idle');
  useLayoutEffect(() => {
    const instance = createCanvasAutosave({
      onState: setStatus,
      onError: (error) => onSaveError?.(error),
    });
    // 出队前撤销的保存也要配平 start 的请求数。未发出请求，界面仍显示草稿待保存。
    instance.defer = () => {
      instance.fail();
      setStatus('pending');
    };
    controller.current = instance;
    acknowledgeRef.current = instance;
    const beforeUnload = (event) => {
      if (!risk.current && !instance.dirty()) return;
      event.preventDefault();
      event.returnValue = '';
    };
    const pageUrl = window.location.href;
    const popState = (event) => {
      if ((!risk.current && !instance.dirty()) || window.confirm('画布有未保存的内容或尚未提交的任务，离开后可能丢失。确定离开吗？')) return;
      event.stopImmediatePropagation();
      window.history.pushState(null, '', pageUrl);
    };
    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('popstate', popState, true);
    return () => {
      controller.current = null;
      pending.current?.(false);
      instance.dispose();
      window.removeEventListener('beforeunload', beforeUnload);
      window.removeEventListener('popstate', popState, true);
    };
  }, [acknowledgeRef, canvasId, onSaveError]);
  useLayoutEffect(() => {
    risk.current = enabled && nodes.length > 0 && (
      nodes.some(node => awaitingCanvasSubmission(node) || node.data?.asset?.uploadStatus === 'uploading')
      || hasPendingClipReplacement(nodes)
    );
    if (!enabled) return;
    const instance = controller.current;
    let canSave = !paused && !risk.current;
    let key;
    try { key = JSON.stringify(serializeCanvasDocument(nodes, edges, viewport)); }
    catch {
      canSave = false;
      // 无法序列化的临时素材只标记为脏，不再尝试序列化原始节点。
      key = 'unserializable';
    }
    const hasPendingMedia = nodes.some(node => pendingMediaResults(node).length > 0);
    instance.update(key, canSave, persist, hasPendingMedia);
  }, [enabled, nodes, edges, viewport, paused, persist, canvasId, onSaveError]);
  const prepareLeave = async () => {
    const instance = controller.current;
    if (!instance || pending.current) return false;
    if (!enabled) return true;
    if (instance.dirty()) {
      try { await instance.flush(); }
      catch { /* 保存失败时由用户决定是否放弃修改。 */ }
    }
    if (controller.current !== instance || pending.current) return false;
    if (!risk.current && !instance.dirty()) return true;
    return new Promise(resolve => {
      const finish = (result) => {
        if (pending.current !== finish) return;
        pending.current = null;
        setConfirmation(null);
        resolve(result && controller.current === instance);
      };
      pending.current = finish;
      setConfirmation({ onCancel: () => finish(false), onConfirm: () => finish(true) });
    });
  };
  return { status, confirmation, prepareLeave };
}
