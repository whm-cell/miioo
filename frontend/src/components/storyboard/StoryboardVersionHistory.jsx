import { useEffect, useState } from 'react';
import { apiListDramaStoryboardVersions, apiReadDramaStoryboard } from '../../api/dramaStoryboard.js';
import ConfirmDialog from '../ConfirmDialog';
import { Button, TextButton } from '../ui';
import { SubjectMentionContent } from './SubjectMentionText';

function ShotPreview({ shot, subjectsById }) {
  return <li className="space-y-[4px] border-b border-stroke-normal pb-[8px]">
    <div>第 {shot.number} 镜 · {shot.params.duration}</div>
    <div className="whitespace-pre-wrap break-all"><SubjectMentionContent value={shot.description} subjectsById={subjectsById} /></div>
    {shot.imagePrompt && <div className="text-text-secondary whitespace-pre-wrap break-all">图像提示词 · <SubjectMentionContent value={shot.imagePrompt} subjectsById={subjectsById} /></div>}
    {shot.videoPrompt && <div className="text-text-secondary whitespace-pre-wrap break-all">视频提示词 · <SubjectMentionContent value={shot.videoPrompt} subjectsById={subjectsById} /></div>}
    {shot.storyboardImage?.url && <img className="w-full rounded-md" loading="lazy" src={shot.storyboardImage.thumbnail_url || shot.storyboardImage.thumbnailUrl || shot.storyboardImage.originalUrl || shot.storyboardImage.url} alt="定稿分镜图" />}
    {shot.storyboardVideo?.url && <video className="w-full rounded-md" controls preload="none" poster={shot.storyboardVideo.poster_url || shot.storyboardVideo.posterUrl} src={shot.storyboardVideo.url} aria-label="定稿分镜视频" />}
  </li>;
}

export default function StoryboardVersionHistory({ projectId, episodeId, currentSetId, subjectsById, canRestore, onRestore, onClose }) {
  const [versions, setVersions] = useState(null);
  const [previewId, setPreviewId] = useState(null);
  const [preview, setPreview] = useState(null);
  const [restore, setRestore] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    apiListDramaStoryboardVersions(episodeId, { signal: controller.signal }).then(items => {
      if (!controller.signal.aborted) setVersions(items);
    }).catch(cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [episodeId, currentSetId]);

  useEffect(() => {
    if (!previewId) return;
    const controller = new AbortController();
    apiReadDramaStoryboard(projectId, episodeId, { setId: previewId, signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setPreview(data);
    }).catch(cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [episodeId, previewId, projectId]);

  const confirmRestore = async () => {
    if (busy || !restore) return;
    setBusy(true);
    setError('');
    try { await onRestore(restore.id); setRestore(null); }
    catch (cause) { setError(cause.message); }
    finally { setBusy(false); }
  };

  return <aside aria-label="版本历史" className="fixed bottom-[24px] right-[24px] top-[24px] z-[60] flex w-[340px] max-w-[calc(100%_-_48px)] flex-col gap-[12px] overflow-auto rounded-xl border border-stroke-normal bg-surface-modal p-[16px]">
    <div className="flex items-center justify-between">
      <h2 className="text-font-size-16 text-text-primary">版本历史</h2>
      <Button variant="secondary" size="small" disabled={busy} onClick={onClose}>关闭</Button>
    </div>
    {error && <div role="alert">{error}</div>}
    {!versions && !error && <div role="status">正在读取版本</div>}
    {versions?.length === 0 && <div>暂无分镜版本</div>}
    {versions?.map(version => <section key={version.id} className="space-y-[8px] border-b border-stroke-normal pb-[8px]">
      <div className="flex flex-wrap items-center gap-[8px]">
        <TextButton variant="link" aria-expanded={previewId === version.id} onClick={() => {
          setError(''); setPreview(null); setPreviewId(id => id === version.id ? null : version.id);
        }}>版本 {version.version}</TextButton>
        {version.id === currentSetId ? <span>当前版本</span> : canRestore && <TextButton variant="link"
          disabled={busy} onClick={() => { setError(''); setRestore(version); }}>恢复此版本</TextButton>}
      </div>
      {previewId === version.id && (preview?.set?.id === version.id
        ? <ol className="space-y-[8px]">{preview.shots.map(shot => <ShotPreview key={shot.id} shot={shot} subjectsById={subjectsById} />)}</ol>
        : !error && <div role="status">正在读取镜头</div>)}
    </section>)}
    {restore && <ConfirmDialog title={`恢复版本 ${restore.version}`} confirmVariant="primary" confirmText="确认恢复" busy={busy}
      onConfirm={confirmRestore} onCancel={() => setRestore(null)}>
      <p>将所选分镜设为当前版本。</p>
      {error && <div role="alert">{error}</div>}
    </ConfirmDialog>}
  </aside>;
}
