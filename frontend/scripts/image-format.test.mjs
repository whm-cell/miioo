import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, after } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { ALLOWED_IMAGE_EXTS, getCreationAcceptAttr } from '../src/components/creation/CreationFileUtils.js';
import { downloadImageBlob } from '../src/utils/downloadBlob.js';
import { normalizeConversationTurn } from '../src/api/CreationConversationAdapter.js';

const server = await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: 'custom' });
after(() => server.close());
const { apiUploadMediaAsset } = await server.ssrLoadModule('/src/api/MediaAssets.js');
const { apiPrepareAvatar } = await server.ssrLoadModule('/src/api/user.js');
const { default: Results } = await server.ssrLoadModule('/src/components/creation/CreationConversationResults.jsx');
const { default: Card } = await server.ssrLoadModule('/src/components/creation/CreationImageResultCard.jsx');
const { downloadLocalImage } = await server.ssrLoadModule('/src/stores/LocalImageEdits.js');
const { downloadUrlWithFeedback } = await server.ssrLoadModule('/src/utils/downloadFeedback.js');
const png = Buffer.from('89504e470d0a1a0a', 'hex');
const jpeg = Buffer.from('ffd8ff', 'hex');
const webp = 'RIFF1234WEBP';
const avif = '\0\0\0\x18ftypmif1\0\0\0\0avifmif1';

function mockUploads(t) {
  const tickets = [], puts = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/uploads')) {
      tickets.push(JSON.parse(options.body));
      return Response.json({ assetId: 'a', uploadUrl: 'https://test.invalid/put', uploadHeaders: {} });
    }
    if (options.method === 'PUT') { puts.push(options.body); return new Response(null); }
    if (url.endsWith('/complete')) return Response.json({ assetId: 'a', status: 'ready', contentType: tickets.at(-1).contentType });
    if (url.endsWith('/avatar/normalize')) return Response.json({ avatarAssetId: 'normalized' });
    assert.fail(url);
  });
  return { tickets, puts };
}

test('直传按魔数签发票据，保留字节，缺少 MIME 可恢复，GIF 仍走头像规范化', async t => {
  const { tickets, puts } = mockUploads(t);
  for (const [bytes, name, type, filename, contentType] of [
    [png, 'a.jpg', 'image/jpeg', 'a.png', 'image/png'],
    [jpeg, 'a.png', 'image/png', 'a.jpg', 'image/jpeg'],
    [webp, 'a', '', 'a.webp', 'image/webp'],
    ['GIF87a', 'a.png', 'image/png', 'a.gif', 'image/gif'],
    ['GIF89a', 'a.gif', 'image/gif', 'a.gif', 'image/gif'],
  ]) {
    const file = new File([bytes], name, { type });
    if (contentType === 'image/gif') assert.equal(await apiPrepareAvatar(file), 'normalized');
    else await apiUploadMediaAsset(file);
    assert.deepEqual(tickets.at(-1), { filename, contentType, size: file.size, uploadLease: true });
    assert.equal(puts.at(-1).type, contentType);
    assert.equal(puts.at(-1).name, filename);
    assert.deepEqual(await puts.at(-1).arrayBuffer(), await file.arrayBuffer());
  }
  for (const type of ['video/mp4', 'audio/wav', 'application/pdf']) {
    const file = new File([png], 'data', { type });
    await apiUploadMediaAsset(file);
    assert.equal(puts.at(-1), file);
  }
});

test('上传保留名称中的点号和版本号，只替换已知图片后缀', async t => {
  const { tickets, puts } = mockUploads(t);
  for (const name of ['Mr.K', '机甲MK.2', 'concept.v2', 'concept.v2.JPEG']) {
    await apiUploadMediaAsset(new File([png], name, { type: 'image/png' }));
  }
  const expected = ['Mr.K.png', '机甲MK.2.png', 'concept.v2.png', 'concept.v2.png'];
  assert.deepEqual(tickets.map(ticket => ticket.filename), expected);
  assert.deepEqual(puts.map(file => file.name), expected);
});

