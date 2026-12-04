import { pasteCanvasNodes } from './CanvasNodeActions.js';
import { getCanvasAbsolutePosition } from './CanvasGroups.js';
import { getCanvasMediaIdentity, readCanvasDocument, serializeCanvasDocument } from './CanvasDocument.js';
import { stageCanvasResult } from './CanvasServerResults.js';
import { readCanvasResultDocument } from './CanvasResultDocument.js';

export const CANVAS_FILE_LIMIT = 100 * 1024 * 1024;
const MAX_NODES = 2400;
const MEDIA = new Set(['image', 'video', 'audio']);
const DATA = /^data:((?:image|video|audio)\/[a-z\d.+-]+);base64,([a-z\d+/]+={0,2})$/i;
const UNSAFE = new Set(['__proto__', 'prototype', 'constructor']);

function fail() { throw new Error('画布文件格式无效或版本不受支持'); }

function checkTree(value, depth = 0) {
  if (depth > 80) fail();
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    if (UNSAFE.has(key)) fail();
    checkTree(item, depth + 1);
  }
}

function separateInputs(value, path, consume) {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((entry, index) => separateInputs(entry, [...path, index], consume));
  const identity = getCanvasMediaIdentity(value);
  if (identity.assetId || identity.materialId) consume(path, identity);
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !['assetId', 'materialId'].includes(key))
    .map(([key, entry]) => [key, separateInputs(entry, [...path, key], consume)]));
}

function separateDocument(document, consume) {
  return { ...document, records: document.records.map((record) => ({
    ...record, props: separateInputs(record.props, [], (path, identity) => consume(record.id, path, identity)),
  })) };
}

function legacyMedia(data) {
  const match = typeof data === 'string' && DATA.exec(data);
  return match ? { contentType: match[1].toLowerCase(), bytesBase64: match[2] } : null;
}

function mediaType(media) {
  if (typeof media?.contentType !== 'string' || !/^(image|video|audio)\/[a-z\d.+-]+$/.test(media.contentType)
    || typeof media.bytesBase64 !== 'string' || media.bytesBase64.length % 4 !== 0
    || !/^[a-z\d+/]+={0,2}$/i.test(media.bytesBase64)) return '';
  return media.contentType.split('/')[0];
}

function validSelection(selection, media, legacy) {
  const { assetId, materialId } = getCanvasMediaIdentity(selection);
  if (selection.mediaKey) return typeof selection.mediaKey === 'string' && media.has(selection.mediaKey) && !selection.materialId && !selection.assetId;
  return Boolean((materialId && !selection.assetId) || (legacy && assetId));
}

function validateFile(file, graph) {
  const records = new Map(file.document.records.map((record) => [record.id, record]));
  const byId = new Map(graph.nodes.map((node) => [node.id, node.type]));
  const media = new Map(Object.entries(file.media));
  if ([...media.values()].some((data) => !mediaType(data))) fail();
  const knownPositions = new Set();
  for (const { nodeId, path, ...selection } of file.inputs) {
    if (!MEDIA.has(byId.get(nodeId)) || !Array.isArray(path) || !validSelection(selection, media, file.legacy)) fail();
    const key = JSON.stringify([nodeId, path]);
    if (knownPositions.has(key)) fail();
    knownPositions.add(key);
    let position = records.get(nodeId).props;
    for (const part of path) {
      if ((typeof part !== 'string' && !Number.isInteger(part)) || !Object.hasOwn(position ?? {}, part) || UNSAFE.has(part)) fail();
      position = position[part];
    }
    if (!position || typeof position !== 'object' || Array.isArray(position)) fail();
    if (!path.length && selection.mediaKey && mediaType(media.get(selection.mediaKey)) !== byId.get(nodeId)) fail();
  }
  const knownNodes = new Set();
  for (const { nodeId, current, batches } of file.results) {
    if (knownNodes.has(nodeId) || !byId.has(nodeId) || byId.get(nodeId) === 'canvasGroup' || !Array.isArray(batches)) fail();
    knownNodes.add(nodeId);
    if (current !== null && (!Array.isArray(current) || current.length !== 2
      || current.some((value) => !Number.isInteger(value) || value < 0)
      || !batches[current[0]]?.outputs?.[current[1]])) fail();
    for (const batch of batches) {
      if (!Array.isArray(batch?.outputs)) fail();
      const indices = new Set();
      for (const output of batch.outputs) {
        if (!Number.isInteger(output?.index) || output.index < 0 || indices.has(output.index)) fail();
        indices.add(output.index);
        const type = byId.get(nodeId);
        if (type === 'text') {
          if (typeof output.text !== 'string' || output.text.includes('\0') || output.mediaKey || output.materialId) fail();
        } else if (output.text !== undefined || !validSelection(output, media, file.legacy)
          || (output.mediaKey && mediaType(media.get(output.mediaKey)) !== type)) fail();
      }
    }
  }
}

