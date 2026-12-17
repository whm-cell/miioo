import { TextButton } from '../ui';

export default function CanvasImportStatusBar({ task, onRetry, onCancel }) {
  if (!task) return null;
  return (
    <div className="absolute left-[50%] top-[72px] z-[25] flex -translate-x-[50%] items-center gap-[16px] whitespace-nowrap rounded-medium border border-stroke-normal bg-surface-toolbar px-[16px] py-[10px] text-font-size-14 text-text-primary">
      <span role="status">
        {task.kind === 'uploading' && `正在导入媒体 ${task.completed}/${task.total}`}
        {task.kind === 'committing' && '正在保存画布...'}
        {task.kind === 'failed' && `${task.failedCount}/${task.total} 项媒体上传失败`}
      </span>
      {task.kind === 'uploading' && <TextButton variant="link" onClick={onCancel}>取消导入</TextButton>}
      {task.kind === 'failed' && <>
        <TextButton variant="link" onClick={onRetry}>重试失败项</TextButton>
        <TextButton variant="link" onClick={onCancel}>撤销本次导入</TextButton>
      </>}
    </div>
  );
}
