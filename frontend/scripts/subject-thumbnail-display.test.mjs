import * as mediaFormats from '../src/utils/MediaInputFormats.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, Fragment } from 'react';
import { mockFetch } from './lib/mio-contract-harness.mjs';
import { flush, hookFixture } from './lib/workbench-hook-harness.mjs';

const { apiGetSubjectDetail, apiDownloadSubjectImage, withSubjectPreviews } = await import('../src/api/subject.js');
const { mapCandidateImages, mapSubjectImageResponse, mapReferenceImageIdsForModal, mapReferenceImages, mapSubjectAssets } = await import('../src/components/subject/SubjectImageMappers.js');
const { canShowImageEditTool } = await import('../src/components/image-edit/ImageSceneActions.js');
const { normalizeSubjectImageModels } = await import('../src/components/subject/SubjectModelAdapter.js');

const [projectId, subjectId, candidateId, assetId, refId] = Array.from({ length: 5 }, () => crypto.randomUUID());
const subject = { id: subjectId, revision: 1, kind: 'character', primaryCandidateId: candidateId };
const originalUrl = 'https://fixture.invalid/original.png';
const thumbnailUrl = 'https://fixture.invalid/thumb.webp';
const downloadUrl = 'https://fixture.invalid/attachment';
const asset = { assetId, originalUrl, thumbnailUrl, downloadUrl, available: true, expiresIn: 600 };
const resolved = entry => ({ assets: [entry], materials: [] });
const fixture = (name, env) => hookFixture(`../../src/components/subject/${name}.jsx`, name, {
  ...mediaFormats, element: createElement, Fragment, ...env,
});
function find(tree, name) {
  if (!tree?.props) return;
  if (tree.type === name || tree.type.name === name) return tree;
  return [tree.props.children].flat(Infinity).map(child => find(child, name)).find(Boolean);
}

test('候选、资产和参考图的缩略图只供展示，旧图可回落原图', () => {
  for (const map of [mapCandidateImages, mapSubjectAssets, mapReferenceImages]) {
    const [item, old, missing] = map([
      { ...asset, imageUrl: thumbnailUrl, url: thumbnailUrl },
      { asset_id: assetId, image_url: originalUrl },
      { asset_id: assetId, thumbnail_url: thumbnailUrl },
    ]);
    assert.equal(item.assetId, assetId);
    assert.equal(item.thumbnailUrl, thumbnailUrl);
    assert.equal(item.originalUrl, originalUrl);
    assert.equal(item.rawUrl, originalUrl);
    assert.equal(item.downloadUrl, downloadUrl);
    assert.equal(old.thumbnailUrl, originalUrl);
    assert.equal(missing.originalUrl, null);
  }
  const [ref] = mapReferenceImageIdsForModal([{ assetId, rawUrl: originalUrl, url: thumbnailUrl, thumbnailUrl }]);
  assert.equal(ref.fileUrl, originalUrl);
  assert.equal(ref.thumbnailUrl, thumbnailUrl);
  assert.equal(ref.assetId, assetId);
});

