import { computeTimelineStarts, useCompositionEditorStore as store } from '../../stores/compositionEditorStore';
import { parseSubtitleFile } from '../../utils/SubtitleImport';
import { clipSegment, hydrateClipSegments, linkClip, serializeClipSegment, timedSegments } from './ClipProject';
import { appendCanvasNode, createCanvasNode } from './canvasNodeUtils';
import { applyCanvasAsset, getCanvasPermanentAssetId } from './CanvasAssets';
import { getCanvasAssetNodeSize } from './CanvasMediaSize';
import { getCanvasReferenceNodePosition } from './CanvasReferences';

export function appendClipInput(nodes, target, asset) {
  const assetId = getCanvasPermanentAssetId(asset);
  if (!assetId) throw new Error('素材尚未上传完成');
  let source = nodes.find(n => n.type === asset.asset_type && getCanvasPermanentAssetId(n.data.asset) === assetId);
  if (!source) {
    const position = getCanvasReferenceNodePosition(nodes, target, getCanvasAssetNodeSize(asset));
    source = createCanvasNode(asset.asset_type, position);
    nodes = applyCanvasAsset(appendCanvasNode(nodes, source), source.id, asset);
  }
  return linkClip(nodes, { source: source.id, target: target.id }, true);
}

export function placeClipSource(source) {
  const state = store.getState();
  if (source.type === 'subtitle') {
    const { content, sourceId } = source;
    // 现有 SRT 解析器同时支持逗号、点号毫秒及 WEBVTT，返回秒级起止点。
    const cues = content.includes('-->')
      ? parseSubtitleFile(content, 'srt').cues
      : content.split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean)
        .map((text, i) => ({ text, start: i * 3, duration: 3 }));
    if (cues.some(cue => cue.text.length > 4096)) throw new Error('每条字幕最多 4096 个字符');
    if (state.segments.length + cues.length > 256) throw new Error('剪辑最多支持 256 个片段，本次未添加字幕');
    state.importSubtitles(cues.map(cue => ({ ...cue, sourceId })));
    return;
  }
  const segment = timedSegments([...state.segments, clipSegment(source, state)]).at(-1);
  state.appendSegment(hydrateClipSegments([segment], [source])[0]);
}

function editorFields(project, sources) {
  const defaults = store.getInitialState();
  return {
    segments: hydrateClipSegments(project.segments, sources),
    // 还没有视觉素材时只在预览使用默认比例，保留首次自动推断的机会。
    aspectRatio: project.aspectRatio,
    resolution: project.resolution ?? defaults.resolution,
    mainTracks: project.mainTracks ?? defaults.mainTracks,
    trackSettings: project.trackSettings ?? defaults.trackSettings,
  };
}

// 单个工作台或卡片预览临时使用分集编辑器。只有已提交的编辑动作才写回画布。
export function openClipEditor({ node, sources, canvasId, preview, setNodes, save }) {
  const before = store.getState();
  const { id, data } = node;
  let published = data.clip.segments;
  let views = new Map(sources.map(source => [source.sourceId, source]));
  store.setState({
    ...store.getInitialState(), ...editorFields(data.clip, sources),
    loaded: true, canvasId, name: data.label, playing: preview, save,
  }, true);

  const unsubscribe = store.subscribe((state, previous) => {
    if (preview || state.dirtyRev === previous.dirtyRev) return;
    // 保存预览的实际起点，拖动时长滑块时仍以编辑器里的原始位置计算下一帧。
    const starts = computeTimelineStarts(state.segments);
    published = state.segments.map(segment => ({ ...serializeClipSegment(segment), start: starts.get(segment.id) }));
    const { aspectRatio, resolution, mainTracks, trackSettings } = state;
    setNodes(current => current.map(n => n.id === id ? {
      ...n, data: { ...n.data, clip: {
        ...n.data.clip, segments: published, aspectRatio, resolution, mainTracks, trackSettings,
      } },
    } : n), { record: false });
  });

  function sync({ data: { clip, label } }, nextSources) {
    const state = store.getState();
    const bound = nextSources.map((source, index) => {
      const savedKey = clip.sources[index].key;
      // 上游新版本时长待定时仍播放当前版本，避免按旧窗口预览或编辑新媒体。
      return source.pending && savedKey && savedKey !== source.key ? views.get(source.sourceId) : source;
    });
    const next = new Map(bound.map(source => [source.sourceId, source]));
    const replaced = [...views.values()].some(source => source.key !== next.get(source.sourceId)?.key);
    const changed = clip.segments !== published && JSON.stringify(clip.segments) !== JSON.stringify(published);
    const defaults = store.getInitialState();
    const settingsChanged = clip.aspectRatio !== state.aspectRatio
      || (clip.resolution ?? defaults.resolution) !== state.resolution
      || JSON.stringify(clip.mainTracks ?? defaults.mainTracks) !== JSON.stringify(state.mainTracks)
      || JSON.stringify(clip.trackSettings ?? defaults.trackSettings) !== JSON.stringify(state.trackSettings);
    const refreshed = bound.some(source => {
      const old = views.get(source.sourceId);
      return old && (source.asset !== old.asset || source.name !== old.name);
    });
    views = next;
    published = clip.segments;
    if (changed || replaced || settingsChanged) {
      store.setState({ ...editorFields(clip, bound), name: label, selectedId: null, selectedIds: [],
        editingVisualId: null, past: [], future: [] });
      return;
    }
    // 续签同时更新历史快照，否则下一次撤销会把已失效的地址重新带回播放器。
    const updates = {};
    if (refreshed) {
      const refreshSnapshot = snapshot => ({ ...snapshot, segments: hydrateClipSegments(snapshot.segments, bound) });
      updates.segments = hydrateClipSegments(state.segments, bound);
      updates.past = state.past.map(refreshSnapshot);
      updates.future = state.future.map(refreshSnapshot);
    }
    if (label !== state.name) updates.name = label;
    if (Object.keys(updates).length) store.setState(updates);
  }

  return {
    sync,
    dispose() {
      unsubscribe();
      store.setState(before, true);
    },
  };
}
