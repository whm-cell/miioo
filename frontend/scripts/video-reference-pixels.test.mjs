import test from 'node:test';
import { mockFetch, request } from './lib/mio-contract-harness.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { assertVideoReferencePixels } from '../src/utils/VideoReferencePixels.js';
import { waitForCreationVideoImages } from '../src/api/CreationVideoReferences.js';

function imageClass(width, height, failures = 0) {
  return class {
    static calls = 0;
    naturalWidth = width;
    naturalHeight = height;
    set src(url) {
      if (!url) return;
      this.constructor.calls++;
      queueMicrotask(() => {
        if (failures-- > 0) this.onerror?.();
        else this.onload?.();
      });
    }
  };
}

test('3600万恰好允许，超过一像素也拦截', async () => {
  await assertVideoReferencePixels('/exact.png', '首帧', { ImageClass: imageClass(6000, 6000) });
  await assert.rejects(assertVideoReferencePixels('/over.png', '尾帧', { ImageClass: imageClass(36000001, 1) }), /尾帧.*超过 3600 万/);
});

test('缓存成功结果、合并并发，同地址变化以外的新图重新读取', async () => {
  const ImageClass = imageClass(100, 100);
  await Promise.all([1, 2, 3].map(() => assertVideoReferencePixels('/cache.png', '', { ImageClass })));
  await assertVideoReferencePixels('/cache.png', '', { ImageClass });
  assert.equal(ImageClass.calls, 1);
  await assertVideoReferencePixels('/changed.png', '', { ImageClass });
  assert.equal(ImageClass.calls, 2);
});

test('临时失败自动重试，持续失败不缓存，下一次可恢复', async () => {
  const ImageClass = imageClass(100, 100, 1);
  await assertVideoReferencePixels('/retry.png', '', { ImageClass });
  assert.equal(ImageClass.calls, 2);
  const RecoveringImage = imageClass(100, 100, 2);
  await assert.rejects(assertVideoReferencePixels('/recover.png', '', { ImageClass: RecoveringImage }), /无法读取/);
  await assertVideoReferencePixels('/recover.png', '', { ImageClass: RecoveringImage });
  assert.equal(RecoveringImage.calls, 3);
});

test('本地文件尺寸可复用，不同文件对象不能套用旧结果', async () => {
  const ImageClass = imageClass(100, 100);
  const file = new Blob(['image']);
  await assertVideoReferencePixels(file, '', { ImageClass });
  await assertVideoReferencePixels(file, '', { ImageClass });
  await assertVideoReferencePixels(new Blob(['image']), '', { ImageClass });
  assert.equal(ImageClass.calls, 2);
});

const validationSource = readFileSync(new URL('../src/api/VideoReferenceValidation.js', import.meta.url), 'utf8')
  .replace(/^import .*;$/mg, '').replace(/export /g, '').replaceAll('import.meta.env.VITE_API_BASE_URL', "''");
function validator(fetcher, ImageClass, materials = {}) {
  return runInNewContext(validationSource + '\n({validateVideoRequestImages,collectVideoRequestImages})', {
    authFetch: fetcher, normalizeImageUrl: (url) => url, ...materials,
    AbortController, DOMException, URL, setTimeout, clearTimeout,
    assertVideoReferencePixels: (source, label, options) => assertVideoReferencePixels(source, label, { ...options, ImageClass }),
    waitForCreationVideoImages: (refs, opts) => waitForCreationVideoImages(refs, { ...opts, ImageClass }),
  });
}

test('同地址原图内容版本变化重新读取尺寸', async () => {
  const ImageClass = imageClass(100, 100);
  await assertVideoReferencePixels('/version.png', '', { ImageClass, version: 'one' });
  await assertVideoReferencePixels('/version.png', '', { ImageClass, version: 'two' });
  assert.equal(ImageClass.calls, 2);
});

test('主体图、多帧图、不同资产编号均完整收集', () => {
  const refs = validator().collectVideoRequestImages({ reference_images: [{ asset_id: 'a' }, { asset_id: 'b' }],
    subjects: [{ images: ['/subject'] }], multiframe_segments: [{ key_image: '/key' }] });
  assert.equal(refs.length, 4);
});

