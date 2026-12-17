import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import DotsLoading from '../DotsLoading';

// 蒙版独立于原图，避免远程图片跨域污染；笔画始终使用原图像素坐标。
function paintStroke(context, stroke, color = '#fff', start = null) {
  const { points } = stroke;
  context.globalCompositeOperation = stroke.tool === 'eraser' ? 'destination-out' : 'source-over';
  context.fillStyle = color;
  context.strokeStyle = color;
  context.lineWidth = stroke.size;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  if (start === null) {
    context.beginPath();
    context.arc(points[0].x, points[0].y, stroke.size / 2, 0, Math.PI * 2);
    context.fill();
  }
  if (points.length < 2) return;
  context.beginPath();
  const first = start ?? 0;
  context.moveTo(points[first].x, points[first].y);
  for (let i = first + 1; i < points.length; i++) context.lineTo(points[i].x, points[i].y);
  context.stroke();
}

export default function InpaintStage({ imageUrl, tool, brushSize, zoom, strokes, onStroke, onReady, editorRef }) {
  const viewport = useRef(null);
  const image = useRef(null);
  const canvas = useRef(null);
  const mask = useRef(null);
  const brand = useRef('#2dc3e1');
  const gesture = useRef(null);
  const [imageSize, setImageSize] = useState(null);
  const [area, setArea] = useState({ width: 1, height: 1 });
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [cursor, setCursor] = useState(null);
  const [failed, setFailed] = useState(false);
  const fit = imageSize ? Math.min(area.width / imageSize.width, area.height / imageSize.height) : 1;
  const displayScale = fit * zoom / 100;

  const restorePreview = useCallback(() => {
    if (!mask.current || !canvas.current) return;
    const source = mask.current;
    const preview = canvas.current.getContext('2d');
    preview.clearRect(0, 0, source.width, source.height);
    preview.globalCompositeOperation = 'source-over';
    preview.drawImage(source, 0, 0);
    preview.globalCompositeOperation = 'source-in';
    preview.fillStyle = brand.current;
    preview.fillRect(0, 0, source.width, source.height);
    preview.globalCompositeOperation = 'source-over';
    const active = gesture.current;
    if (active && active.tool !== 'move') paintStroke(preview, active, brand.current);
  }, []);

  useLayoutEffect(() => {
    const refresh = () => {
      brand.current = getComputedStyle(viewport.current).getPropertyValue('--color-brand-main').trim() || '#2dc3e1';
      restorePreview();
    };
    refresh();
    const observer = new MutationObserver(refresh);
    observer.observe(document.documentElement, { attributeFilter: ['class', 'style', 'data-theme'] });
    return () => observer.disconnect();
  }, [restorePreview]);

  useEffect(() => {
    const element = viewport.current;
    const observer = new ResizeObserver(() => setArea({ width: element.clientWidth, height: element.clientHeight }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!imageSize) return;
    const source = document.createElement('canvas');
    source.width = imageSize.width;
    source.height = imageSize.height;
    mask.current = source;
    return () => { mask.current = null; };
  }, [imageSize]);

  useLayoutEffect(() => {
    const source = mask.current;
    if (!source) return;
    const context = source.getContext('2d');
    context.clearRect(0, 0, source.width, source.height);
    strokes.forEach(stroke => paintStroke(context, stroke));
    restorePreview();
  }, [strokes, imageSize, restorePreview]);

  useImperativeHandle(editorRef, () => ({
    exportMask() {
      if (!mask.current) return null;
      let source = mask.current;
      const active = gesture.current;
      if (active && active.tool !== 'move') {
        // 多指操作可在松笔前导出，保持底图可撤销、可取消。
        const copy = document.createElement('canvas');
        copy.width = source.width;
        copy.height = source.height;
        const context = copy.getContext('2d');
        context.drawImage(source, 0, 0);
        paintStroke(context, active);
        source = copy;
      }
      const pixels = source.getContext('2d').getImageData(0, 0, source.width, source.height).data;
      if (!pixels.some((value, index) => index % 4 === 3 && value > 0)) return null;
      const output = document.createElement('canvas');
      output.width = source.width;
      output.height = source.height;
      const context = output.getContext('2d');
      context.fillStyle = '#000';
      context.fillRect(0, 0, output.width, output.height);
      // 后端按透明度识别编辑区：从不透明保留区中扣除实际笔画。
      context.globalCompositeOperation = 'destination-out';
      context.drawImage(source, 0, 0);
      return output.toDataURL('image/png');
    },
  }));

  function position(event) {
    const rect = canvas.current.getBoundingClientRect();
    return { x: (event.clientX - rect.left) * imageSize.width / rect.width, y: (event.clientY - rect.top) * imageSize.height / rect.height };
  }

  function updateCursor(event) {
    const rect = viewport.current.getBoundingClientRect();
    const scale = rect.width / viewport.current.clientWidth;
    setCursor({ x: (event.clientX - rect.left) / scale, y: (event.clientY - rect.top) / scale });
  }

  function start(event) {
    if (!imageSize || failed || event.button !== 0 || gesture.current) return;
    const point = position(event);
    if (tool !== 'move' && (point.x < 0 || point.y < 0 || point.x > imageSize.width || point.y > imageSize.height)) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const scale = viewport.current.getBoundingClientRect().width / viewport.current.clientWidth;
    gesture.current = tool === 'move'
      ? { pointerId: event.pointerId, tool, start: { x: event.clientX, y: event.clientY }, pan, scale }
      : { pointerId: event.pointerId, tool, size: brushSize / displayScale, points: [point] };
    if (tool !== 'move') paintStroke(canvas.current.getContext('2d'), gesture.current, brand.current);
    updateCursor(event);
  }

  function move(event) {
    if (!imageSize || failed) return;
    updateCursor(event);
    const active = gesture.current;
    if (!active || active.pointerId !== event.pointerId) return;
    if (active.tool === 'move') {
      const x = active.pan.x + (event.clientX - active.start.x) / active.scale;
      const y = active.pan.y + (event.clientY - active.start.y) / active.scale;
      const maxX = (area.width + imageSize.width * displayScale) / 2 - 32;
      const maxY = (area.height + imageSize.height * displayScale) / 2 - 32;
      setPan({ x: Math.max(-maxX, Math.min(maxX, x)), y: Math.max(-maxY, Math.min(maxY, y)) });
    } else {
      active.points.push(position(event));
      paintStroke(canvas.current.getContext('2d'), active, brand.current, active.points.length - 2);
    }
  }

  function finish(event, cancelled = false) {
    const active = gesture.current;
    if (!active || active.pointerId !== event.pointerId) return;
    gesture.current = null;
    if (active.tool !== 'move') {
      if (!cancelled) onStroke({ tool: active.tool, size: active.size, points: active.points });
      else restorePreview();
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }

  return (
    <div ref={viewport} className="inpaint-stage" data-tool={tool} onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={(event) => finish(event, true)} onLostPointerCapture={finish} onPointerLeave={() => setCursor(null)}>
      {(!imageSize || failed) && <div className="inpaint-status" role="status" aria-label={failed || !imageUrl ? '图片加载失败' : '图片加载中'}>{failed || !imageUrl ? '图片加载失败，请关闭后重试' : <DotsLoading color="#2DC3E1" />}</div>}
      <div className="inpaint-image-plane" style={{ width: imageSize ? imageSize.width * displayScale : 0, height: imageSize ? imageSize.height * displayScale : 0, transform: `translate(-50%, -50%) translate(${pan.x}px, ${pan.y}px)` }}>
        <img ref={image} src={imageUrl || undefined} alt="局部重绘原图" draggable={false} onLoad={() => { const size = { width: image.current.naturalWidth, height: image.current.naturalHeight }; setImageSize(size); onReady(true); }} onError={() => { setFailed(true); onReady(false); }} />
        <canvas ref={canvas} width={imageSize?.width || 1} height={imageSize?.height || 1} aria-label="局部重绘蒙版" />
      </div>
      {cursor && imageSize && !failed && tool !== 'move' && <span className="inpaint-cursor" style={{ left: cursor.x, top: cursor.y, width: brushSize, height: brushSize }} />}
    </div>
  );
}
