import { getCanvasMediaIdentity, readCanvasDocument, serializeCanvasDocument } from './CanvasDocument.js';
import { getCanvasAbsolutePosition } from './CanvasGroups.js';
import { pasteCanvasNodes } from './CanvasNodeActions.js';
import { checkCanvasPatchSize } from './CanvasSaveSession.js';
import { restoreCanvasNodeStates, stageCanvasResult } from './CanvasServerResults.js';

export const MAX_RECORDS = 2400;
const MAX_BINDINGS = 4800;
const MAX_RESULT_REQUEST_BYTES = 256 * 1024;
const CANVAS_IMPORT_UPLOAD_CONCURRENCY = 3;
const PLACEHOLDER_UUID = '00000000-0000-4000-8000-000000000000';

export function mergeCanvasFile(current, imported, makeId) {
  if (!imported.length) return current;
  const positions = current.map((node) => ({ node, ...getCanvasAbsolutePosition(current, node) }));
  const position = current.length ? {
    x: Math.max(...positions.map(({ node, x }) => x + (node.style?.width ?? node.measured?.width ?? 240))) + 120,
    y: Math.min(...positions.map(({ y }) => y)),
  } : { x: 0, y: 0 };
  const merged = pasteCanvasNodes(current, imported, position, makeId, { preserveLabels: true });
  // 粘贴会剥除旧节点状态。纯输入节点需要用新节点 ID 再投影一次。
  return [...merged.slice(0, current.length), ...restoreCanvasNodeStates(merged.slice(current.length))];
}

function assignInput(root, path, identity) {
  if (!path.length) {
    const result = { ...root, ...identity };
    if (!identity) delete result.assetId;
    return result;
  }
  const [field, ...rest] = path;
  const result = Array.isArray(root) ? [...root] : { ...root };
  result[field] = assignInput(root[field], rest, identity);
  return result;
}

/** 预检使用实际粘贴后的 ID、坐标和连线。通过后沿用这次映射，不再重新粘贴。 */
export function validateCanvasFileImport(file, current = [], viewport) {
  const { records } = file.document;
  if (!records.length) throw new Error('画布文件中没有可导入的节点');
  if (current.length + records.length > MAX_RECORDS) throw new Error(`合并后画布记录超过 ${MAX_RECORDS} 条`);

  const inputs = Map.groupBy(file.inputs, (input) => input.nodeId);
  const { nodes } = readCanvasDocument({ ...file.document, records: records.map((record) => ({
    ...record,
    props: (inputs.get(record.id) ?? []).reduce((props, input) => assignInput(props, input.path,
      input.mediaKey ? { assetId: PLACEHOLDER_UUID } : getCanvasMediaIdentity(input)), record.props),
  })) });
  const merged = mergeCanvasFile(current, nodes);
  const document = serializeCanvasDocument(merged, [], viewport);
  if (document.records.length > MAX_RECORDS) throw new Error(`合并后画布记录超过 ${MAX_RECORDS} 条`);
  if (document.businessBindings.length > MAX_BINDINGS) throw new Error(`合并后画布连线超过 ${MAX_BINDINGS} 条`);
  checkCanvasPatchSize({ requestId: PLACEHOLDER_UUID, baseRevision: 2147483647, document });

  const labels = new Map(records.map(({ id, props }) => [id, props.label || id]));
  const results = new Map();
  const encoder = new TextEncoder();
  for (const { nodeId, current: chosen, batches } of file.results) {
    const selected = chosen && batches[chosen[0]].outputs[chosen[1]];
    const outputs = [];
    for (const batch of batches) {
      for (const output of batch.outputs) {
        if (output.text !== undefined) {
          const body = { requestId: PLACEHOLDER_UUID, expectedOutputVersion: 2147483647, text: output.text };
          const bytes = encoder.encode(JSON.stringify(body)).byteLength;
          if (bytes > MAX_RESULT_REQUEST_BYTES) {
            throw new Error(`节点「${labels.get(nodeId)}」的文本结果请求为 ${(bytes / 1024).toFixed(3)} KiB，超过 256 KiB 上限，请缩短文本后再导入`);
          }
        }
        if (output !== selected) outputs.push(output);
      }
    }
    // 服务端把最后登记的候选设为当前结果，顺序与上传完成顺序无关。
    if (selected) outputs.push(selected);
    results.set(nodeId, outputs);
  }

  const plan = new Map();
  nodes.forEach((source, index) => {
    const node = merged[current.length + index];
    const positions = (inputs.get(source.id) ?? []).filter((item) => item.mediaKey);
    const outputs = results.get(source.id) ?? [];
    const keys = new Set([...positions, ...outputs].map((item) => item.mediaKey).filter(Boolean));
    plan.set(node.id, { source, node, positions, outputs, keys });
  });
  // 按文件原有顺序上传，输入和历史候选共用同一份去重列表。
  const referenced = new Set();
  for (const { keys } of plan.values()) for (const key of keys) referenced.add(key);
  const referencedKeys = Object.keys(file.media).filter((key) => referenced.has(key));
  return { plan, referencedKeys };
}