test('详情临时失败重试一次，权限失败不重试，取消立即结束', async () => {
  let calls = 0;
  const api = validator(async () => ++calls === 1 ? Response.json({}, { status: 503 }) : Response.json({ file_url: '/ok' }), imageClass(1, 1));
  await api.validateVideoRequestImages({ first_frame_asset_id: 'a' });
  assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(validator(async () => { calls++; return Response.json({}, { status: 403 }); }, imageClass(1, 1))
    .validateVideoRequestImages({ first_frame_asset_id: 'a' }), /停止生成/);
  assert.equal(calls, 1);
  const controller = new AbortController();
  const pending = validator(() => new Promise(() => {}), imageClass(1, 1))
    .validateVideoRequestImages({ first_frame_asset_id: 'a' }, { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
});

test('详情超时重试后拦截，不无限等待', async () => {
  let calls = 0;
  await assert.rejects(validator(() => { calls++; return new Promise(() => {}); }, imageClass(1, 1))
    .validateVideoRequestImages({ first_frame_asset_id: 'a' }, { timeoutMs: 2 }), /超时.*停止生成/);
  assert.equal(calls, 2);
});

test('认证引用查原图，不用小尺寸预览，也不改生成身份', async () => {
  const data = { parameters: { references: [{ materialId: 'a' }] } };
  const original = JSON.stringify(data);
  const api = validator(undefined, imageClass(8000, 5000), {
    apiResolveLiveMaterialPreviews: async () => new Map([['a', { available: true, originalUrl: '/original', thumbnailUrl: '/small' }]]),
    apiGetLiveMaterialAsset: async () => ({ assetType: 'image', state: 'active' }),
  });
  await assert.rejects(api.validateVideoRequestImages(data), /超过 3600 万/);
  assert.equal(JSON.stringify(data), original);
});

test('远端无原件的 active 素材和认证视频跳过本地像素校验，旧引用不反查', async () => {
  const data = { parameters: { references: [{ materialId: 'a' }, { materialId: 'v' }] } };
  const ImageClass = imageClass(1, 1);
  const api = validator(() => { throw new Error('unexpected request'); }, ImageClass, {
    apiResolveLiveMaterialPreviews: async () => new Map([
      ['a', { available: true, previewUnavailable: true }], ['v', { available: true, originalUrl: '/video' }],
    ]),
    apiGetLiveMaterialAsset: async id => ({ assetType: id === 'v' ? 'video' : 'image', state: 'active' }),
  });
  await api.validateVideoRequestImages(data);
  assert.equal(ImageClass.calls, 0);
  await assert.rejects(api.validateVideoRequestImages({ reference_images: ['asset://legacy'] }), /重新选择旧认证素材/);
});

test('本站受控下载读取原始文件，外域下载地址禁止携带认证', async () => {
  const calls = [];
  const api = validator(async (url) => { calls.push(url); return new Response(new Blob(['image'])); }, imageClass(1, 1));
  await api.validateVideoRequestImages({ first_frame_url: '/api/media/downloads/a' });
  assert.deepEqual(calls, ['/api/media/downloads/a']);
  await assert.rejects(api.validateVideoRequestImages({ first_frame_url: 'https://external.invalid/api/media/downloads/a' }), /不受信任/);
  assert.equal(calls.length, 1);
});

test('完整收集普通图、资产编号、首尾帧，音视频不作图片校验', () => {
  const { collectVideoRequestImages } = validator();
  const refs = collectVideoRequestImages({
    attachments: [{ asset_type: 'image', url: '/a', asset_id: 'a' }, { asset_type: 'video', url: '/v' }, { asset_type: 'audio', url: '/s' }],
    reference_images: ['/a', '/b'], reference_image_asset_ids: ['a', 'c'], first_frame_url: '/first', last_frame_asset_id: 'last',
  });
  assert.equal(refs.length, 5);
});

test('资产编号优先读取真实原图，不信任小尺寸预览；详情失败不得放行', async () => {
  const calls = [];
  const { validateVideoRequestImages } = validator(async (url) => {
    calls.push(url);
    return Response.json({ file_url: '/original.png', thumbnail_url: '/small.png' });
  }, imageClass(8000, 5000));
  await assert.rejects(validateVideoRequestImages({ attachments: [{ asset_type: 'image', asset_id: 'a', url: '/small.png' }] }), /超过 3600 万/);
  assert.deepEqual(calls, ['/api/assets/a']);
  const failed = validator(async () => Response.json({}, { status: 404 }), imageClass(1, 1));
  await assert.rejects(failed.validateVideoRequestImages({ first_frame_asset_id: 'gone' }), /停止生成/);
});

const { prepareWorkbenchReferences, videoReferenceParameters } = await import('../src/api/WorkbenchReferences.js');
const { apiSubmitWorkbenchVideo } = await import('../src/api/creation.js');
const firstFrameId = '11111111-1111-4111-8111-111111111111';

async function prepareAndSendVideo(ImageClass) {
  const entries = await prepareWorkbenchReferences('video', [{ assetId: firstFrameId, slot: 'firstFrame', mediaType: 'image', previewUrl: '/small.png' }], {
    preflight: originals => waitForCreationVideoImages(originals, { ImageClass, retries: 0 }),
  });
  return apiSubmitWorkbenchVideo({
    requestId: crypto.randomUUID(), modelRef: 'one-video', expectedCapabilitiesVersion: 'current',
    parameters: { mode: 'first_frame', prompt: '走路', ...videoReferenceParameters(entries) },
  });
}

test('工作台原图超过 3600 万像素，签发后拦截生成', async () => {
  request.setAuthSession({ userId: 'video-user', sessionId: 'video-test' });
  const calls = mockFetch([{ assetId: firstFrameId, status: 'ready', downloadUrl: 'https://cos.test/original' }]);
  await assert.rejects(prepareAndSendVideo(imageClass(8000, 5000)), /超过 3600 万/);
  assert.deepEqual(calls.map(call => call.url), ['/api/v1/assets/' + firstFrameId]);
});

test('工作台允许刚好 3600 万像素，首帧保持同一个稳定身份', async () => {
  const calls = mockFetch([{ assetId: firstFrameId, status: 'ready', downloadUrl: 'https://cos.test/original' },
    { id: firstFrameId, state: 'accepted' }]);
  await prepareAndSendVideo(imageClass(6000, 6000));
  assert.equal(calls[1].url, '/api/v1/compute/videos');
  assert.deepEqual(JSON.parse(calls[1].options.body).parameters, { mode: 'first_frame', prompt: '走路', firstFrame: { assetId: firstFrameId } });
});

test('未迁分镜继续在旧提交层做像素校验并保留绑定', async () => {
  const source = readFileSync(new URL('../src/api/storyboard.js', import.meta.url), 'utf8')
    .replace(/^import .*;$/mg, '').replace(/export /g, '').replaceAll('import.meta.env.VITE_API_BASE_URL', "''");
  const data = { first_frame_asset_id: 'asset-original', first_frame_url: '/preview.png' };
  const submissions = [];
  const validation = validator(async () => Response.json({ file_url: '/valid-original.png' }), imageClass(6000, 6000));
  const load = validateVideoRequestImages => runInNewContext(source + '\napiGenerateStoryboardVideo', {
    validateVideoRequestImages, authFetch: async (url, options) => {
      submissions.push({ url, body: JSON.parse(options.body), method: options.method });
      return Response.json({ task_id: 'accepted' });
    },
  });
  await assert.rejects(load(async () => { throw new Error('超过 3600 万'); })('project', 'storyboard', data), /超过 3600 万/);
  assert.equal(submissions.length, 0);
  const result = await load(validation.validateVideoRequestImages)('project', 'storyboard', data);
  assert.equal(result.task_id, 'accepted');
  assert.deepEqual(submissions[0].body, data);
  assert.equal(submissions[0].method, 'POST');
});
