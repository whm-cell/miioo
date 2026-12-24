import { useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Plus, Trash2, Upload, FolderOpen, X } from 'lucide-react';
import { useCompositionEditorStore } from '../../stores/compositionEditorStore';
import PreviewCanvas from '../compositionEditor/PreviewCanvas';
import TimelineBar from '../compositionEditor/TimelineBar';
import PropsPanel from '../compositionEditor/PropsPanel';
import ResizableWorkspace from '../compositionEditor/ResizableWorkspace';
import TextButton from '../ui/TextButton';
import AssetPickerModal from '../AssetPickerModal';
import { uploadCanvasAsset } from '../../api/canvasAssets';
import { toCanvasAsset } from './CanvasAssets';
import { prepareCanvasMediaAsset } from './CanvasMediaSize';
import { removeCanvasReference } from './CanvasReferences';
import { CLIP_DURATION_ERROR, clipReplacementState, clipSources, readClipMediaMetadata } from './ClipProject';
import { appendClipInput, openClipEditor, placeClipSource } from './ClipEditorSession';

const SOURCE_TYPE = 'application/x-clip-source';

export default function ClipWorkspace({ session, nodes, setNodes, canvasId, projectId, persist, onExport, ensureAssets, close }) {
  const { id, preview } = session;
  const node = nodes.find(n => n.id === id);
  const sources = useMemo(() => clipSources(nodes, node), [nodes, node]);
  const replacement = useMemo(() => clipReplacementState(nodes, id), [nodes, id]);
  const versionMessage = replacement === 'failed' ? CLIP_DURATION_ERROR : replacement && '正在读取新版素材时长…';
  const hasMedia = node.data.clip.segments.some(segment => segment.type !== 'subtitle');
  const [picker, setPicker] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const ready = useCompositionEditorStore(state => state.canvasId === canvasId);
  const file = useRef();
  const editor = useRef(null);

  async function run(action) {
    setBusy(true);
    setMessage('');
    try {
      await action();
    } catch (error) {
      setMessage(error.message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function save(action) {
    if (versionMessage) throw new Error(versionMessage);
    if (action === 'export') {
      await onExport(id);
      setMessage('已提交导出，完成后可在画布查看视频');
      return;
    }
    if (!await persist()) throw new Error('画布尚未保存，请等待上传或生成完成后重试');
    if (action === 'exit') return close();
    setMessage('已保存');
  }

  // 保存快捷键跟随最新画布修订和回调，重命名、签名刷新都不能重建编辑器。
  const saveByKey = useEffectEvent(() => run(() => save('save')));
  useLayoutEffect(() => () => {
    editor.current?.dispose();
    editor.current = null;
  }, [canvasId, id, preview]);
  useLayoutEffect(() => {
    if (versionMessage) return;
    if (editor.current) editor.current.sync(node, sources);
    else {
      editor.current = openClipEditor({ node, sources, canvasId, preview, setNodes, save: () => saveByKey() });
    }
  }, [node, sources, canvasId, preview, setNodes, versionMessage]);

  async function add(items) {
    const assets = [];
    for (const item of items) {
      let value = item;
      if (item instanceof File) {
        const type = item.type.split('/')[0];
        const metadata = type === 'image' ? undefined : await readClipMediaMetadata(item, type);
        if (metadata === null) throw new Error('该素材缺少有效总时长，暂不支持用于剪辑，请更换素材');
        value = { ...await uploadCanvasAsset(item, type, { projectId, canvasId }), ...metadata };
      }
      const asset = toCanvasAsset(value, 'video');
      if (!asset) throw new Error('请选择可用的图片、视频或音频');
      assets.push(item instanceof File && asset.asset_type === 'video' ? asset : await prepareCanvasMediaAsset(asset));
    }
    setNodes(current => assets.reduce((all, asset) => appendClipInput(all, node, asset), current));
    setPicker(false);
  }

  function available(source, index) {
    return source.key && !source.pending && !source.metadataError && node.data.clip.sources[index].key === source.key;
  }
  function place(source) {
    if (!source) return;
    run(async () => {
      if (source.asset?.asset_id) await ensureAssets([source.key]);
      placeClipSource(source);
    });
  }

  if (preview) {
    const host = document.getElementById(`clip-preview-${id}`);
    if (!host) return null;
    return createPortal(<div className="relative flex size-full flex-col overflow-hidden bg-black" onPointerDown={event => event.stopPropagation()}>
      {ready ? <PreviewCanvas onEnded={close} /> : <span role="status">正在读取素材时长…</span>}
      <button aria-label="关闭预览" className="absolute right-[4px] top-[4px] z-20 rounded bg-black/70 p-[4px] text-text-primary" onClick={close}><X size={16} /></button>
    </div>, host);
  }

  const assets = <section className="flex h-full w-full min-w-0 flex-col gap-[12px] overflow-auto bg-surface-card p-[12px] text-font-size-14">
    <div className="flex items-center gap-[12px]"><strong className="mr-auto">素材箱</strong>
      <input hidden ref={file} type="file" multiple accept="image/*,video/*,audio/*" onChange={event => {
        const files = Array.from(event.target.files);
        event.target.value = '';
        run(() => add(files));
      }} />
      <button title="本地上传" onClick={() => file.current.click()}><Upload size={16} /></button>
      <button title="资产库" onClick={() => setPicker(true)}><FolderOpen size={16} /></button>
    </div>
    {sources.map((source, index) => {
      const enabled = Boolean(available(source, index));
      return <div key={source.sourceId} draggable={enabled}
        onDragStart={event => event.dataTransfer.setData(SOURCE_TYPE, source.sourceId)}
        className="flex items-center gap-[8px] border-b border-white-10 py-[8px]">
        <span className="min-w-0 flex-1 truncate" title={source.name}>
          {source.name}{source.metadataError ? '（无法读取时长）' : source.pending ? '（正在读取时长）' : !enabled && '（未就绪）'}
        </span>
        <button title="添加到轨道" disabled={!enabled} onClick={() => place(source)}><Plus size={16} /></button>
        <button title="移除并断开连线" onClick={() => setNodes(current => removeCanvasReference(current, id, source.sourceId))}><Trash2 size={15} /></button>
      </div>;
    })}
  </section>;
  return <section role="dialog" aria-modal="true" aria-label="剪辑模式" data-clip-workspace="" aria-busy={busy || picker}
    className="fixed inset-0 z-[100] flex flex-col bg-surface-base text-text-primary"
    onDragOver={event => event.preventDefault()} onDrop={event => event.preventDefault()}>
    <header className="flex h-[56px] shrink-0 items-center gap-[20px] border-b border-white-10 px-[20px] text-font-size-14">
      <strong className="mr-auto">{node.data.label}</strong>
      <span role="status">{busy ? '处理中…' : versionMessage || message || (node.data.generating && '正在导出…')}</span>
      <button disabled={busy || !ready} onClick={() => run(() => save('save'))}>保存</button>
      <TextButton variant="link" disabled={busy || !ready || !!versionMessage || !hasMedia}
        title={hasMedia ? undefined : '请先在轨道中添加图片、视频或音频'}
        onClick={() => run(() => save('export'))}>导出视频</TextButton>
      {/* 片段已写入画布草稿。整张画布因换版暂停保存时，仍需允许返回画布处理上游。 */}
      <button disabled={busy} className="flex items-center gap-[4px]"
        onClick={() => ready && !clipReplacementState(nodes) ? run(() => save('exit')) : close()}><X size={16} />退出</button>
    </header>
    <div inert={busy || picker} className="flex min-h-0 flex-1">
      {ready && <ResizableWorkspace assets={assets} preview={<PreviewCanvas />} properties={<PropsPanel canvasClip />}
        timeline={<div className="h-full w-full min-w-0" onDrop={event => {
          const sourceId = event.dataTransfer.getData(SOURCE_TYPE);
          place(sources.find((source, index) => source.sourceId === sourceId && available(source, index)));
        }}><TimelineBar showToast={setMessage} /></div>} />}
    </div>
    {picker && <AssetPickerModal open projectId={projectId} onClose={() => setPicker(false)} onConfirm={items => run(() => add(items))} />}
  </section>;
}
