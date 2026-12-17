import { createCanvasNode, CANVAS_NODE_TYPES } from './canvasNodeUtils.js';
import { orderParentsFirst } from './CanvasGroups.js';
import { getCanvasAudioAuthoredText } from './CanvasTextAudio.js';

const SOURCE_FIELDS = ['referenceInputs', 'textSourceIds', 'imageSourceIds', 'videoSourceIds', 'audioSourceIds'];
const RUNTIME_FIELDS = new Set([
  'selected', 'measured', 'dragging', 'resizing', 'creationPanelOpen', 'editing', 'ports',
  'generating', 'generationPending', 'generationError', 'generationRequestId', 'generationTaskIds',
  'generationMessage', 'generationMessageRequestId', 'generationProgress', 'outputLocked', 'resultHintCount',
  'canvasEditOperation', 'submissionLocked', 'executionSourceIds', 'upstreamProtected', 'upstreamUpdated',
  'upstreamUpdateKey', 'uploadError', 'pendingCanvasUpload', 'assetUnavailable', 'assetResolveError',
  'connectionPulses', 'references', 'viewportZoom', 'connectionTarget', 'connectionTargetStatus',
  'connectingType', 'asset', 'persistenceState', 'stackMembers', 'expandedWidth', 'expandedHeight',
  'nodeResults', 'resultAssetViews', 'currentResultId', 'outputVersion', 'batches', 'usedInputs',
  'selectionPending', 'selectionError', 'canvasNodeState', 'canvasPendingResult', 'canvasExecution', 'documentMedia', 'documentBindings',
  'videoCapabilities', 'imageReferenceLimit', 'allowedInputImageTypes', 'textSubmission', 'textSync', 'transcript', 'file',
]);
const URL_CONTENT = /\b(?:https?|blob|data):|\b[a-z][a-z0-9+.-]*:\/\/|(?:^|[\s"'(])\/\/[a-z0-9[]|\/api\/v1\/(?:assets\/|compute\/media\/[^\s]*\/hls)/i;
const URL_FIELD = /(?:urls?|uris?)$|^(?:src|file|file_?path)$/i;
const MEDIA_FIELD = /(?:asset|material)_?ids?$/i;
const UNSAFE_KEY = new Set(['__proto__', 'constructor', 'prototype']);
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const nodeType = (node) => node?.type;
const isMedia = (type) => ['image', 'video', 'audio'].includes(type);
const isMain = (type) => CANVAS_NODE_TYPES.includes(type);

export function getCanvasMediaIdentity(value) {
  const materialId = value?.materialId;
  const assetId = value?.assetId;
  if (UUID_V4.test(materialId ?? '')) return { materialId };
  if (UUID_V4.test(assetId ?? '')) return { assetId };
  return {};
}

function clean(value, fields, allowMedia = true) {
  if (typeof value === 'string') return URL_CONTENT.test(value) ? undefined : value;
  if (value === null || typeof value === 'boolean' || Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map((entry) => clean(entry, undefined, allowMedia)).filter((entry) => entry !== undefined);
  if (!value || typeof value !== 'object') return undefined;
  const entries = [];
  for (const [key, entry] of Object.entries(value)) {
    if (fields?.has(key) || UNSAFE_KEY.has(key) || URL_CONTENT.test(key) || URL_FIELD.test(key) || MEDIA_FIELD.test(key) || key.includes('_')) continue;
    const sanitized = clean(entry, undefined, allowMedia);
    if (sanitized !== undefined) entries.push([key, sanitized]);
  }
  return { ...Object.fromEntries(entries), ...(allowMedia ? getCanvasMediaIdentity(value) : {}) };
}

function nodeProps(node) {
  const props = clean(node.data ?? {}, RUNTIME_FIELDS, isMedia(node.type));
  for (const field of ['nodeType', 'assetId', 'materialId', 'parentId', 'groupWidth', 'groupHeight', 'textWidth', 'textHeight']) delete props[field];
  if (node.parentId) props.parentId = node.parentId;
  if (node.type === 'canvasGroup') {
    for (const field of SOURCE_FIELDS) delete props[field];
    if (Number.isFinite(node.style?.width)) props.groupWidth = node.style.width;
    if (Number.isFinite(node.style?.height)) props.groupHeight = node.style.height;
  } else {
    props.nodeType = node.type;
    if (node.type === 'text') {
      // User-authored and generated bodies are node results, separate from layout.
      delete props.content;
      if (Number.isFinite(node.width)) props.width = node.width;
      if (Number.isFinite(node.height)) props.height = node.height;
    }
    if (node.type === 'audio' && node.data.textSync) {
      const authored = clean(getCanvasAudioAuthoredText(node, node.data.prompt));
      if (authored === undefined) delete props.prompt;
      else props.prompt = authored;
      delete props.promptSnapshot;
    }
    const hasServerResult = Boolean(node.data?.canvasNodeState?.currentResultId
      || node.data?.canvasNodeState?.currentResult || node.data?.canvasPendingResult?.length);
    if (isMedia(node.type) && !hasServerResult) Object.assign(props, getCanvasMediaIdentity(node.data?.documentMedia ?? node.data));
  }
  return props;
}

export function serializeCanvasNode(node) {
  if (node.type !== 'canvasGroup' && !isMain(node.type)) throw new Error('画布包含不支持保存的节点类型');
  return {
    id: node.id,
    type: node.type === 'canvasGroup' ? 'canvasGroup' : 'free-canvas-node',
    x: node.position.x,
    y: node.position.y,
    props: nodeProps(node),
  };
}

function allowedConnection(from, to) {
  return isMain(from) && isMain(to) && (from === 'text' || to === 'video'
    || (to === 'image' && ['image', 'video'].includes(from)));
}

function sourceAllowed(field, from, to) {
  if (!allowedConnection(from, to)) return false;
  if (field === 'referenceInputs') return from !== 'text' && ['video', 'image'].includes(to);
  if (field === 'videoSourceIds') return to === 'video';
  return field === `${from}SourceIds`;
}

export function serializeCanvasDocument(nodes, edges = [], viewport = { x: 0, y: 0, zoom: 1 }) {
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const incoming = new Map();
  for (const edge of edges) {
    if (!incoming.has(edge.target)) incoming.set(edge.target, []);
    incoming.get(edge.target).push(edge.source);
  }
  const businessBindings = [];
  const records = orderParentsFirst(nodes).map((node) => {
    const record = serializeCanvasNode(node);
    if (node.type === 'canvasGroup') return record;
    const old = new Map((node.data?.documentBindings ?? []).map((binding) => [binding.fromId, binding]));
    const seen = new Set();
    const add = (fromId, order, enabled = true) => {
      const type = nodeType(nodeById.get(fromId));
      if (fromId === node.id || seen.has(fromId) || !allowedConnection(type, node.type)) return;
      seen.add(fromId);
      businessBindings.push({
        id: old.get(fromId)?.id ?? `binding:${fromId}>${node.id}`,
        fromId, toId: node.id, role: type === 'text' ? 'prompt' : 'reference', order, enabled,
      });
    };
    let declared = false;
    for (const field of SOURCE_FIELDS) {
      if (!Object.hasOwn(record.props, field)) continue;
      declared = true;
      const entries = record.props[field];
      if (!Array.isArray(entries)) throw new Error('画布引用字段必须是数组');
      const fieldSources = new Set(), slots = new Set();
      record.props[field] = entries.filter((entry) => {
        const fromId = field === 'referenceInputs' ? entry?.sourceId : entry;
        if (fromId === node.id || fieldSources.has(fromId) || !sourceAllowed(field, nodeType(nodeById.get(fromId)), node.type)) return false;
        if (field === 'referenceInputs') {
          if (!Number.isInteger(entry.slot) || entry.slot < 0 || slots.has(entry.slot)) return false;
          slots.add(entry.slot);
        }
        fieldSources.add(fromId);
        return true;
      }).map((entry, index) => {
        const fromId = field === 'referenceInputs' ? entry.sourceId : entry;
        add(fromId, index);
        return field === 'referenceInputs' ? { sourceId: fromId, slot: entry.slot } : entry;
      });
    }
    if (!declared) (incoming.get(node.id) ?? []).forEach(addSource);
    function addSource(fromId, order) { add(fromId, order); }
    for (const binding of old.values()) {
      if (!binding.enabled) add(binding.fromId, binding.order, false);
    }
    return record;
  });
  return {
    schemaVersion: 1, engine: 'xyflow', engineVersion: '12.11.2', records, businessBindings,
    viewport: { x: viewport.x, y: viewport.y, zoom: viewport.zoom },
  };
}

function restoreSources(node, incoming, nodeById) {
  if (node.type === 'canvasGroup' || SOURCE_FIELDS.some((field) => Object.hasOwn(node.data, field))) return;
  for (const binding of incoming.filter((entry) => entry.enabled).toSorted((a, b) => a.order - b.order)) {
    const source = nodeById.get(binding.fromId);
    if (!source) continue;
    if (['image', 'video'].includes(node.type) && isMedia(source.type)) {
      const inputs = node.data.referenceInputs ?? [];
      let slot = source.type === 'image' ? 0 : 2;
      while (inputs.some((input) => input.slot === slot)) slot += 1;
      node.data.referenceInputs = [...inputs, { sourceId: source.id, slot }];
    } else {
      const field = `${source.type}SourceIds`;
      node.data[field] = [...(node.data[field] ?? []), source.id];
    }
  }
}

export function readCanvasDocument(item) {
  const document = item?.document ?? item;
  const viewport = document?.viewport;
  if (document?.engine !== 'xyflow' || document.schemaVersion !== 1 || !Array.isArray(document.records)
    || !Array.isArray(document.businessBindings) || ![viewport?.x, viewport?.y, viewport?.zoom].every(Number.isFinite) || viewport.zoom <= 0) {
    throw new Error('画布文档格式不符合约定');
  }
  const incoming = Map.groupBy(document.businessBindings, (binding) => binding.toId);
  const nodeById = new Map();
  const nodes = document.records.map((record) => {
    const props = record.props;
    if (typeof record.id !== 'string' || nodeById.has(record.id) || !Number.isFinite(record.x) || !Number.isFinite(record.y)
      || !props || Array.isArray(props) || typeof props !== 'object'
      || (record.type !== 'canvasGroup' && (record.type !== 'free-canvas-node' || !isMain(props.nodeType)))) {
      throw new Error('画布包含无法识别的节点');
    }
    const group = record.type === 'canvasGroup';
    const position = { x: record.x, y: record.y };
    const node = group ? { id: record.id, type: 'canvasGroup', position, data: {} } : createCanvasNode(props.nodeType, position, record.id);
    const size = props.nodeType === 'text' ? {
      width: props.textWidth ?? props.width ?? 240,
      height: props.textHeight ?? props.height ?? 264,
    } : {};
    const documentMedia = isMedia(props.nodeType) ? getCanvasMediaIdentity(props) : {};
    if (Object.hasOwn(props, 'assetId') && Object.hasOwn(props, 'materialId')) throw new Error('画布节点包含冲突的素材编号');
    const data = { ...node.data, ...clean(props, RUNTIME_FIELDS), creationPanelOpen: false,
      documentMedia, documentBindings: incoming.get(record.id) ?? [] };
    delete data.assetId;
    delete data.materialId;
    const restored = { ...node, ...size, selected: false, data,
      ...(props.parentId ? { parentId: props.parentId } : {}),
      ...(group ? { style: { width: props.groupWidth ?? props.width, height: props.groupHeight ?? props.height } } : {}) };
    nodeById.set(record.id, restored);
    return restored;
  });
  for (const node of nodes) {
    const visited = new Set([node.id]);
    let parentId = node.parentId;
    while (parentId) {
      const parent = nodeById.get(parentId);
      if (!parent || parent.type !== 'canvasGroup' || visited.has(parentId)) throw new Error('画布组合关系不合法');
      visited.add(parentId);
      parentId = parent.parentId;
    }
    restoreSources(node, incoming.get(node.id) ?? [], nodeById);
  }
  return { nodes: orderParentsFirst(nodes), edges: [], viewport };
}
