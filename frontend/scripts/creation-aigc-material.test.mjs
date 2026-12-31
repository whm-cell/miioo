import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  normalizeSeedanceCertifiedAsset,
  isSeedanceCertifiedAsset,
} from '../src/components/creation/CreationAssetSelection.js';
import { conversationReferences } from '../src/components/creation/CreationFileUtils.js';
import { useCreationReferenceAvailability } from '../src/components/creation/useCreationReferenceAvailability.js';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';

const AIGC_MATERIAL_ID = '10000000-0000-4000-8000-000000000001';
const AIGC_LIVE_ASSET_ID = '20000000-0000-4000-8000-000000000002';
const LIVE_MATERIAL_ID = '30000000-0000-4000-8000-000000000003';
const VIDEO_MATERIAL_ID = '40000000-0000-4000-8000-000000000004';

const aigcPickerAsset = {
  id: AIGC_MATERIAL_ID,
  liveMaterialAssetId: AIGC_LIVE_ASSET_ID,
  name: 'ceshi/abc.png',
  asset_type: 'image',
  groupId: 'aigc-group',
  groupType: 'AIGC',
  isAigcMaterial: true,
  isSeedanceMaterial: true,
  isSeedanceCertifiedMaterial: true,
  isLiveMaterial: false,
  assetRefUrl: 'asset://provider/reference',
  sourceUrl: 'asset://provider/source',
  fileUrl: 'https://cdn.example.test/abc.png',
  url: 'https://cdn.example.test/abc-preview.png',
  previewUrl: 'https://cdn.example.test/abc-thumb.png',
};

const livePickerAsset = {
  id: LIVE_MATERIAL_ID,
  liveMaterialAssetId: LIVE_MATERIAL_ID,
  name: '真人认证素材',
  asset_type: 'image',
  groupId: 'live-group',
  groupType: 'LivenessFace',
  isLiveMaterial: true,
  isSeedanceMaterial: true,
  isSeedanceCertifiedMaterial: true,
  url: 'https://cdn.example.test/live.png',
  previewUrl: 'https://cdn.example.test/live-thumb.png',
  sourceUrl: 'https://cdn.example.test/live-original.png',
};

function availabilityMarkup(file) {
  function Probe() {
    const { reason } = useCreationReferenceAvailability({
      enabled: true,
      files: [file],
      firstFrameFile: null,
      lastFrameFile: null,
    });
    return createElement('span', null, reason);
  }
  return renderToStaticMarkup(createElement(Probe));
}

const server = await createTestViteServer({
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
  appType: 'custom',
});
after(() => server.close());
const { creationConversationTransport: transport } = await server.ssrLoadModule('/src/api/CreationConversationHttp.js');

function capabilitiesResponse() {
  return Response.json({
    available: true,
    modelRef: 'seedance/ref',
    capabilitiesVersion: 'v1',
    modes: ['first_frame', 'full'].map(mode => ({ mode, supported: true })),
  });
}

function prepareVideo(input) {
  return transport.prepareSubmission({
    mediaType: 'video',
    input: { modelRef: 'seedance/ref', prompt: '镜头前移', ...input },
  });
}

test('AIGC 与真人认证素材归一化为同一 materialId 结构并隔离 asset:// 地址', () => {
  assert.equal(isSeedanceCertifiedAsset(aigcPickerAsset), true);
  const aigc = normalizeSeedanceCertifiedAsset(aigcPickerAsset);
  const live = normalizeSeedanceCertifiedAsset(livePickerAsset);
  assert.deepEqual(
    [aigc.assetId, aigc.materialId, aigc.isAsset, aigc.isLiveMaterial, aigc.isAigcMaterial],
    [AIGC_LIVE_ASSET_ID, AIGC_LIVE_ASSET_ID, true, true, true],
  );
  assert.deepEqual(
    [live.assetId, live.materialId, live.isAsset, live.isLiveMaterial, live.isAigcMaterial],
    [LIVE_MATERIAL_ID, LIVE_MATERIAL_ID, true, true, false],
  );
  assert.equal(aigc.url, 'https://cdn.example.test/abc.png');
  assert.equal(live.url, 'https://cdn.example.test/live.png');
  assert.deepEqual(conversationReferences([aigc, live], {
    genType: 'video',
    isCurrentSeedance: true,
  }), [aigc, live]);
  assert.deepEqual(conversationReferences([aigc, live], {
    genType: 'video',
    isCurrentSeedance: false,
  }), []);
  assert.deepEqual(conversationReferences([aigc, live], {
    genType: 'image',
    isCurrentSeedance: true,
  }), []);
  for (const file of [aigc, live]) {
    for (const key of ['url', 'previewUrl', 'sourceUrl', 'fileUrl']) {
      assert.ok(!String(file[key] || '').startsWith('asset://'), `${key} 不得使用 asset://`);
    }
  }
});