test('静态 AVIF 以 PNG 上传，同一 File 和归一化结果不重复解码', async t => {
  const { tickets, puts } = mockUploads(t);
  let decoded = 0, closed = 0;
  globalThis.createImageBitmap = async blob => {
    assert.equal(blob.type, 'image/avif');
    decoded++;
    return { width: 4, height: 5, close() { closed++; } };
  };
  globalThis.document = { createElement: tag => {
    assert.equal(tag, 'canvas');
    return { getContext: () => ({ drawImage() {} }), toBlob(callback, type) {
      assert.deepEqual([this.width, this.height, type], [4, 5, 'image/png']);
      callback(new Blob([png], { type }));
    } };
  } };
  t.after(() => { delete globalThis.createImageBitmap; delete globalThis.document; });
  const file = new File([avif], 'ref.png', { type: 'image/png' });
  const read = t.mock.method(file, 'slice');
  await Promise.all([apiUploadMediaAsset(file), apiUploadMediaAsset(file)]);
  assert.equal(read.mock.callCount(), 1);
  const again = t.mock.method(puts[0], 'slice');
  await apiUploadMediaAsset(puts[0]);
  assert.equal(again.mock.callCount(), 0);
  assert.equal(decoded, 1);
  assert.equal(closed, 1);
  assert.deepEqual(tickets[0], { filename: 'ref.png', contentType: 'image/png', size: png.length, uploadLease: true });
  assert.deepEqual(Buffer.from(await puts[0].arrayBuffer()), png);
  await apiUploadMediaAsset(new File([avif], 'still.avif', { type: 'image/avif' }));
  assert.equal(tickets.at(-1).filename, 'still.png');
});

test('序列品牌、解码失败与损坏图在申请上传前报文件名', async t => {
  const { tickets } = mockUploads(t);
  globalThis.createImageBitmap = async () => { throw Error('decode'); };
  t.after(() => { delete globalThis.createImageBitmap; });
  for (const [bytes, name, message] of [
    [avif.replace('mif1', 'avis'), 'seq.png', /seq.png.*动态/],
    [avif.slice(0, -4) + 'avis', 'seq2.png', /seq2.png.*动态/],
    [avif, 'bad.avif', /bad.avif.*解码/], ['not an image', '损坏.jpg', /损坏.jpg/],
    ['', '空.png', /空.png/],
  ]) await assert.rejects(apiUploadMediaAsset(new File([bytes], name, { type: 'image/png' })), message);
  assert.deepEqual(tickets, []);
});

test('ftyp 第 32 字节之后的 avis 仍在解码和签发票据前拒绝，不越过箱体边界', async t => {
  const { tickets } = mockUploads(t);
  let decoded = 0;
  globalThis.createImageBitmap = async () => { decoded++; throw Error('decode'); };
  t.after(() => { delete globalThis.createImageBitmap; });
  const prefix = '\0\0\0\x24ftypavif\0\0\0\0mif1miafMA1BMA1A';
  assert.equal(prefix.length, 32);
  const file = new File([prefix, 'avis'], 'late-brand.png', { type: 'image/png' });
  await assert.rejects(apiUploadMediaAsset(file), /late-brand.png.*动态 AVIF/);
  assert.equal(decoded, 0);
  assert.deepEqual(tickets, []);
  const outside = new File([prefix, 'mif1avis'], 'still.avif', { type: 'image/avif' });
  await assert.rejects(apiUploadMediaAsset(outside), /still.avif.*解码/);
  assert.equal(decoded, 1);
  await assert.rejects(apiUploadMediaAsset(new File([prefix], 'truncated.avif')), /truncated.avif.*损坏/);
  assert.equal(decoded, 1);
  assert.deepEqual(tickets, []);
});

