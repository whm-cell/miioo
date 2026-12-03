import { useState } from 'react';
import { apiDownloadDramaAsset } from '../../api/project.js';
import { downloadBlob } from '../../utils/downloadBlob.js';
import { startDownloadFeedback } from '../../utils/downloadFeedback.js';
import { Button, TextButton } from '../ui';

function MediaGroup({ title, entries, onDownload }) {
  return <section className="min-w-0 rounded-medium border border-[#FFFFFF14] p-[12px]">
    <h3 className="mb-[8px] text-font-size-14">{title} · {entries.length}</h3>
    <ul className="max-h-[150px] overflow-auto">
      {entries.map(item => <li key={item.id} className="flex gap-[8px]">
        <span className="grow truncate">{item.name}</span>
        {item.assets.map(asset => <TextButton key={asset.id} variant="link" onClick={() => onDownload(asset.id, item.name)}>
          {asset.label}
        </TextButton>)}
      </li>)}
    </ul>
  </section>;
}

export default function DramaOverviewMedia({ overview }) {
  const [expanded, setExpanded] = useState(false);
  if (!overview) return null;
  const { progress, subjects, media, episodes, project } = overview;
  const numberById = new Map(episodes.map(episode => [episode.id, episode.episodeNumber]));
  const episodeLabel = id => `第 ${numberById.get(id)} 集`;
  const groups = [
    ['定稿主体', media.subjects.map(item => ({ id: item.candidateId, name: item.name,
      assets: item.assetId ? [{ id: item.assetId, label: '原图' }] : [] }))],
    ['镜头', media.shots.map(item => ({ id: item.shotId, name: `${episodeLabel(item.episodeId)} · 镜头 ${item.shotNumber}`,
      assets: [{ id: item.imageAssetId, label: '图片' }, { id: item.videoAssetId, label: '视频' }].filter(asset => asset.id) }))],
    ['音频', media.audio.map(item => ({ id: item.clipId, name: `${episodeLabel(item.episodeId)} · 台词 ${item.dialogueIndex + 1}`,
      assets: [{ id: item.assetId, label: '音频' }] }))],
    ['成片', media.films.map(item => ({ id: item.renderId, name: `${episodeLabel(item.episodeId)} · 版本 ${item.version}`,
      assets: [{ id: item.assetId, label: '成片' }] }))],
  ];
  const download = async (assetId, name) => {
    const feedback = startDownloadFeedback();
    try {
      const blob = await apiDownloadDramaAsset(project.id, assetId, { onProgress: feedback.setProgress });
      const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp',
        'video/mp4': 'mp4', 'audio/mpeg': 'mp3', 'audio/wav': 'wav' }[blob.type];
      downloadBlob(blob, extension ? `${name}.${extension}` : name);
      await feedback.complete();
    } catch (error) { await feedback.fail(error.message); }
  };
  return <div className="flex w-full max-w-[960px] flex-col gap-[8px]">
    <div className="flex flex-wrap items-center justify-between gap-[8px]">
      <p>分集 {progress.episodes} · 已写 {progress.scripted} · 已剪辑 {progress.edited}
        {' · '}角色定稿 {subjects.character.finalized}/{subjects.character.total}
        {' · '}场景定稿 {subjects.scene.finalized}/{subjects.scene.total}
        {' · '}道具定稿 {subjects.prop.finalized}/{subjects.prop.total}</p>
      <Button size="small" variant="secondary" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
        {expanded ? '收起媒体明细' : '查看媒体明细'}
      </Button>
    </div>
    {expanded && <div className="grid grid-cols-2 gap-[8px]">{groups.map(([title, entries]) =>
      <MediaGroup key={title} title={title} entries={entries} onDownload={download} />)}</div>}
  </div>;
}