test('合法认证素材通过可用性门禁，非法或缺失 UUID 快速失败', () => {
  const aigc = normalizeSeedanceCertifiedAsset(aigcPickerAsset);
  const live = normalizeSeedanceCertifiedAsset(livePickerAsset);
  assert.equal(availabilityMarkup(aigc), '<span></span>');
  assert.equal(availabilityMarkup(live), '<span></span>');
  for (const source of [
    { ...aigcPickerAsset, id: 'material-not-a-uuid', liveMaterialAssetId: 'material-not-a-uuid' },
    { ...livePickerAsset, id: undefined, liveMaterialAssetId: undefined },
  ]) {
    const normalized = normalizeSeedanceCertifiedAsset(source);
    assert.equal(normalized.assetId, undefined);
    assert.equal(normalized.materialId, undefined);
    assert.match(availabilityMarkup(normalized), /参考素材已不可用/);
  }
});

test('草稿重签保留认证身份，顺序提交和拆分提交均只发 materialId', async t => {
  const aigc = normalizeSeedanceCertifiedAsset(aigcPickerAsset);
  const live = normalizeSeedanceCertifiedAsset(livePickerAsset);
  assert.equal(availabilityMarkup(aigc), '<span></span>');
  assert.equal(availabilityMarkup(live), '<span></span>');
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, body: options.body && JSON.parse(options.body) });
    if (url === '/api/v1/assets/resolve') {
      return Response.json({
        assets: [],
        materials: [
          { materialId: aigc.assetId, available: true, mediaType: 'image', thumbnailUrl: '/signed-aigc.png' },
          { materialId: live.assetId, available: true, mediaType: 'image', thumbnailUrl: '/signed-live.png' },
        ],
      });
    }
    return capabilitiesResponse();
  });

  const resigned = await transport.resolveDraftReferences({
    references: [
      { materialId: aigc.assetId },
      { materialId: live.assetId },
    ],
  });
  assert.deepEqual(resigned.map(file => [file.materialId, file.assetId, file.isLiveMaterial]), [
    [AIGC_LIVE_ASSET_ID, AIGC_LIVE_ASSET_ID, true],
    [LIVE_MATERIAL_ID, LIVE_MATERIAL_ID, true],
  ]);
  assert.deepEqual(calls[0].body, { assetIds: [], materialIds: [AIGC_LIVE_ASSET_ID, LIVE_MATERIAL_ID] });

  const ordered = await prepareVideo({ generationMode: 'full', files: resigned, liveMaterialFiles: [] });
  assert.deepEqual(ordered.parameters.references, [
    { materialId: AIGC_LIVE_ASSET_ID },
    { materialId: LIVE_MATERIAL_ID },
  ]);

  const split = await prepareVideo({ generationMode: 'full', files: [], liveMaterialFiles: [resigned[0]] });
  assert.deepEqual(split.parameters.references, [{ materialId: AIGC_LIVE_ASSET_ID }]);
});

test('无独立封面的认证视频保留视频流地址并按 materialId 提交', async t => {
  const mediaUrl = 'https://cdn.example.test/media/signature-token';
  const video = normalizeSeedanceCertifiedAsset({
    id: VIDEO_MATERIAL_ID,
    liveMaterialAssetId: VIDEO_MATERIAL_ID,
    name: '认证视频',
    asset_type: 'video',
    groupType: 'LivenessFace',
    isLiveMaterial: true,
    isSeedanceMaterial: true,
    isSeedanceCertifiedMaterial: true,
    mediaUrl,
    url: mediaUrl,
    previewUrl: mediaUrl,
    posterUrl: null,
  });
  assert.equal(video.url, mediaUrl);
  assert.equal(video.videoUrl, mediaUrl);
  assert.equal(video.posterUrl, null);
  assert.equal(video.previewUrl, null);
  assert.equal(availabilityMarkup(video), '<span></span>');

  t.mock.method(globalThis, 'fetch', async () => capabilitiesResponse());
  const submission = await prepareVideo({ generationMode: 'full', files: [video], liveMaterialFiles: [] });
  assert.deepEqual(submission.parameters.references, [{ materialId: VIDEO_MATERIAL_ID }]);
});

test('首尾帧保留认证标识并由 HTTP 边界拒绝，避免 materialId 降级为 assetId', async t => {
  const aigc = normalizeSeedanceCertifiedAsset(aigcPickerAsset);
  t.mock.method(globalThis, 'fetch', async () => capabilitiesResponse());
  await assert.rejects(
    prepareVideo({ generationMode: 'first_frame', firstFrameFile: aigc }),
    /认证素材作为普通资产提交/,
  );
});
