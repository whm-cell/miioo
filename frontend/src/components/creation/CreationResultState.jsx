/** 工作台任务、历史卡片与滚动分页。 */
import { useEffect, useRef, useState } from 'react';
import { Button, TextButton } from '../ui';
import ListLoading from '../feedback/ListLoading';
import DotsLoading from '../DotsLoading';
import CreationAudioResultCard from './CreationAudioResultCard';
import CreationImageResultCard from './CreationImageResultCard';
import CreationVideoResultCard from './CreationVideoResultCard';
import CreationTaskCard from './CreationTaskCard';

export default function CreationResultState({
  cards, groups, jobs = [], submitting, onJobAction, loading, loadingError, hasMore, onLoadMore, batchMode, selected, onToggleSelect,
  onOpen, onCloseDetail, onDelete, onSave, onDownload, onReedit, onUseAsReference, makeImageEditAction, upscaleScene, outpaintScene,
}) {
  const scroll = useRef(null);
  const sentinel = useRef(null);
  useEffect(() => {
    if (!hasMore || loading || loadingError || !sentinel.current) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) onLoadMore();
    }, { root: scroll.current, rootMargin: '120px' });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [hasMore, loading, loadingError, onLoadMore]);

  const renderCard = card => {
    const props = {
      ...card, batchMode, isSelected: batchMode && selected.has(card.historyId),
      onToggleSelect: () => onToggleSelect(card.historyId),
      onCardClick: () => onOpen(card),
      onDownload: () => onDownload(card),
      onDelete: () => onDelete(card),
      onToggleFavorite: () => onSave(card),
      favoriteLabel: '保存到我的资产',
    };
    if (!card.available) return (
      <div key={card.historyId} className="flex aspect-video flex-col items-center justify-center gap-[8px] rounded-medium bg-surface-card text-text-secondary">
        <span>{card.displayName} · 暂不可用</span>
        <TextButton onClick={() => onReedit(card)}>重新编辑</TextButton>
        <TextButton onClick={() => onDelete(card)}>删除</TextButton>
      </div>
    );
    if (card.type === 'audio') return <CreationAudioResultCard key={card.historyId} {...props} playbackKey={card.historyId} />;
    if (card.type === 'video') return <CreationVideoResultCard key={card.historyId} {...props}
      onReEdit={() => onReedit(card)} onUseAsFirstFrame={() => onUseAsReference(card)} />;
    return <CreationImageResultCard key={card.historyId} {...props} upscaleScene={upscaleScene} outpaintScene={outpaintScene}
      prepareDetail={() => onOpen(card)} onDetailClosed={onCloseDetail}
      onReEdit={() => onReedit(card)} onUseAsRef={() => onUseAsReference(card)} editAction={makeImageEditAction(card)} />;
  };

  return (
    <div className="relative flex min-h-0 flex-[1_1_0%] self-stretch overflow-hidden">
      <div ref={scroll} className="absolute inset-0 overflow-x-hidden overflow-y-auto px-[24px] pb-[220px] pt-[8px]">
        <div className="grid w-full content-start gap-[16px]" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(240px, 100%), 1fr))' }}>
          {submitting && <CreationTaskCard />}
          {jobs.map(job => <CreationTaskCard key={job.id} job={job} onAction={onJobAction} />)}
          {groups.map(group => group.outputs[0]?.type === 'image' && group.outputs.length > 1
            ? <WorkbenchImageGroup key={group.taskId} group={group} renderCard={renderCard} />
            : group.outputs.map(renderCard))}
        </div>
        <div ref={sentinel} className="h-[1px]" />
        {loading && cards.length > 0 && <div className="flex justify-center px-0 py-[24px]"><ListLoading more /></div>}
        {!loading && !loadingError && hasMore && <Button variant="link" onClick={onLoadMore}>加载更多</Button>}
      </div>
      {loading && !cards.length && !jobs.length && !submitting && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center" role="status" aria-label="历史加载中">
          <DotsLoading size={6} color="#2DC3E1" gap={4} />
        </div>
      )}
    </div>
  );
}

export function WorkbenchImageGroup({ group, renderCard }) {
  const [outputId, setOutputId] = useState(group.outputs[0].historyId);
  const current = group.outputs.find(item => item.historyId === outputId) ?? group.outputs[0];
  return (
    <article aria-label={`同批 ${group.outputs.length} 张图片`} className="relative">
      {renderCard(current)}
      <div className="absolute bottom-[8px] left-[8px] flex max-w-[calc(100%-140px)] gap-[4px] overflow-x-auto rounded-medium bg-surface-card px-[4px]">
        {group.outputs.map((item, index) => (
          <TextButton key={item.historyId} aria-label={`查看第 ${(item.outputIndex ?? index) + 1} 张图片`}
            aria-pressed={item.historyId === current.historyId} onClick={() => setOutputId(item.historyId)}>
            {(item.outputIndex ?? index) + 1}
          </TextButton>
        ))}
      </div>
    </article>
  );
}
