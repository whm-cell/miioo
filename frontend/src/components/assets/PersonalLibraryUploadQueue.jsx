import { TextButton } from '../ui';

const STATUS = {
  queued: '排队中', preparing: '正在申请上传', uploading: '正在上传', completing: '正在确认入库',
  completeUnknown: '入库结果待核对', cancelling: '正在确认取消', cancelled: '已取消', cancelFailed: '取消失败', failed: '上传失败', rejected: '未入队',
};

export default function PersonalLibraryUploadQueue({ rows, cancel, remove, recheck }) {
  if (!rows.length) return null;

  return (
    <aside aria-label="个人库上传队列" className="absolute bottom-[16px] right-[16px] z-[20] flex w-[360px] max-w-[calc(100%_-_32px)] flex-col gap-[8px] rounded-large border border-stroke-normal bg-surface-modal p-[12px]">
      <h2 className="text-font-size-14 text-text-primary">上传队列</h2>
      <ul className="grid max-h-[min(320px,45vh)] gap-[8px] overflow-y-auto">
        {rows.map(row => {
          const inFlight = ['queued', 'preparing', 'uploading', 'completing', 'completeUnknown'].includes(row.status);
          const hasProgress = row.status === 'uploading' || row.status === 'completing';
          return (
            <li key={row.id} className="grid gap-[4px] rounded-medium bg-surface-card p-[8px] text-font-size-12">
              <div className="flex items-center justify-between gap-[8px]">
                <span className="truncate text-text-primary" title={row.name}>{row.name}</span>
                <div className="flex shrink-0 items-center gap-[6px]">
                  {inFlight && <TextButton onClick={() => cancel(row.id)} aria-label={`取消上传 ${row.name}`}>取消</TextButton>}
                  {row.status === 'completeUnknown' && <TextButton onClick={() => recheck(row.id)}>核对入库结果</TextButton>}
                  {row.status === 'cancelFailed' && <TextButton onClick={() => cancel(row.id)}>重试取消</TextButton>}
                  {['cancelled', 'cancelFailed', 'rejected', 'failed'].includes(row.status) && (
                    <TextButton onClick={() => remove(row.id)} aria-label={`移除 ${row.name}`}>移除</TextButton>
                  )}
                </div>
              </div>
              <p className="truncate text-text-secondary" title={row.folderPath}>{row.folderPath}</p>
              {hasProgress && (
                <progress className="h-[6px] w-full accent-brand-main" aria-label={`${row.name} 上传进度`}
                  max={row.size} value={Math.min(row.size, row.loaded)} />
              )}
              <p className={row.error ? 'text-text-danger' : 'text-text-secondary'} role={row.error ? 'alert' : 'status'}>
                {STATUS[row.status]}{hasProgress ? ` ${Math.floor(Math.min(1, row.loaded / row.size) * 100)}%` : ''}
                {row.error && ` · ${row.error}`}
              </p>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