function normalizeLegacy(file) {
  if (!Array.isArray(file.nodes) || file.nodes.length > MAX_NODES) fail();
  const media = {};
  const keys = new Map();
  const types = new Map(file.nodes.map((node) => [node.id, node.type]));
  const nodes = file.nodes.map((node) => {
    const data = { ...node.data };
    // W4 stored connected text in the target's media list.
    const field = node.type === 'audio' ? 'audioSourceIds' : node.type === 'image' ? 'imageSourceIds' : null;
    if (field && Array.isArray(data[field])) {
      const linked = data[field].filter((id) => types.get(id) === 'text');
      data.textSourceIds = [...new Set([...(data.textSourceIds ?? []), ...linked])];
      data[field] = data[field].filter((id) => !linked.includes(id));
    }
    return { ...node, data };
  });
  function transfer(asset, type) {
    const inline = [asset?.url, asset?.originalUrl, asset?.previewUrl].map(legacyMedia)
      .find((entry) => mediaType(entry) && (!type || mediaType(entry) === type));
    if (inline) {
      const signature = JSON.stringify(inline);
      if (!keys.has(signature)) {
        const key = `legacy-${keys.size}`;
        keys.set(signature, key);
        media[key] = inline;
      }
      return { mediaKey: keys.get(signature) };
    }
    const identity = getCanvasMediaIdentity({ materialId: asset?.materialId ?? asset?.liveMaterialAssetId,
      assetId: asset?.assetId ?? asset?.asset_id });
    return Object.keys(identity).length ? identity : null;
  }
  const inputs = [];
  const serialized = serializeCanvasDocument(nodes);
  const document = separateDocument(serialized, (nodeId, path, identity) => inputs.push({ nodeId, path, ...identity }));
  const graph = readCanvasDocument(document);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  function collectInline(value, legacy, nodeId, path) {
    if (!value || typeof value !== 'object' || !legacy || typeof legacy !== 'object') return;
    if (!Array.isArray(value) && path.length) {
      const inline = transfer(legacy);
      if (inline?.mediaKey) {
        const duplicate = inputs.findIndex((input) => input.nodeId === nodeId && JSON.stringify(input.path) === JSON.stringify(path));
        if (duplicate >= 0) inputs.splice(duplicate, 1);
        inputs.push({ nodeId, path, ...inline });
      }
    }
    for (const [field, entry] of Object.entries(value)) collectInline(entry, legacy[field], nodeId, [...path, field]);
  }
  for (const record of document.records) {
    const node = byId.get(record.id);
    if (MEDIA.has(node.type)) collectInline(record.props, node.data, node.id, []);
  }
  const results = [];
  for (const node of nodes) {
    const saved = readCanvasResultDocument(node.type, node.data);
    const batches = [];
    let current = null;
    for (const batch of saved?.batches ?? []) {
      const outputs = [];
      for (const result of batch.results) {
        const chosen = saved.currentResultId === result.id;
        const value = result.type === 'text' ? { text: result.content }
          : (chosen ? transfer(node.data.asset, node.type) : null) ?? transfer(result, node.type);
        if (!value) continue;
        if (chosen) current = [batches.length, outputs.length];
        outputs.push({ index: result.index, ...value });
      }
      if (outputs.length) batches.push({ outputs });
    }
    if (!saved && node.type === 'text' && typeof node.data.content === 'string') {
      current = [0, 0];
      batches.push({ outputs: [{ index: 0, text: node.data.content }] });
    }
    if (!saved && MEDIA.has(node.type) && node.data.asset) {
      const value = transfer(node.data.asset, node.type);
      if (!value) throw new Error('旧画布文件只含临时媒体地址，请从原画布重新导出');
      current = [0, 0];
      batches.push({ outputs: [{ index: 0, ...value }] });
    }
    if (batches.length) results.push({ nodeId: node.id, current, batches });
  }
  const normalized = { document, media, inputs, results, legacy: true };
  validateFile(normalized, graph);
  return normalized;
}

