import { useEffect, useState } from 'react';
import { readCandidateGenerationDetail } from '../api/StoryboardGenerationDetail';
import { getAuthSessionGeneration } from '../api/request';
import { useDramaSnapshotReferences } from './useDramaSnapshotReferences';

/** 候选自带快照时直接展示。旧候选的历史补查不改列表的定稿状态、创建时间或授权地址。 */
export default function useCandidateGenerationDetail(projectId, shotId, candidate) {
  const [detail, setDetail] = useState(null);
  const session = getAuthSessionGeneration();
  const assetId = candidate?.assetId || candidate?.asset_id;
  const mediaType = candidate?.mediaType || candidate?.media_type;
  const { id, outputIndex, generation, source, taskId } = candidate || {};
  const scope = [session, projectId, shotId, id, assetId, mediaType, outputIndex, source, taskId].join(':');
  useEffect(() => {
    if (generation || !projectId || !shotId || !assetId || !['generated', 'edited'].includes(source)) return;
    const controller = new AbortController();
    const { signal } = controller;
    readCandidateGenerationDetail(shotId, { assetId, mediaType, outputIndex, source, taskId }, { signal }).then(value => {
      if (!signal.aborted && session === getAuthSessionGeneration()) setDetail({ scope, value });
    }).catch(error => {
      if (!signal.aborted && error.name !== 'AbortError') console.warn('[分镜详情] 生成历史读取失败', error);
    });
    return () => controller.abort();
  }, [projectId, shotId, assetId, mediaType, outputIndex, session, scope, generation, source, taskId]);
  const history = !generation && detail?.scope === scope ? detail.value : null;
  const snapshot = generation ?? history?.generation;
  const references = useDramaSnapshotReferences(projectId, snapshot?.references);
  return candidate && {
    ...candidate,
    displayPrompt: candidate.displayPrompt ?? history?.displayPrompt,
    generation: snapshot,
    references,
    ...(history?.historyId ? { historyId: history.historyId } : {}),
  };
}
