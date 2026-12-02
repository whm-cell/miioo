import { Button, TextButton } from '../ui';
import { canCancelWorkbenchAudio } from '../../api/creation.js';

const LABEL = {
  accepted: '已受理', submitted: '服务端查询中', processing: '正在生成', queued: '等待处理', materializing: '正在保存',
  completed: '已完成', ready: '已完成', partial: '部分完成', failed: '生成失败', unknown: '提交结果待确认',
  rejected: '任务被拒绝', materialization_failed: '结果保存失败', cancelled: '已取消', not_found: '任务不存在',
};

export default function WorkbenchJobNotices({ jobs, onAction }) {
  const visible = jobs.filter(job => !['completed', 'ready'].includes(job.status));
  if (!visible.length) return null;
  return (
    <div className="flex flex-col gap-[6px] px-[24px] pt-[8px] text-text-secondary" aria-label="本页生成任务">
      {visible.map(job => (
        <div key={job.id} className="flex flex-wrap items-center gap-[8px]" role="status">
          <span>{LABEL[job.status] ?? job.status}{job.errorCode && ` · ${job.errorCode}`}</span>
          {job.status === 'unknown' && <TextButton onClick={() => onAction(job, 'get')}>查询原任务</TextButton>}
          {job.recoverable && <TextButton onClick={() => onAction(job, 'recover')}>恢复原任务</TextButton>}
          {job.type === 'audio' && (job.active || job.status === 'unknown') && job.cancelRequested && <span>已请求停止</span>}
          {canCancelWorkbenchAudio(job) && <Button variant="secondary" size="small" onClick={() => onAction(job, 'cancel')}>停止配音</Button>}
        </div>
      ))}
    </div>
  );
}
