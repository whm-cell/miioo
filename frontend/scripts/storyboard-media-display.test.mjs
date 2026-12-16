import * as mediaFormats from '../src/utils/MediaInputFormats.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { hookFixture } from './lib/workbench-hook-harness.mjs';
import { storyboardAssetMedia, storyboardPreviewSources } from '../src/components/storyboard/StoryboardMediaSources.js';
import { createTimelineMediaLoad } from '../src/utils/TimelineMediaLoad.js';

await import('./lib/mio-contract-harness.mjs');
const { normalizeImageUrl } = await import('../src/utils/imageUrl.js');
const { dramaCreationChanges } = await import('../src/utils/DramaShotFields.js');
const { toAssetPickerMedia } = await import('../src/components/assets/AssetPickerData.js');

const element = (type, props, ...children) => ({ type, props: props ?? {}, children });
const tags = (...names) => Object.fromEntries(names.map(name => [name, name]));
const component = (file, bindings, symbol = file) => hookFixture('../../src/components/storyboard/' + file + '.jsx', symbol, {
  ...mediaFormats, element, Fragment: 'fragment', normalizeImageUrl, storyboardAssetMedia, storyboardPreviewSources, ...bindings,
});
function nodes(root, type) {
  if (!root || typeof root !== 'object') return [];
  if (Array.isArray(root)) return root.flatMap(child => nodes(child, type));
  return [...(root.type === type || root.type?.name === type ? [root] : []), ...nodes(root.children, type)];
}

const image = { assetId: '31c1b78d-8b7e-4a09-80f1-f10c1121b316', originalUrl: '/full.jpg', thumbnailUrl: '/480.webp', downloadUrl: '/download' };
const video = { assetId: 'video', media_type: 'video', originalUrl: '/raw.mp4' };

test('选库图片、候选和首帧显示小图，草稿只保留资产编号', async t => {
  const picked = toAssetPickerMedia({ mediaType: 'image', assetId: image.assetId }, image, 'library');
  assert.equal(picked.url, image.thumbnailUrl);
  const frame = await component('StoryboardUploadSlots', {
    ...tags('AssetPickerModal', 'FileUploadButton'), useHoverPreviewBoundary: () => ({}),
  }, 'FrameUploadSlot');
  const panel = await component('StoryboardCreationPanel', tags('AssetPickerModal', 'ModalCloseBtn'));
  t.after(() => { frame.unmount(); panel.unmount(); });
  const saved = [];
  const save = item => saved.push(item);
  for (const tree of [frame.render({ onUpload: save }), panel.render({ onCandidateMedia: save })]) {
    nodes(tree, 'AssetPickerModal')[0].props.onConfirm([picked]);
  }
  assert.equal(saved.length, 2);
  for (const item of saved) {
    assert.equal(item.url, image.originalUrl);
    assert.equal(item.assetId, image.assetId);
    assert.equal(storyboardPreviewSources(item).cover, image.thumbnailUrl);
  }
  const changes = dramaCreationChanges({ references: [] }, { panel: 'video', video: { refFirstFrame: saved[0] } });
  assert.deepEqual(changes.creationForm, { references: [], firstFrameAssetId: image.assetId, lastFrameAssetId: null });
});

test('图片结果卡片展示缩略图，查看和下载仍收到原图', async () => {
  const card = await component('ImageResultCard', tags('ImgIconBtn', 'Checkbox', 'DotsLoading'));
  const calls = [];
  const props = { imageUrl: image.originalUrl, thumbnailUrl: image.thumbnailUrl, onView: url => calls.push(url), onDownload: url => calls.push(url) };
  card.render(props).props.onMouseEnter();
  const tree = card.render(props);
  assert.equal(nodes(tree, 'img')[0].props.src, image.thumbnailUrl);
  nodes(tree, 'ImgIconBtn').forEach(button => button.props.onClick({ stopPropagation() {} }));
  assert.deepEqual(calls, [image.originalUrl, image.originalUrl]);
  assert.equal(nodes(card.render({ ...props, thumbnailUrl: null }), 'img')[0].props.src, image.originalUrl);
});

test('生成面板保留短签与资产信息，下载使用原图和原视频', async t => {
  const downloads = [];
  const downloadUrlWithFeedback = url => downloads.push(url);
  const panel = await component('GenerateImagePanel', {
    ...await import('../src/utils/storyboardModelAdapter.js'),
    ...await import('../src/utils/referenceMediaAdapter.js'),
    ...tags('ModelReadStatus', 'GenerationModelField', 'ReferenceImageField', 'GenerationOptionFields',
      'AssetPickerModal', 'MediaDetailModal', 'GenerationSubmitButton', 'ImgUploadCard', 'ImageResultCard'),
    useMemo: compute => compute(), useAvailableModels: () => ({ models: [] }), downloadUrlWithFeedback,
  });
  const videos = await component('VideoResultsPanel', { ...tags('VideoUploadCard', 'VideoResultCard'), downloadUrlWithFeedback });
  t.after(() => { panel.unmount(); videos.unmount(); });
  const props = {
    embedded: true, PanelPromptInput: 'prompt', buildStoryboardPrompt: () => '', projectRatio: '16:9',
    generatedImages: [{ ...image, id: 'candidate', url: image.thumbnailUrl }],
  };
  const [result] = nodes(panel.render(props), 'ImageResultCard');
  assert.equal(result.props.imageUrl, image.originalUrl);
  assert.equal(result.props.thumbnailUrl, image.thumbnailUrl);
  result.props.onDownload(result.props.imageUrl);
  result.props.onView();
  const [detail] = nodes(panel.render(props), 'MediaDetailModal');
  const [full] = detail.props.images;
  assert.equal(full.assetId, image.assetId);
  assert.equal(full.fileUrl, image.originalUrl);
  assert.equal(full.downloadUrl, image.downloadUrl);
  detail.props.onDownload(full.id, full.fileUrl);
  const [movie] = nodes(videos.render({ generatedVideos: [{ ...video, url: '/preview.mp4', downloadUrl: '/short' }] }), 'VideoResultCard');
  await movie.props.onDownload(movie.props.videoUrl);
  assert.deepEqual(downloads, [image.originalUrl, image.originalUrl, video.originalUrl]);
});