test('创作选图仅开放可直传或可转 PNG 格式，失败卡片显示原因及错误码对应提示', () => {
  assert.deepEqual(ALLOWED_IMAGE_EXTS, ['.jpg', '.jpeg', '.png', '.webp', '.avif']);
  assert.equal(getCreationAcceptAttr('image'), ALLOWED_IMAGE_EXTS.join(','));
  const failed = { status: 'failed', errorCode: 'IMAGE_INPUT_INVALID' };
  const turn = { id: 't', sessionId: 's', sequence: 1, requestId: 'r', state: 'failed', mediaType: 'image', input: {} };
  for (const [errorMessage, expected] of [[undefined, /图片参数无效/], ['参考图格式不匹配', /参考图格式不匹配/]]) {
    const slot = { ...failed, id: 'c', type: 'image', index: 0, errorMessage };
    assert.match(renderToStaticMarkup(createElement(Card, slot)), expected);
    for (const cards of [[slot], [{ ...slot, errorCode: undefined, errorMessage: undefined }], []]) {
      const snapshot = normalizeConversationTurn({ ...turn, cards, errorMessage, errorCode: failed.errorCode });
      assert.match(renderToStaticMarkup(createElement(Results, { turn: snapshot })), expected);
    }
  }
});

// Exercise the actual page callbacks with their network and feedback dependencies isolated.
const source = name => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');
function callback(code, expression, deps) {
  return new Function(...Object.keys(deps), code + '\nreturn ' + expression)(...Object.values(deps));
}
function captureDownloads(t) {
  const names = [];
  globalThis.document = { createElement: () => ({ click() { names.push(this.download); } }),
    body: { appendChild() {}, removeChild() {} } };
  globalThis.window = { setTimeout: fn => fn() };
  t.after(() => { delete globalThis.document; delete globalThis.window; });
  return names;
}

test('未命中魔数时按去除空白及参数的 MIME 下载 HEIC', async t => {
  const names = captureDownloads(t);
  await downloadImageBlob(new Blob(['payload'], { type: 'image/heic ; charset=binary' }), 'photo.jpg');
  assert.deepEqual(names, ['photo.heic']);
});

test('主体列表、候选图、本地编辑、图片详情保存实际后缀，文件头优先于错误 MIME', async t => {
  const names = captureDownloads(t);
  let blob;
  t.mock.method(globalThis, 'fetch', async () => new Response(blob));
  const deps = { startDownloadFeedback: () => ({ complete() {}, fail: assert.fail }),
    apiDownloadSubjectImage: async () => blob, apiGetSubjectImages: async () => [{ id: 'i' }],
    downloadImageBlob, downloadUrlWithFeedback, chars: [{ id: 'a', name: '甲.jpg' }],
    scenes: [], props: [], projectId: 'p', projectName: '剧' };
  const page = source('pages/SubjectPage.jsx');
  const list = callback(page.slice(page.indexOf('function sanitizeDownloadPart'), page.indexOf('const INITIAL_CHARS'))
    + page.slice(page.indexOf('const handleDownloadSubjectImage ='), page.indexOf('const handleDeleteSubject =')),
    'handleDownloadSubjectImage', deps);
  const actions = source('components/subject/SubjectImageActions.js');
  const create = callback(actions.slice(actions.indexOf('export function createSubjectImageActionHandlers')).replace('export ', ''),
    'createSubjectImageActionHandlers', deps);
  const modal = source('components/ImageDetailModal.jsx');
  const detail = callback(modal.slice(modal.indexOf('async function downloadImage'), modal.indexOf('export default function ImageDetailModal')), 'downloadImage', deps);
  for (const [data, type, ext] of [[png, 'image/jpeg', 'png'], [jpeg, '', 'jpg'], [webp, 'image/png', 'webp'],
    [avif, 'image/png', 'avif'], ['payload', 'image/webp', 'webp']]) {
    blob = new Blob([data], { type });
    await list('a');
    await create({ triggerBlobDownload: downloadImageBlob }).handleDownload('i');
    await Promise.all([downloadLocalImage({ id: 'edit', url: '/image' }), detail('/image')]);
    assert.deepEqual(names.splice(0).sort(), ['剧_角色_甲', 'subject-image-i', 'edit', 'creation'].map(n => n + '.' + ext).sort());
  }
  blob = new Blob([png]);
  for (const name of ['Mr.K', '机甲MK.2', 'concept.v2']) {
    deps.chars[0].name = name;
    await list('a');
  }
  assert.deepEqual(names, ['剧_角色_Mr.K.png', '剧_角色_机甲MK.2.png', '剧_角色_concept.v2.png']);
});