export function decodeCanvasFileMedia(media, referencedKeys) {
  const files = new Map();
  for (const key of referencedKeys) {
    const { contentType, bytesBase64 } = media[key];
    const binary = atob(bytesBase64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const ext = contentType.split('/')[1].split('+')[0];
    files.set(key, new File([bytes], `canvas-${key}.${ext}`, { type: contentType }));
  }
  return files;
}

export async function uploadCanvasFileMedia(keys, upload, {
  files, signal, uploadedByKey, failedByKey, isLive, onProgress,
}) {
  const remaining = keys.values();
  async function worker() {
    for (const key of remaining) {
      signal?.throwIfAborted();
      if (isLive && !isLive(key)) continue;
      const file = files.get(key);
      try {
        const asset = await upload(file, file.type.split('/')[0], { signal });
        signal?.throwIfAborted();
        uploadedByKey.set(key, asset);
      } catch (error) {
        signal?.throwIfAborted();
        failedByKey.set(key, error);
      }
      onProgress?.();
    }
  }
  await Promise.all(Array.from({ length: CANVAS_IMPORT_UPLOAD_CONCURRENCY }, worker));
}

// 顶层媒体由 readCanvasDocument 放入 documentMedia，嵌套位置仍按原路径写入。
function fillInputs(node, positions, uploadedByKey) {
  let data = { ...node.data };
  for (const { path, mediaKey } of positions) {
    const asset = uploadedByKey?.get(mediaKey);
    const identity = uploadedByKey ? { assetId: asset.assetId } : null;
    if (path.length) data = assignInput(data, path, identity);
    else {
      data.documentMedia = identity;
      data.asset = null;
      if (asset) data.resultAssetViews = { [asset.assetId]: asset };
    }
  }
  return { ...node, data };
}

export function previewCanvasFileNodes(plan, previews) {
  return Array.from(plan.values(), ({ node, positions, outputs }) => {
    const draft = fillInputs(node, positions);
    const last = outputs.at(-1);
    if (node.type === 'text' && last) draft.data.content = last.text;
    const key = last ? last.mediaKey : positions.find(({ path }) => !path.length)?.mediaKey;
    if (key) draft.data.asset = previews.get(key);
    draft.data.pendingCanvasUpload = { owner: 'canvas-file', asset: { uploadStatus: 'uploading' } };
    return draft;
  });
}

export function completeCanvasFileNode(node, { positions, outputs }, uploadedByKey) {
  const ready = fillInputs(node, positions, uploadedByKey);
  delete ready.data.pendingCanvasUpload;
  const [projected] = restoreCanvasNodeStates([ready]);
  return outputs.reduce((target, output) => {
    if (output.text !== undefined) return stageCanvasResult(target, { text: output.text });
    if (output.mediaKey) {
      const asset = uploadedByKey.get(output.mediaKey);
      return stageCanvasResult(target, { assetId: asset.assetId }, asset);
    }
    const identity = getCanvasMediaIdentity(output);
    return stageCanvasResult(target, identity, { ...identity, asset_type: node.type,
      ...(identity.assetId ? { asset_id: identity.assetId } : { liveMaterialAssetId: identity.materialId }),
    });
  }, projected);
}

/** 保留独立准备入口的原始节点 ID，供既有调用方按需合并。 */
export async function prepareCanvasFileImport(file, upload, { signal, current, viewport } = {}) {
  const { plan, referencedKeys } = validateCanvasFileImport(file, current, viewport);
  signal?.throwIfAborted();
  const files = decodeCanvasFileMedia(file.media, referencedKeys);
  const uploadedByKey = new Map(), failedByKey = new Map();
  await uploadCanvasFileMedia(referencedKeys, upload, {
    files, signal, uploadedByKey, failedByKey,
  });
  if (failedByKey.size) throw failedByKey.values().next().value;
  return Array.from(plan.values(), (item) => completeCanvasFileNode(item.source, item, uploadedByKey));
}
