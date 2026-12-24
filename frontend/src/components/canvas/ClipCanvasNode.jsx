import { useContext } from 'react';
import { Handle, Position, NodeToolbar } from '@xyflow/react';
import { Scissors } from 'lucide-react';
import CanvasNodeHeader from './CanvasNodeHeader';
import { getCanvasImagePreview } from './CanvasMediaSources';
import { getCanvasMediaSize } from './CanvasMediaSize';
import { ClipContext } from './ClipContext';

export default function ClipCanvasNode({ id, data, selected }) {
  const context = useContext(ClipContext);
  const { aspectRatio, segments = [], trackSettings } = data.clip ?? {};
  const [width, height] = (aspectRatio ?? '').split(':');
  const size = getCanvasMediaSize({ asset_type: 'video', width, height });
  const zoom = data.viewportZoom || 1;
  let first;
  let end = 0;
  for (const segment of segments) {
    end = Math.max(end, segment.start + segment.duration);
    if (!['image', 'video'].includes(segment.type) || segment.hidden || trackSettings?.[segment.track]?.hidden) continue;
    if (!first || segment.start < first.start || (segment.start === first.start && segment.track > first.track)) first = segment;
  }
  const media = first && context?.nodes.find(n => n.id === first.sourceId)?.data.asset;
  const cover = media?.posterUrl || media?.thumbnailUrl || (first?.type === 'image' && getCanvasImagePreview(media));
  const seconds = Math.ceil(end);
  return <div className={`canvas-node ${selected ? 'canvas-node--selected' : ''}`} data-node-type="video" data-media-sized={Boolean(size)}
    style={{ '--canvas-node-outline-width': `${2 / zoom}px`, '--canvas-node-outline-offset': `${-1 / zoom}px`,
      ...(size && { '--canvas-media-width': `${size.width}px`, '--canvas-media-height': `${size.height}px` }) }}>
    <NodeToolbar isVisible={Boolean(context && selected && data.creationPanelOpen)} offset={14}>
      <button className="flex items-center gap-[8px] rounded-medium bg-surface-modal px-[16px] py-[8px] text-font-size-14 text-text-primary"
        onClick={() => context.open(id)}><Scissors size={16} />进入剪辑模式</button>
    </NodeToolbar>
    <CanvasNodeHeader nodeType="clip" title={data.label} onRename={data.onRename} onStart={data.onRenameStart} selectOnClick />
    <div className="canvas-node__frame" data-connection-target={Boolean(data.connectionTarget)}>
      <Handle type="target" position={Position.Left} id="clip-input" onPointerDown={event => data.onUpstreamConnectStart?.(id, event)} />
      <div className="canvas-node__result-body">
        {cover ? <img className="size-full object-contain" src={cover} alt="剪辑封面" /> : <Scissors size={28} />}
        {context && seconds > 0 && <button className="nodrag absolute bottom-[8px] right-[8px] rounded bg-black/70 px-[8px] py-[4px] text-font-size-12 text-text-primary"
          onClick={event => { event.stopPropagation(); context.open(id, true); }}>预览 {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</button>}
        <div id={`clip-preview-${id}`} className="nodrag nopan nowheel absolute inset-0 empty:hidden" />
      </div>
    </div>
  </div>;
}
