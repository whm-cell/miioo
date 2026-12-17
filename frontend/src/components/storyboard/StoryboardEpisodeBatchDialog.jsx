import ConfirmDialog from '../ConfirmDialog';

export default function StoryboardEpisodeBatchDialog({ episodes, progress, busy, onConfirm, onClose }) {
  const started = Object.keys(progress).length > 0;
  return (
    <ConfirmDialog title="全部集智能分镜" confirmVariant="primary" manageFocus
      busy={busy} showConfirm={!started} cancelText={started ? '关闭' : '取消'}
      confirmText="生成全部待分镜剧集" onConfirm={onConfirm} onCancel={onClose}>
      {!started && <p>为有正文且尚无分镜的分集生成分镜。导入的分集若缺少图片或视频提示词，将基于原表补齐。跳过无正文、已有普通分镜或提示词齐全的分集。</p>}
      <ul role="status" style={{ margin: 0, paddingLeft: '18px', maxHeight: '45vh', overflow: 'auto' }}>
        {episodes.map(episode => <li key={episode.id}>
          <span>第 {episode.episodeNumber} 集 {episode.title}</span>
          <span> · {progress[episode.id]?.label ?? '待检查'}</span>
          {progress[episode.id]?.detail && <div className="truncate" title={progress[episode.id].detail}>{progress[episode.id].detail}</div>}
        </li>)}
      </ul>
    </ConfirmDialog>
  );
}