export function parseCanvasFile(text) {
  if (new Blob([text]).size > CANVAS_FILE_LIMIT) throw new Error('画布文件超过100MB');
  let file;
  try { file = JSON.parse(text); } catch { fail(); }
  if (file?.format !== 'miioo-canvas') fail();
  checkTree(file);
  if (file.version === 1) return normalizeLegacy(file);
  if (file.version !== 2 || !Array.isArray(file.document?.records) || file.document.records.length > MAX_NODES
    || !Array.isArray(file.results) || !Array.isArray(file.inputs) || !file.media || Array.isArray(file.media)
    || typeof file.media !== 'object') fail();
  const graph = readCanvasDocument(file);
  validateFile({ ...file, legacy: false }, graph);
  return { ...file, document: separateDocument(file.document, () => {}) };
}

async function dataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(legacyMedia(reader.result));
    reader.onerror = () => reject(new Error('读取媒体文件失败'));
    reader.readAsDataURL(blob);
  });
}

function resultSnapshot(node, supplemental) {
  const state = node.data.canvasNodeState;
  const pending = node.data.canvasPendingResult ?? [];
  const batches = [...(supplemental?.batches ?? state?.batches ?? [])];
  if (state?.currentResult && !batches.some((batch) => batch.outputs.some((output) => output.resultId === state.currentResultId))) {
    batches.push({ outputs: [state.currentResult], usedInputs: state.usedInputs });
  }
  for (const intent of pending) batches.push({ outputs: [{ ...intent.value, index: 0, resultId: intent.requestId }] });
  if (!state && !pending.length && node.type === 'text' && node.data.content) {
    batches.push({ outputs: [{ text: node.data.content, index: 0, resultId: node.id }] });
  }
  return { batches, currentResultId: pending.at(-1)?.requestId ?? state?.currentResultId ?? (batches.length ? node.id : null) };
}

export async function serializeCanvasFile(nodes, name, { viewport, fetchMedia = fetch, encode = dataUrl, signal, readBatches,
  signAsset, canExportAsset, onOmitted = () => {},
} = {}) {
  const positions = [];
  const document = separateDocument(serializeCanvasDocument(nodes, [], viewport), (nodeId, path, identity) => positions.push({ nodeId, path, identity }));
  const runtime = new Map();
  for (const node of nodes) {
    for (const entry of [node.data.asset, ...Object.values(node.data.resultAssetViews ?? {}), ...(node.data.canvasPendingResult ?? []).map((intent) => intent.asset)]) {
      const assetId = entry?.assetId ?? entry?.asset_id;
      const url = entry?.originalUrl ?? entry?.url;
      if (assetId && url) runtime.set(assetId, url);
    }
  }

  const media = {};
  const keys = new Map();
  let size = 0;
  async function transferable(value) {
    const identity = getCanvasMediaIdentity(value);
    const { assetId, materialId } = identity;
    if (materialId) return { materialId };
    if (!assetId) return null;
    if (keys.has(assetId)) {
      const mediaKey = keys.get(assetId);
      return mediaKey ? { mediaKey } : null;
    }
    if (canExportAsset && !await canExportAsset(assetId, signal)) {
      keys.set(assetId, null);
      onOmitted(assetId);
      return null;
    }
    let url = runtime.get(assetId);
    if (!url?.startsWith('blob:') && signAsset) url = await signAsset(assetId, signal) ?? url;
    if (!url) throw new Error('部分媒体当前无法读取，请更新预览后再导出');
    let response = await fetchMedia(url, { credentials: 'omit', signal });
    if (response.status === 403 && signAsset) {
      const refreshed = await signAsset(assetId, signal);
      if (refreshed) response = await fetchMedia(refreshed, { credentials: 'omit', signal });
    }
    if (!response.ok) throw new Error('媒体读取失败，请重新签发预览后重试');
    const blob = await response.blob();
    if (blob.size > CANVAS_FILE_LIMIT) throw new Error('画布文件超过100MB');
    const encoded = await encode(blob);
    if (!mediaType(encoded)) throw new Error('媒体文件格式无法导出');
    size += encoded.bytesBase64.length;
    if (size > CANVAS_FILE_LIMIT) throw new Error('画布文件超过100MB');
    const mediaKey = `media-${keys.size + 1}`;
    keys.set(assetId, mediaKey);
    media[mediaKey] = encoded;
    return { mediaKey };
  }

  const inputs = [];
  for (const { nodeId, path, identity } of positions) {
    signal?.throwIfAborted();
    const selection = await transferable(identity);
    if (selection) inputs.push({ nodeId, path, ...selection });
  }
  const results = [];
  for (const node of nodes) {
    signal?.throwIfAborted();
    if (node.type === 'canvasGroup') continue;
    const reading = readBatches && node.data.canvasNodeState?.currentResultId && !node.data.canvasNodeState.batchesComplete;
    const snapshot = resultSnapshot(node, reading ? await readBatches(node.id, signal) : null);
    const batches = [];
    let current = null;
    for (const source of snapshot.batches) {
      const outputs = [];
      for (const output of source.outputs) {
        const value = typeof output.text === 'string' ? { text: output.text } : await transferable(output);
        if (!value) continue;
        if (output.resultId === snapshot.currentResultId) current = [batches.length, outputs.length];
        outputs.push({ index: output.index, ...value });
      }
      if (outputs.length) batches.push({ outputs, ...(source.usedInputs?.length ? { usedInputs: source.usedInputs } : {}) });
    }
    if (batches.length) results.push({ nodeId: node.id, current, batches });
  }
  const file = { format: 'miioo-canvas', version: 2, name, document, results, inputs, media };
  const json = JSON.stringify(file);
  if (new Blob([json]).size > CANVAS_FILE_LIMIT) throw new Error('画布文件超过100MB');
  return json;
}

