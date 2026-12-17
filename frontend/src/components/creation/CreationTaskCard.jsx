import { TextButton } from '../ui';
import { canCancelWorkbenchAudio, workbenchErrorMessage } from '../../api/creation.js';
import { FONT } from './CreationSelectorPrimitives';

const STATUS_TEXT = {
  partial: '部分结果已保存',
  failed: '生成失败',
  unknown: '提交结果待确认',
  rejected: '任务被拒绝',
  materializing: '结果保存待恢复',
  materialization_failed: '结果保存失败',
  cancelled: '已取消',
  not_found: '任务不存在',
};

export default function CreationTaskCard({ job, onAction }) {
  const unknown = job?.status === 'unknown';
  const imageQueryUnknown = unknown && job.type === 'image' && job.errorCode === 'IMAGE_QUERY_UNKNOWN';
  const queryUnknown = imageQueryUnknown || unknown && job.type === 'video' && job.errorCode?.startsWith('VIDEO_QUERY_');
  const loading = !job || job.active && !job.recoverable;
  const cancelled = job?.cancelRequested && (job.active || job.status === 'unknown');
  const message = queryUnknown ? '查询受阻，上游结果待确认'
    : loading ? (job?.status === 'materializing' ? '正在保存…' : '正在创作…')
      : (STATUS_TEXT[job.status] ?? '任务暂时无法继续');
  const userMessage = job?.errorCode && !imageQueryUnknown
    ? workbenchErrorMessage({ code: job.errorCode, message: job.errorMessage }) : '';
  return (
    <article role="status" title={userMessage || undefined}
      className="flex aspect-video w-full min-w-0 shrink-0 flex-col items-center justify-center gap-[12px] rounded-[8px] border border-[#FFFFFF0F] bg-[#FFFFFF0A] px-[12px] text-center">
      {loading && <div aria-hidden="true" className="h-[32px] w-[32px] animate-spin rounded-full border-[2.5px] border-[#FFFFFF1A] border-t-[#2DC3E1]" />}
      <span style={{ fontFamily: FONT, fontSize: '13px', lineHeight: '18px', color: loading ? '#FFFFFF4D' : '#FFFFFF99' }}>{message}</span>
      {userMessage && <span className="text-[#FFFFFF99]">{userMessage}</span>}
      {job && <div className="flex flex-wrap items-center justify-center gap-[8px]">
        {(unknown || job.type === 'video' && job.recoveryDenied) && <TextButton onClick={() => onAction(job, 'get')}>查询原任务</TextButton>}
        {job.recoverable === true && <TextButton onClick={() => onAction(job, 'recover')}>
          {job.type === 'image' && job.status !== 'materialization_failed' ? '尝试恢复原任务' : '恢复原任务'}
        </TextButton>}
        {job.recoveryDenied && <span className="text-[#FFFFFF66]">原任务暂不可恢复</span>}
        {cancelled && <span className="text-[#FFFFFF66]">已请求停止</span>}
        {canCancelWorkbenchAudio(job) && <TextButton onClick={() => onAction(job, 'cancel')}>停止配音</TextButton>}
      </div>}
    </article>
  );
}
