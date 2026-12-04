const STAGING_DIRECTORY = 'mio-download-staging';
const LOCK_PREFIX = 'mio:download-stage:';
const HANDOFF_PREFIX = 'mio:browser-download:';
const HANDOFF_GRACE_MS = 24 * 60 * 60 * 1000;
const STAGE_NAME = /^[0-9a-f-]{36}$/;

async function stagingDirectory(create) {
  const { storage, locks } = globalThis.navigator ?? {};
  if (!storage?.getDirectory || !locks) {
    throw new Error('此浏览器无法安全暂存下载，请更新浏览器后重试');
  }
  const root = await storage.getDirectory();
  return { locks, directory: await root.getDirectoryHandle(STAGING_DIRECTORY, { create }) };
}

async function holdStageLock(locks, key) {
  let unlock;
  let entered;
  const waiting = new Promise(resolve => { entered = resolve; });
  const held = new Promise(resolve => { unlock = resolve; });
  const lease = locks.request(LOCK_PREFIX + key, async () => {
    entered();
    await held;
  });
  await Promise.race([waiting, lease]);
  return async () => {
    unlock();
    await lease;
  };
}

export async function recoverAssetDownloadStages() {
  try {
    const { locks, directory } = await stagingDirectory(false);
    for await (const [key, entry] of directory.entries()) {
      if (entry.kind !== 'file' || !STAGE_NAME.test(key)) continue;
      await locks.request(LOCK_PREFIX + key, { ifAvailable: true }, async (lock) => {
        if (!lock) return;
        const marker = HANDOFF_PREFIX + key;
        const started = Number(localStorage.getItem(marker));
        if (started && Date.now() - started < HANDOFF_GRACE_MS) return;
        await directory.removeEntry(key);
        localStorage.removeItem(marker);
      });
    }
  } catch {
    // The origin may have no staging directory, or browser storage may be disabled.
  }
}

export async function createAssetDownloadStage() {
  const { locks, directory } = await stagingDirectory(true);
  const key = crypto.randomUUID();
  const release = await holdStageLock(locks, key);
  const marker = HANDOFF_PREFIX + key;
  const remove = async () => {
    try {
      await directory.removeEntry(key);
      localStorage.removeItem(marker);
    } finally {
      await release();
    }
  };

  try {
    const handle = await directory.getFileHandle(key, { create: true });
    if (!handle.createWritable) throw new Error('此浏览器无法写入暂存文件，请更新浏览器后重试');
    const writable = await handle.createWritable();
    return {
      writable,
      getFile: () => handle.getFile(),
      remove,
      release,
      markBrowserHandoff: () => localStorage.setItem(marker, String(Date.now())),
    };
  } catch (error) {
    await remove().catch(() => {});
    throw error;
  }
}

export async function saveAssetDownload({ file, name, stage }, { signal, browserOnly = false } = {}) {
  if (!browserOnly && typeof globalThis.showSaveFilePicker === 'function') {
    // The picker must be invoked inside the save click, before any other await.
    const destination = await globalThis.showSaveFilePicker({ suggestedName: name });
    signal?.throwIfAborted();
    await file.stream().pipeTo(await destination.createWritable(), { signal });
    return 'saved';
  }

  stage.markBrowserHandoff();
  // The browser owns the fallback download after this point. Keep the disk snapshot
  // and its object URL until the document closes, so playback-sized files can finish.
  stage.browserUrl ??= URL.createObjectURL(file);
  const anchor = document.createElement('a');
  anchor.href = stage.browserUrl;
  anchor.download = name;
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
  }
  return 'handed-off';
}

export function releaseAssetDownload(output) {
  if (!output) return;
  const { stage } = output;
  // Without a browser completion event, a fallback transfer may be reading after
  // dismissal. A later app visit reaps unlocked stages after the handoff grace period.
  void (stage.browserUrl ? stage.release() : stage.remove()).catch(() => {});
}
