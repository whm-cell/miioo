import ListLoading from '../feedback/ListLoading';
import { Button } from '../ui';

export default function AssetsScrollableContent({
  items, loading, error, nextCursor, onRetry, onMore, emptyState, children,
}) {
  return (
    <div className="flex min-h-[0px] flex-1 flex-col gap-[16px] overflow-y-auto px-[24px] pt-[16px] pb-[24px]" aria-busy={loading || undefined}>
      {items.length > 0 && children}
      {items.length === 0 && !loading && !error && (
        <div className="grid flex-1 place-items-center">{emptyState}</div>
      )}
      {error && <div role="alert" className="flex flex-wrap items-center justify-center gap-[12px] text-text-danger">
        <span>{error.message}</span><Button variant="secondary" onClick={onRetry}>重试</Button>
      </div>}
      {loading && <ListLoading more={items.length > 0} />}
      {!loading && !error && nextCursor && (
        <div className="flex justify-center"><Button variant="secondary" onClick={onMore}>加载更多</Button></div>
      )}
    </div>
  );
}
