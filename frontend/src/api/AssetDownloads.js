import { makeZip } from 'client-zip';
import { assertAuthSessionGeneration, getAuthRequestSignal, getAuthSessionGeneration, requestJson } from './request.js';

export function apiResolveAssetDownload(source, { signal } = {}) {
  return requestJson('/api/v1/downloads/resolve', { method: 'POST', body: { source }, signal });
}

export function apiGetAssetDownloadManifest(input, { signal } = {}) {
  const { items, dramaProjectId } = input;
  if ((items === undefined) === (dramaProjectId === undefined)) {
    throw new Error('请选择指定文件或整个项目作为下载来源');
  }
  return requestJson('/api/v1/downloads/manifest', {
    method: 'POST',
    body: dramaProjectId === undefined ? { items } : { dramaProjectId },
    signal,
  });
}

async function readCos(file, signal) {
  signal.throwIfAborted();
  const url = new URL(file.downloadUrl);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('文件下载地址无效');
  try {
    const response = await fetch(url.href, { credentials: 'omit', cache: 'no-store', signal });
    signal.throwIfAborted();
    return response;
  } catch (error) {
    signal.throwIfAborted();
    throw new Error(`读取「${file.name}」失败，请检查网络后重试`, { cause: error });
  }
}

async function openOriginal(file, signal) {
  let response = await readCos(file, signal);
  if (response.status === 403) {
    await response.body?.cancel().catch(() => {});
    const renewed = await apiResolveAssetDownload(file.source, { signal });
    if (renewed.assetId !== file.assetId || renewed.size !== file.size) {
      throw new Error(`「${file.name}」已变化，请重新选择文件`);
    }
    response = await readCos({ ...file, downloadUrl: renewed.downloadUrl }, signal);
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`下载「${file.name}」失败（${response.status}）`);
  }
  return response.body;
}

function readOriginal(file, signal, onBytes) {
  let counted = 0;
  const verifyLength = new TransformStream({
    transform(chunk, stream) {
      counted += chunk.byteLength;
      if (counted > file.size) throw new Error(`「${file.name}」的实际字节数超过清单`);
      stream.enqueue(chunk);
      onBytes(chunk.byteLength);
    },
    flush() {
      if (counted !== file.size) throw new Error(`「${file.name}」的实际字节数与清单不符`);
    },
  });
  return openOriginal(file, signal).then(body => body.pipeThrough(verifyLength, { signal }));
}

function validateManifest({ directories, files }) {
  const paths = new Set();
  for (const { path } of [...directories, ...files]) {
    if (typeof path !== 'string' || new TextEncoder().encode(path).length > 240
      || /[\\:\p{Cc}]/u.test(path) || path.split('/').some(segment => !segment || segment === '.' || segment === '..')
      || paths.has(path)) {
      throw new Error('下载清单包含无效的 ZIP 路径');
    }
    paths.add(path);
  }
}

function createProgress(files, directoryCount, onProgress) {
  const progress = {
    totalBytes: files.reduce((total, file) => {
      if (!Number.isSafeInteger(file.size) || file.size < 0) throw new Error('下载清单中的文件大小无效');
      return total + file.size;
    }, 0),
    totalEntries: files.length + directoryCount,
    processedBytes: 0,
    processedEntries: 0,
  };
  const report = () => onProgress?.({ ...progress });
  report();
  return {
    onBytes(bytes) { progress.processedBytes += bytes; report(); },
    onEntry() { progress.processedEntries++; report(); },
  };
}

async function* zipEntries({ directories, files }, signal, progress) {
  for (const { path } of directories) {
    signal.throwIfAborted();
    yield { name: `${path}/` };
    progress.onEntry();
  }
  for (const file of files) {
    signal.throwIfAborted();
    const input = await readOriginal(file, signal, progress.onBytes);
    yield { name: file.path, input, size: file.size };
    progress.onEntry();
  }
}

async function writeStage(stream, writable, signal, controller) {
  const reader = stream.getReader();
  const writer = writable.getWriter();
  try {
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      await writer.write(value);
    }
    signal.throwIfAborted();
    await writer.close();
  } catch (error) {
    // Cancel pending COS reads before awaiting cancel on the ZIP generator.
    controller.abort();
    await Promise.allSettled([reader.cancel(error), writer.abort(error)]);
    throw error;
  } finally {
    reader.releaseLock();
    writer.releaseLock();
  }
}

// The output is staged and becomes downloadable only after the stream closes successfully.
export async function prepareAssetDownload({ source, items, dramaProjectId, archiveName = 'Mio 资产.zip' }, {
  signal: callerSignal, createStage, onProgress,
}) {
  const controller = new AbortController();
  const signal = getAuthRequestSignal(callerSignal ? AbortSignal.any([callerSignal, controller.signal]) : controller.signal);
  const generation = getAuthSessionGeneration();
  let stage;
  try {
    signal.throwIfAborted();
    if (source !== undefined && (!source || items !== undefined || dramaProjectId !== undefined)) {
      throw new Error('只能选择一种下载来源');
    }
    const manifest = source
      ? { directories: [], files: [{ ...(await apiResolveAssetDownload(source, { signal })), source }] }
      : await apiGetAssetDownloadManifest({ items, dramaProjectId }, { signal });
    const { files, directories } = manifest;
    if (!source) validateManifest(manifest);
    if (!files.length && !directories.length) throw new Error('没有可下载的文件或文件夹');
    const progress = createProgress(files, directories.length, onProgress);
    stage = await createStage();
    signal.throwIfAborted();
    const stream = source
      ? await readOriginal(files[0], signal, progress.onBytes)
      : makeZip(zipEntries(manifest, signal, progress));
    await writeStage(stream, stage.writable, signal, controller);
    if (source) progress.onEntry();
    const file = await stage.getFile();
    signal.throwIfAborted();
    assertAuthSessionGeneration(generation);
    return { file, name: source ? files[0].name : archiveName, stage };
  } catch (error) {
    controller.abort();
    await stage?.writable.abort().catch(() => {});
    await stage?.remove().catch(() => {});
    throw error;
  }
}
