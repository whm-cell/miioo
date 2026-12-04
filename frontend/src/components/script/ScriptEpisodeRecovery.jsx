import { Button } from '../ui';

export default function ScriptEpisodeRecovery({ progress, canRecover, busy, onRecover }) {
  const rows = [
    ['已完成', progress.completedEpisodeNumbers],
    ['失败', progress.failedEpisodeNumbers],
    ['结果待确认', progress.unknownEpisodeNumbers],
  ];
  return <div role="status" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
    {rows.filter(([, episodes]) => episodes?.length).map(([label, episodes]) => (
      <span key={label}>{label} · {episodes.map(number => `第 ${number} 集`).join('、')}</span>
    ))}
    {canRecover && <Button type="button" size="small" variant="secondary" disabled={busy} onClick={onRecover}>继续失败分集</Button>}
  </div>;
}
