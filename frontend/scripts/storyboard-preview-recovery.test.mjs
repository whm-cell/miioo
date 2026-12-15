import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { hookFixture } from './lib/workbench-hook-harness.mjs';
import { storyboardPreviewSources } from '../src/components/storyboard/StoryboardMediaSources.js';

await import('./lib/mio-contract-harness.mjs');
const { normalizeImageUrl } = await import('../src/utils/imageUrl.js');
const { render: videoPreview } = await hookFixture('../../src/components/creation/RecoverableVideoPreview.jsx',
  'RecoverableVideoPreview', { element: createElement });
const { render: preview } = await hookFixture('../../src/components/storyboard/StoryboardMediaPreview.jsx',
  'StoryboardMediaPreview', {
    element: createElement, normalizeImageUrl, storyboardPreviewSources, StoryboardVideoViewport: 'viewport',
    AsyncImagePreview: 'image', RecoverableVideoPreview: videoPreview,
  });

function child(media) {
  const content = preview({ media }).props.children;
  return content.type === 'viewport' ? content.props.children : content;
}

test('同一业务编号换视频源，首帧会话按源重新挂载', () => {
  const a = child({ id: 'same', media_type: 'video', url: 'a.mp4' });
  const b = child({ id: 'same', media_type: 'video', url: 'b.mp4' });
  assert.equal(a.type, videoPreview);
  assert.equal(b.props.src, '/b.mp4');
  assert.notEqual(videoPreview(a.props).key, videoPreview(b.props).key);
});
test('图片缩略图可回退原图，视频封面不把视频文件当作图片', () => {
  const image = child({ url: 'original.jpg', thumbnail_url: 'thumb.jpg' });
  assert.equal(image.props.src, '/thumb.jpg');
  assert.equal(image.props.fallbackSrc, '/original.jpg');
  const video = child({ media_type: 'video', url: 'movie.mp4', poster_url: 'poster.jpg' });
  assert.equal(video.props.src, '/poster.jpg');
  assert.equal(video.props.fallbackSrc, undefined);
});
test('切换为无封面视频不沿用先前封面；只有轻量视频也可预览', () => {
  child({ media_type: 'video', url: 'a.mp4', poster_url: 'a.jpg' });
  const next = child({ media_type: 'video', preview_video_url: 'b.mp4' });
  assert.equal(next.type, videoPreview);
  assert.equal(next.props.src, '/b.mp4');
  assert.equal(next.props.hovered, false);
});