test('无封面视频的候选和时间轴接近视口后才挂载，离开组件清理观察', async t => {
  const preview = await component('StoryboardMediaPreview', tags('StoryboardVideoViewport', 'RecoverableVideoPreview', 'AsyncImagePreview'));
  const timeline = await component('StoryboardTimelinePreview', tags('StoryboardVideoViewport'));
  const observers = [];
  globalThis.IntersectionObserver = class {
    constructor(notify, options) { Object.assign(this, { notify, options }); observers.push(this); }
    observe(target) { this.target = target; }
    disconnect() { this.target = null; }
  };
  t.after(() => { delete globalThis.IntersectionObserver; });
  for (const view of [preview, timeline]) {
    const gate = await component('StoryboardVideoViewport', {
      element(type, props) {
        const node = element(type, props);
        props.ref.current = node;
        return node;
      },
    });
    const [boundary] = nodes(view.render({ media: video, hovered: true }), 'StoryboardVideoViewport');
    const [player] = boundary.children;
    const render = () => gate.render({ children: player });
    const placeholder = render();
    const observer = observers.at(-1);
    assert.equal(placeholder.type, 'div');
    assert.equal(observer.target, placeholder);
    assert.equal(observer.options.rootMargin, '80px');
    observer.notify([{ isIntersecting: false }]);
    assert.equal(render().type, 'div');
    observer.notify([{ isIntersecting: true }]);
    assert.equal(render(), player);
    assert.equal(player.props.src ?? player.props.videoSrc, video.originalUrl);
    assert.equal(player.props.hovered, false);
    assert.equal(observer.target, null);
    gate.unmount();
  }
});

test('分镜列签名更新不更换卡片身份，悬浮只播放轻量预览', async () => {
  const column = await component('StoryboardShotMediaColumn', {
    ...tags('NarrationAddButton', 'MediaHoverPreview'), createPortal: child => child,
    document: { body: {} }, useHoverPreviewBoundary: () => ({ enter() {} }),
  });
  const render = media => column.render({ candidates: [media] });
  for (const item of [video, { ...video, originalUrl: '/raw.mp4?sig=2', posterUrl: '/poster.jpg' },
    { ...video, poster_url: '/poster.jpg', preview_video_url: '/preview.mp4' }]) {
    const [card] = nodes(render(item), 'CandidateCard');
    assert.equal(card.props.key, video.assetId);
    card.props.onPreview(item, { clientX: 3, clientY: 1 });
    const [hover] = nodes(render(item), 'MediaHoverPreview');
    assert.equal(hover?.props.url, item.preview_video_url || item.posterUrl);
    assert.equal(Boolean(hover?.props.isVideo), Boolean(item.preview_video_url));
  }
});

test('时间轴显示真实封面，未悬停不挂载播放器，无轻量地址不悬停播放原件', async t => {
  const timeline = await component('StoryboardTimelinePreview', tags('StoryboardVideoViewport'));
  const session = await component('StoryboardTimelinePreview', {
    ...tags('DotsLoading'), createTimelineMediaLoad,
    element(type, props, ...children) {
      if (props?.ref) props.ref.current = Object.assign(new EventTarget(), {
        removeAttribute() {}, pause() {}, load() {},
      });
      return element(type, props, ...children);
    },
  }, 'TimelinePreviewSession');
  t.after(() => session.unmount());
  const render = (media, hovered) => session.render(timeline.render({ media, hovered }).props);
  const poster = { ...video, posterUrl: '/poster.jpg', video_thumbnail_url: '/fallback.jpg' };
  const preview = { ...poster, previewVideoUrl: '/preview.mp4' };
  for (const [item, hovered, cover] of [[image, false, image.thumbnailUrl], [poster, true, poster.posterUrl], [preview, false, poster.posterUrl]]) {
    const tree = render(item, hovered);
    assert.equal(nodes(tree, 'img')[0].props.ref.current.src, cover);
    assert.equal(nodes(tree, 'video').length, 0);
  }
  assert.equal(nodes(render(preview, true), 'video')[0].props.ref.current.src, preview.previewVideoUrl);
  assert.equal(nodes(render(preview, false), 'video').length, 0);
});

test('分镜 HEIC 没有缩略图时展示占位卡，已有缩略图时也不回退原件', async () => {
  const preview = await component('StoryboardMediaPreview', tags('ImageFormatPlaceholder', 'AsyncImagePreview'));
  const media = { contentType: 'image/heic', originalUrl: '/full.heic', url: '/full.heic', media_type: 'image' };
  const view = preview.render({ media });
  assert.equal(view.type, 'ImageFormatPlaceholder');
  assert.equal(view.props.label, 'HEIC');
  const thumb = preview.render({ media: { ...media, thumbnailUrl: '/tiny.webp' } });
  const [image] = nodes(thumb, 'AsyncImagePreview');
  assert.equal(image.props.src, '/tiny.webp');
  assert.ok(!image.props.fallbackSrc);
});
