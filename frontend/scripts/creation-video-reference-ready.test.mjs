import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { mockFetch } from './lib/mio-contract-harness.mjs';
import { waitForCreationVideoImages } from '../src/api/CreationVideoReferences.js';

class DeferredImage {
  static instances = [];
  naturalWidth = 100;
  naturalHeight = 100;
  constructor() { DeferredImage.instances.push(this); }
}

test('原图加载完成之前必须等待', async () => {
  let ready = false;
  const pending = waitForCreationVideoImages([{ url: '/uploads/image.png' }], { ImageClass: DeferredImage, retries: 0 })
    .then(() => { ready = true; });
  await Promise.resolve();
  assert.equal(ready, false);
  DeferredImage.instances.at(-1).onload();
  await pending;
  assert.equal(ready, true);
});

test('加载失败、超时和取消均阻止继续', async () => {
  let pending = waitForCreationVideoImages([{ url: '/image.png' }], { ImageClass: DeferredImage, retries: 0 });
  DeferredImage.instances.at(-1).onerror();
  await assert.rejects(pending, /加载失败/);
  await assert.rejects(waitForCreationVideoImages([{ url: '/image.png' }], { ImageClass: DeferredImage, timeoutMs: 1, retries: 0 }), /超时/);
  const controller = new AbortController();
  pending = waitForCreationVideoImages([{ url: '/image.png' }], { ImageClass: DeferredImage, signal: controller.signal, retries: 0 });
  const image = DeferredImage.instances.at(-1);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  image.onload(); // 取消等待者不破坏共享读取。
});

test('缺失或伪造的本地地址不能作为原图', async () => {
  for (const url of ['', 'blob:expired', 'data:image/png;base64,abc']) {
    await assert.rejects(waitForCreationVideoImages([{ url }]), /可用原图/);
  }
  await assert.rejects(waitForCreationVideoImages([{ assetId: 'asset-1' }]), /可用原图/);
  await assert.rejects(waitForCreationVideoImages([{ url: 'asset://provider' }]), /可用原图/);
});

const source = readFileSync(new URL('../src/utils/creationDetailAdapter.js', import.meta.url), 'utf8')
  .replace(/^import .*;$/mg, '').replace(/export /g, '');
const adapter = runInNewContext(source + '\n({normalizeCreationVideoDetailMedia,buildCreationVideoReeditPrefill})', { normalizeImageUrl: (url) => url });

test('重新编辑保留原图、预览和资产编号，清空旧首尾帧', () => {
  const media = adapter.normalizeCreationVideoDetailMedia({ asset_bindings: [
    { asset_type: 'image', asset_id: 'asset-1', url: '/original.png', preview_url: '/preview.avif' },
  ] });
  const prefill = adapter.buildCreationVideoReeditPrefill({ refMode: 'all' }, media);
  assert.equal(prefill.files[0].url, '/original.png');
  assert.equal(prefill.files[0].previewUrl, '/preview.avif');
  assert.equal(prefill.files[0].assetId, 'asset-1');
  assert.equal(prefill.firstFrameFile, null);
  assert.equal(prefill.lastFrameFile, null);
});

test('只有预览的历史素材不把预览当原图', () => {
  const media = adapter.normalizeCreationVideoDetailMedia({ asset_bindings: [
    { asset_type: 'image', preview_url: '/preview.png' },
  ] }, { preferOriginalImageUrl: true });
  const file = adapter.buildCreationVideoReeditPrefill({}, media).files[0];
  assert.equal(file.url, '');
  assert.equal(file.previewUrl, '/preview.png');
});

const { prepareWorkbenchReferences } = await import('../src/api/WorkbenchReferences.js');

test('参考媒体上传前像素校验受理失败时不开始上传', async () => {
  const calls = mockFetch([]);
  const png = new File(['png'], 'frame.png', { type: 'image/png' });
  await assert.rejects(prepareWorkbenchReferences('video', [{ mediaType: 'image', slot: 'firstFrame', file: png }], {
    preflight: async entries => { assert.equal(entries[0].file, png); throw new Error('尺寸太大'); },
  }), /尺寸太大/);
  assert.equal(calls.length, 0);
});

test('仅 URL 的参考项不可冒充资产；超过 3600 万像素在浏览器本地被阻止', async () => {
  class LargeImage extends DeferredImage { naturalWidth = 6001; naturalHeight = 6000; }
  const result = waitForCreationVideoImages([{ url: '/orig.png' }], { retries: 0, ImageClass: LargeImage });
  DeferredImage.instances.at(-1).onload();
  await assert.rejects(result, /3600 万像素/);
  await assert.rejects(prepareWorkbenchReferences('video', [{ mediaType: 'image', available: false, url: '/preview' }]), /不可用/);
});
