import AsyncImagePreview from '../AsyncImagePreview';

export function HistoryReferenceUnavailable({ item, style }) {
  const message = item.readError ? '读取失败' : item.available ? '暂无预览' : '暂不可用';
  return <div role="status" title={item.name + ' · ' + message}
    className="flex aspect-square items-center justify-center rounded-[6px] border border-[#FFFFFF14] bg-[#FFFFFF0D] text-center text-[11px] text-[#FFFFFF99]"
    style={style}>{message}</div>;
}

export function HistoryReferenceImage({ item, frame = false }) {
  const style = frame
    ? { width: '100%', height: '84px', border: 'none', borderRadius: 0 }
    : { width: '100%', height: 'auto', aspectRatio: '1' };
  if (!item.previewUrl) return <HistoryReferenceUnavailable item={item} style={style} />;
  return <AsyncImagePreview retryOnError={false} visual src={item.previewUrl} alt={item.name} style={style} />;
}
