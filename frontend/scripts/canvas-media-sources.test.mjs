import test from 'node:test';
import assert from 'node:assert/strict';
import { getCanvasOriginalImage, getCanvasImagePreview, getCanvasVideoPoster } from '../src/components/canvas/CanvasMediaSources.js';
import { prepareCanvasMediaAsset } from '../src/components/canvas/CanvasMediaSize.js';
import { normalizeCanvasGenerationRecord, getCanvasGenerationImportAsset } from '../src/utils/canvasGenerationHistoryAdapter.js';
import { toCanvasAsset } from '../src/components/canvas/CanvasAssets.js';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

test('卡片优先缩略图，兼容预览图及缺失回退，保留原文件', () => {
  const asset = { thumbnail_url: '/thumb.jpg', previewUrl: '/preview.jpg', url: '/original.jpg' };
  assert.equal(getCanvasImagePreview(asset), '/thumb.jpg');
  assert.equal(getCanvasImagePreview({ preview_url: '/preview.jpg', url: '/original.jpg' }), '/preview.jpg');
  assert.equal(getCanvasImagePreview({ url: '/original.jpg' }), '/original.jpg');
  assert.equal(asset.url, '/original.jpg');
  assert.equal(getCanvasVideoPoster({ thumbnail_url: '/thumb.jpg', posterUrl: '/poster.jpg', url: '/video.mp4' }), '/thumb.jpg');
  assert.equal(getCanvasVideoPoster({ url: '/video.mp4' }), undefined);
  const imported = toCanvasAsset({ assetType: 'video', fileUrl: '/video.mp4', url: '/thumb.jpg' }, 'video');
  assert.equal(imported.url, '/video.mp4');
  assert.equal(getCanvasVideoPoster(imported), '/thumb.jpg');
});

test('画布历史导入按原图测量图片，视频只探测封面，保留原件和缩略图', async (t) => {
  const previous = globalThis.Image;
  const requests = [];
  globalThis.Image = class {
    set src(value) {
      requests.push(value);
      this.naturalWidth = 1600;
      this.naturalHeight = 900;
      queueMicrotask(() => this.onload());
    }
  };
  t.after(() => { if (previous === undefined) delete globalThis.Image; else globalThis.Image = previous; });
  for (const mediaType of ['image', 'video']) {
    const record = normalizeCanvasGenerationRecord({
      historyId: 'h', assetId: 'a', mediaType, available: true,
      preview: { originalUrl: '/' + mediaType, thumbnailUrl: '/thumb.jpg' },
    });
    const asset = getCanvasGenerationImportAsset(record.asset);
    const prepared = await prepareCanvasMediaAsset(toCanvasAsset(asset, mediaType));
    assert.equal(prepared.url, '/' + mediaType);
    assert.equal(prepared.thumbnailUrl, '/thumb.jpg');
    assert.equal(prepared.width, 1600);
    assert.equal(prepared.height, 900);
  }
  assert.deepEqual(requests, ['/image', '/thumb.jpg']);
});

test('选中不加载或播放，明确点击播放后才加载并播放', () => {
  const source = readFileSync(new URL('../src/components/canvas/CanvasVideoPlayer.jsx', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('  const videoRef'), source.indexOf('  return <div'));
  let loads = 0;
  let plays = 0;
  const video = { getAttribute: () => video.src, load: () => loads++, play: async () => plays++, pause() {} };
  const createPlayer = (effects) => vm.runInNewContext('(function(src, poster, active) {' + body + '; return { videoRef, startFromCenterButton }; })', {
    useCanvasVideoAutoplay: () => {},
    useRef: (current) => ({ current }), useEffect: (effect) => { effects.push(effect); },
    useMediaPlayback: ref => ({ pause: () => ref.current?.pause(), play: (options) => ref.current?.play(options) }),
    document: { addEventListener: () => {}, removeEventListener: () => {} },
    window: { addEventListener: () => {}, removeEventListener: () => {} },
    hasBlockingDialog: () => false,
  });
  const inactiveEffects = [];
  const inactive = createPlayer(inactiveEffects)('/original.mp4', undefined, false);
  inactive.videoRef.current = video;

  assert.equal(video.src, undefined);
  assert.equal(loads, 0);
  assert.equal(plays, 0);
  const activeEffects = [];
  const active = createPlayer(activeEffects)('/original.mp4', undefined, true);
  active.videoRef.current = video;

  assert.equal(video.src, undefined);
  assert.equal(loads, 0);
  assert.equal(plays, 0);
  active.startFromCenterButton();
  assert.equal(video.src, '/original.mp4');
  assert.equal(loads, 1);
  assert.equal(plays, 1);
});

test('详情优先原图及文件地址，卡片继续使用缩略图', () => {
  for (const key of ['originalUrl', 'original_url', 'fileUrl', 'file_url', 'persistentUrl', 'uploaded_url']) {
    const asset = { [key]: '/full.png', url: '/preview.webp', thumbnailUrl: '/thumb.webp' };
    assert.equal(getCanvasOriginalImage(asset), '/full.png');
    assert.equal(getCanvasImagePreview(asset), '/thumb.webp');
  }
});