function assignInput(root, path, value) {
  if (!path.length) return { ...root, ...value };
  const [field, ...rest] = path;
  const result = Array.isArray(root) ? [...root] : { ...root };
  result[field] = assignInput(root[field], rest, value);
  return result;
}

export async function prepareCanvasFileImport(file, upload, { signal } = {}) {
  const uploads = new Map();
  for (const [key, data] of Object.entries(file.media)) {
    signal?.throwIfAborted();
    const { contentType: type, bytesBase64: content } = data;
    const bytes = Uint8Array.from(atob(content), (char) => char.charCodeAt(0));
    const ext = type.split('/')[1].split('+')[0];
    const input = new File([bytes], `canvas-${key}.${ext}`, { type });
    uploads.set(key, await upload(input, type.split('/')[0], { signal }));
  }
  const inputs = Map.groupBy(file.inputs, (item) => item.nodeId);
  const result = new Map(file.results.map((item) => [item.nodeId, item]));
  const document = { ...file.document, records: file.document.records.map((record) => ({
    ...record,
    props: (inputs.get(record.id) ?? []).reduce((props, position) => assignInput(props, position.path,
      getCanvasMediaIdentity(uploads.get(position.mediaKey) ?? position)), record.props),
  })) };
  return readCanvasDocument(document).nodes.map((node) => {
    const selected = result.get(node.id);
    if (!selected) return node;
    const [batchIndex, outputIndex] = selected.current ?? [];
    const selectedOutput = selected.batches[batchIndex]?.outputs[outputIndex];
    const outputs = selected.batches.flatMap((batch) => batch.outputs.filter((output) => output !== selectedOutput));
    // Manual registration makes each appended output current. Append the chosen result last.
    if (selectedOutput) outputs.push(selectedOutput);
    return outputs.reduce((target, output) => {
      if (output.text !== undefined) return stageCanvasResult(target, { text: output.text });
      const asset = uploads.get(output.mediaKey);
      const selection = getCanvasMediaIdentity(asset ?? output);
      return stageCanvasResult(target, selection, asset ?? { ...selection, asset_type: node.type,
        ...(selection.assetId ? { asset_id: selection.assetId } : { liveMaterialAssetId: selection.materialId }),
      });
    }, node);
  });
}

export function mergeCanvasFile(current, imported, makeId) {
  if (!imported.length) return current;
  const positions = current.map((node) => ({ node, ...getCanvasAbsolutePosition(current, node) }));
  const position = current.length ? {
    x: Math.max(...positions.map(({ node, x }) => x + (node.style?.width ?? node.measured?.width ?? 240))) + 120,
    y: Math.min(...positions.map(({ y }) => y)),
  } : { x: 0, y: 0 };
  return pasteCanvasNodes(current, imported, position, makeId, { preserveLabels: true });
}
