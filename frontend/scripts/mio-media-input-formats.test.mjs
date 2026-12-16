import assert from 'node:assert/strict';
import test from 'node:test';
import { mockFetch } from './lib/mio-contract-harness.mjs';
import {
  BASE_UPLOAD_TYPES, MEDIA_FORMATS, buildAcceptFromMimes, checkAssetFormatCompatibility,
  fileContentType, formatMimeLabel, isPlaceholderImageFormat,
} from '../src/utils/MediaInputFormats.js';
import {
  apiGetPersonalLibraryUploadPolicy, apiStartPersonalLibraryUploads,
  personalLibraryUploadMetadata, putPersonalLibraryUpload,
} from '../src/api/AssetLibrary.js';

const policy = { maxBytes: 7, items: MEDIA_FORMATS };

test('19 种原件格式对应规范 MIME、带点后缀和简称', () => {
  const labels = ['JPG', 'PNG', 'WebP', 'GIF', 'TIFF', 'BMP', 'HEIC', 'HEIF', 'MP4', 'MOV',
    'WebM', 'MKV', 'AVI', 'MP3', 'WAV', 'M4A', 'FLAC', 'AAC', 'OGG'];
  assert.deepEqual(MEDIA_FORMATS.map(item => formatMimeLabel(item.contentType)), labels);
  assert.equal(BASE_UPLOAD_TYPES.length, 7);
  for (const { contentType, extensions, label } of MEDIA_FORMATS) {
    for (const ext of extensions) {
      const name = '素材' + ext.toUpperCase();
      assert.equal(fileContentType({ name, type: '' }), contentType);
      assert.equal(formatMimeLabel(name), label);
      assert.equal(isPlaceholderImageFormat('', name), ['HEIC', 'HEIF'].includes(label));
    }
  }
  assert.equal(isPlaceholderImageFormat('image/heic', 'renamed.png'), true);
  assert.equal(isPlaceholderImageFormat('image/heif'), true);
  assert.equal(isPlaceholderImageFormat('image/bmp'), false);
});

test('动态策略只签发当前扩展名和大小，签名与 COS 均使用规范 MIME', async () => {
  const calls = mockFetch([policy]);
  const result = await apiGetPersonalLibraryUploadPolicy({});
  assert.equal(calls[0].url, '/api/v1/personal-library/upload-policy');
  const jpegOnly = { ...policy, items: [{ ...result.items[0], extensions: ['.jpeg'] }] };
  assert.throws(() => personalLibraryUploadMetadata({ name: 'a.jpg', size: 1 }, jpegOnly), /格式/);
  assert.throws(() => personalLibraryUploadMetadata({ name: 'a.jpeg', size: 8 }, jpegOnly), /7 字节/);
  assert.throws(() => personalLibraryUploadMetadata({ name: 'a.jpg', type: 'video/mp4', size: 1 }, policy), /格式/);
  assert.throws(() => personalLibraryUploadMetadata({ name: 'a.jpg', size: 1 }, null), /策略/);
  for (const [name, type, contentType] of [
    ['a.wav', 'audio/x-wav', 'audio/wav'], ['a.mp3', 'audio/mp3', 'audio/mpeg'],
    ['a.m4a', 'audio/x-m4a', 'audio/mp4'], ['a.m4a', 'audio/m4a', 'audio/mp4'],
    ['a.JPG', 'image/jpg', 'image/jpeg'], ['a.mov', '', 'video/quicktime'],
  ]) {
    const file = new File(['content'], name, { type });
    const signing = { uploadUrl: 'https://cos.invalid/test' };
    const transfers = mockFetch([{ items: [signing] }, () => new Response(null)]);
    await apiStartPersonalLibraryUploads({ files: [file], policy });
    assert.deepEqual(JSON.parse(transfers[0].options.body).files, [{ filename: name, contentType, size: 7 }]);
    await putPersonalLibraryUpload(file, signing, { policy });
    const { body } = transfers[1].options;
    assert.notEqual(body, file);
    assert.equal(body.type, contentType);
    assert.equal(await body.text(), 'content');
  }
});

test('自定义无约束、显式空集、原件优先、签名 URL 推断与拒绝文案', () => {
  const webp = { contentType: 'image/webp', name: 'renamed.PNG' };
  for (const list of [null, undefined, ['image/webp']]) {
    assert.deepEqual(checkAssetFormatCompatibility(webp, list), { allowed: true });
  }
  for (const list of [[], ['image/png']]) {
    assert.deepEqual(checkAssetFormatCompatibility(webp, list), { allowed: false, reason: '当前模型不支持 WebP' });
  }
  assert.equal(checkAssetFormatCompatibility({ originalUrl: '/file.MOV?key=1' }, ['video/mp4']).reason, '当前模型不支持 MOV');
  assert.equal(checkAssetFormatCompatibility({ contentType: 'video/x-matroska' }, []).reason, '当前模型不支持 MKV');
  assert.equal(checkAssetFormatCompatibility({ name: 'a.jpg', type: 'video/mp4' }, ['image/jpeg']).allowed, false);
  assert.equal(buildAcceptFromMimes(undefined, 'image/*'), 'image/*');
  assert.equal(buildAcceptFromMimes([], 'image/*'), '');
  assert.equal(buildAcceptFromMimes(['image/jpeg']), 'image/jpeg,.jpg,.jpeg');
});
