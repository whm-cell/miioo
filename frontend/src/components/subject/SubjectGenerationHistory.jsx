import { useEffect, useState } from 'react';
import { apiGetSubjectGenerationHistory } from '../../api/subject.js';
import { Button } from '../ui';
import ConfirmDialog from '../ConfirmDialog';

export default function SubjectGenerationHistory({ subjectId, onClose, onDownload }) {
  const [items, setItems] = useState([]);
  const [cursor, setCursor] = useState(undefined);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    apiGetSubjectGenerationHistory(subjectId, { cursor, signal: controller.signal }).then(result => {
      setItems(previous => cursor === undefined ? result.items : [
        ...previous, ...result.items.filter(item => !previous.some(prior => prior.historyId === item.historyId)),
      ]);
      setMore(result.nextCursor);
    }).catch(cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [cursor, retry, subjectId]);

  return <ConfirmDialog title="主体生成历史" manageFocus showConfirm={false} cancelText="关闭" onCancel={onClose}>
    <div className="flex max-h-[360px] flex-col gap-[8px] overflow-auto">
      {items.map(item => <div key={item.historyId} className="flex items-center gap-[8px]">
        <span className="min-w-0 grow truncate" title={item.displayPrompt ?? undefined}>{item.displayName}</span>
        <Button size="small" variant="secondary" disabled={!item.available} onClick={() => onDownload(item.historyId)}>下载</Button>
      </div>)}
      {more && <Button size="small" variant="secondary" onClick={() => setCursor(more)}>加载更多</Button>}
      {error && <p role="alert">{error} <Button size="small" variant="secondary" onClick={() => { setError(''); setRetry(value => value + 1); }}>重试</Button></p>}
    </div>
  </ConfirmDialog>;
}