test('主体定稿卡片选择缩略图，变更定稿时不沿用旧地址', async () => {
  const project = crypto.randomUUID();
  mockFetch([resolved(asset)]);
  const overview = { media: { subjects: [{ subjectId, assetId, candidateId }] } };
  const [row] = await withSubjectPreviews(project, [subject], overview);
  assert.equal(row.imageUrl, thumbnailUrl);
  assert.equal(row.originalUrl, originalUrl);
  const grid = await fixture('SubjectGrid', { SubjectCard: 'SubjectCard' });
  const card = await fixture('SubjectCard');
  const cover = item => {
    const node = find(grid.render({ activeTab: 'char', chars: [item] }), 'SubjectCard');
    assert.equal(node.key, subjectId);
    return card.render(node.props).props.children[0].props.style.background;
  };
  assert.match(cover({ ...row, imageUrl: originalUrl }), /thumb\.webp/);
  assert.match(cover({ ...row, thumbnailUrl: null, imageUrl: originalUrl }), /original\.png/);
  assert.doesNotMatch(cover({ ...row, primaryAssetId: null, imageUrl: null }), /url\(/);
});

test('主体详情小图与参考槽用 WebP，放大和模型编辑取原图，下载按资产编号取附件', async t => {
  const reference = { ...asset, assetId: refId, originalUrl: '/ref.png', thumbnailUrl: '/ref.webp' };
  const generation = {
    modelRef: 'internal:model', modelName: '历史模型', resolution: '2K', ratio: '3:2', generationMode: 'single',
    completedAt: '2026-12-12T12:00:00Z', references: [{ assetId: crypto.randomUUID(), role: 'reference_image' }],
  };
  const calls = mockFetch([
    { ...subject, references: [{ assetId: refId, primary: true }] },
    { revision: 1, primaryCandidateId: candidateId, items: [{ id: candidateId, assetId, generation, displayPrompt: '历史提示词' }] },
    resolved(asset), resolved(reference), resolved({ ...asset, downloadUrl: downloadUrl + '?fresh' }),
    () => new Response('original-bytes'),
  ]);
  let downloaded;
  const panel = await fixture('EditSubjectPanel', {
    apiGetSubjectDetail, apiDownloadSubjectImage, normalizeSubjectImageModels, mapSubjectImageResponse,
    useMemo: compute => compute(), useAvailableModels: () => ({ models: [], loading: true }),
    SubjectEditForm: 'SubjectEditForm', SubjectImageList: 'SubjectImageList',
    SubjectPanelHeader: 'SubjectPanelHeader', ModelReadStatus: 'ModelReadStatus', SubjectGenerationAction: 'SubjectGenerationAction',
    startDownloadFeedback: () => ({ complete() {}, fail: assert.fail }),
    downloadBlob: blob => { downloaded = blob; },
  });
  t.after(() => panel.unmount());
  const props = { projectId, subject };
  panel.render(props);
  await flush();
  const view = panel.render(props);
  const form = find(view, 'SubjectEditForm').props;
  const field = await fixture('RefImageField', { RefImageItem: 'RefImageItem', AssetPickerModal: 'AssetPickerModal' });
  const slot = find(field.render(form), 'RefImageItem');
  assert.equal(slot.key, refId);
  assert.equal(slot.props.url, reference.originalUrl);
  const item = await fixture('RefImageItem', {
    ReferenceRemoveButton: 'ReferenceRemoveButton', document: { body: {} },
    createPortal: node => node, setTimeout: show => show(),
  });
  const slotView = item.render(slot.props);
  assert.equal(find(slotView, 'img').props.src, reference.thumbnailUrl);
  find(slotView, 'div').props.onMouseEnter({ clientX: 8, clientY: 16 });
  assert.equal(find(item.render(slot.props), 'SubjectRefHoverPreview').props.url, reference.originalUrl);

  const list = await fixture('SubjectImageList', { MediaDetailModal: 'MediaDetailModal', canShowImageEditTool });
  const inputs = { ...find(view, 'SubjectImageList').props, mediaDetailOpen: true };
  const tree = list.render(inputs);
  const card = find(tree, 'ImageItem');
  assert.equal(card.key, candidateId);
  assert.equal(card.props.imageUrl, thumbnailUrl);
  const renewed = list.render({ ...inputs, generatedImages: [{ assetId, originalUrl: originalUrl + '?fresh' }] });
  assert.equal(find(renewed, 'ImageItem').key, assetId);
  assert.equal(find(renewed, 'ImageItem').props.imageUrl, originalUrl + '?fresh');
  const thumbOnly = list.render({ ...inputs, generatedImages: [{ assetId, thumbnailUrl }] });
  assert.equal(find(thumbOnly, 'ImageItem').props.onView, undefined);
  assert.deepEqual(find(thumbOnly, 'MediaDetailModal').props.images, []);
  const [detail] = find(tree, 'MediaDetailModal').props.images;
  assert.equal(find(tree, 'MediaDetailModal').props.projectId, projectId);
  assert.deepEqual(detail.generation, generation);
  assert.equal(detail.prompt, '历史提示词');
  assert.equal(detail.created_at, generation.completedAt);
  assert.equal(detail.url, originalUrl);
  assert.equal(detail.fileUrl, originalUrl);
  assert.equal(detail.thumbnailUrl, thumbnailUrl);
  assert.equal(detail.downloadUrl, downloadUrl);
  assert.equal(detail.assetId, assetId);
  await card.props.onDownload();
  assert.equal(await downloaded.text(), 'original-bytes');
  assert.deepEqual(JSON.parse(calls.at(-2).options.body).assetIds, [assetId]);
  assert.equal(calls.at(-1).url, downloadUrl + '?fresh');
  assert.equal(calls.at(-1).options.credentials, 'omit');
});

test('主体切换模型保留 HEIF 参考图，标注不支持格式且不会请求原图', async () => {
  const field = await fixture('RefImageField', {
    RefImageItem: 'RefImageItem', AssetPickerModal: 'AssetPickerModal', RefImageUploadCard: 'RefImageUploadCard',
  });
  const item = await fixture('RefImageItem', { ReferenceRemoveButton: 'remove', ImageFormatPlaceholder: 'placeholder' });
  const reference = { assetId: refId, contentType: 'image/heif', url: '/original.heif' };
  const render = allowedInputFormats => field.render({ allowedInputFormats, refImageIds: [reference], maxImages: 3 });
  const blocked = render(['image/jpeg']);
  const slot = find(blocked, 'RefImageItem');
  assert.equal(slot.key, refId);
  assert.equal(slot.props.formatIssue, '当前模型不支持 HEIF');
  assert.equal(find(blocked, 'input').props.accept, 'image/jpeg,.jpg,.jpeg');
  assert.deepEqual(find(blocked, 'AssetPickerModal').props.allowedInputFormats, ['image/jpeg']);
  const view = item.render(slot.props);
  assert.equal(find(view, 'placeholder').props.label, 'HEIF');
  assert.equal(find(view, 'img'), undefined);
  for (const types of [['image/heif'], undefined]) {
    const restored = find(render(types), 'RefImageItem');
    assert.equal(restored.key, refId);
    assert.equal(restored.props.formatIssue, '');
  }
});
