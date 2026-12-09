import test from 'node:test';
import { mockFetch, request } from './lib/mio-contract-harness.mjs';
import assert from 'node:assert/strict';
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

test('同地址原图内容版本变化重新读取尺寸', async () => {
  const ImageClass = imageClass(100, 100);
  await assertVideoReferencePixels('/version.png', '', { ImageClass, version: 'one' });
  await assertVideoReferencePixels('/version.png', '', { ImageClass, version: 'two' });
  assert.equal(ImageClass.calls, 2);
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
