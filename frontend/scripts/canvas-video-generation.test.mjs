import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTestViteServer as createServer } from './lib/create-test-vite-server.mjs';
import react from '@vitejs/plugin-react';
import { formatCanvasVideoDuration } from '../src/components/canvas/CanvasVideoModels.js';
import { buildCanvasExecution } from '../src/components/canvas/CanvasExecutionParams.js';
import { VIDEO_MODE_LABELS } from '../src/utils/WorkbenchParameters.js';
import { createCanvasNode } from '../src/components/canvas/canvasNodeUtils.js';
import {
  canConnectCanvasVideo,
  connectCanvasVideo,
  getCanvasVideoReferenceStatus,
  getCanvasVideoEdges,
  validateCanvasVideoMedia,
  validateCanvasVideoReferenceAddition,
} from '../src/components/canvas/CanvasVideoGeneration.js';

const node = (type, id, sourceIds = [], overrides = {}) => ({
  ...createCanvasNode(type, { x: 0, y: 0 }, id),
  data: {
    ...createCanvasNode(type, { x: 0, y: 0 }, id).data,
    videoSourceIds: sourceIds,
    content: type === 'text' ? `${id} 内容` : '',
    asset: ['image', 'video', 'audio'].includes(type) ? { url: `/${id}.${type}` } : null,
    ...overrides,
  },
});

const capabilities = {
  max_reference_images: 3,
  max_reference_videos: 1,
  max_reference_audios: 1,
  max_total_attachments: 3,
};

test('视频节点接受文本、图片、视频、音频，拒绝反向连接和错误端口', () => {
  const nodes = [node('text', 'text'), node('image', 'image'), node('video', 'video'), node('audio', 'audio'), node('video', 'target')];
  nodes.at(-1).data.asset = null;
  for (const source of ['text', 'image', 'video', 'audio']) {
    assert.equal(canConnectCanvasVideo(nodes, { source, target: 'target' }, capabilities), true);
  }
  assert.equal(canConnectCanvasVideo(nodes, { source: 'target', target: 'text' }, capabilities), false);
  assert.equal(canConnectCanvasVideo(nodes, { source: 'image', target: 'target', targetHandle: 'text-input' }, capabilities), false);
});

test('媒体新增按能力拦截，历史超限连线保留标红且发送失败', () => {
  const text = node('text', 'text');
  const image1 = node('image', 'image1');
  const image2 = node('image', 'image2');
  const emptyTarget = node('video', 'empty-target');
  const firstFrameTarget = node('video', 'first-target', ['image1'], {
    asset: null, model: 'video-model', generationMode: 'first_frame', videoCapabilities: capabilities,
  });
  assert.equal(canConnectCanvasVideo([text, image1, emptyTarget], { source: 'text', target: 'empty-target' }, { ...capabilities, selectedGenerationMode: 'text_to_video' }), true);
  assert.equal(canConnectCanvasVideo([text, image1, emptyTarget], { source: 'image1', target: 'empty-target' }, { ...capabilities, selectedGenerationMode: 'text_to_video' }), false);
  assert.equal(canConnectCanvasVideo([text, image1, image2, firstFrameTarget], { source: 'image2', target: 'first-target' }, { ...capabilities, selectedGenerationMode: 'first_frame' }), false);
  const initial = [text, image1, image2, firstFrameTarget];
  assert.equal(connectCanvasVideo(initial, { source: 'image2', target: 'first-target' }), initial);
  const connected = [text, image1, image2, { ...firstFrameTarget, data: { ...firstFrameTarget.data, videoSourceIds: ['image1', 'image2'] } }];
  assert.deepEqual(getCanvasVideoReferenceStatus(connected, 'first-target').overflowSourceIds, ['image2']);
  assert.equal(getCanvasVideoEdges(connected).find((edge) => edge.source === 'image2').data.overflow, true);
  assert.deepEqual(validateCanvasVideoMedia(['image', 'image'], capabilities, 'video-model', 'first_frame', { final: true }), {
    allowed: false, message: '当前参考模式最多支持1张图片素材',
  });
  assert.throws(() => buildCanvasExecution(connected.at(-1), connected, {
    model: 'video-model', prompt: '生成视频', params: { refMode: 'first_frame' },
    capabilities: { capabilitiesVersion: 'v1', modes: [{ mode: 'first_frame', supported: true, parameters: { maxInputs: 1 } }] },
  }), /参考素材总数超出当前模型上限/);
});

test('素材添加入口即时限制最大值，但精确数量只在发送前校验', () => {
  const firstFrameTarget = node('video', 'first-target', [], {
    asset: null, model: 'video-model', generationMode: 'first_frame', videoCapabilities: capabilities,
  });
  assert.equal(validateCanvasVideoReferenceAddition([firstFrameTarget], 'first-target', { asset_type: 'image' }).allowed, true);
  assert.equal(validateCanvasVideoMedia([], capabilities, 'video-model', 'first_frame').allowed, true);
  assert.deepEqual(validateCanvasVideoMedia([], capabilities, 'video-model', 'first_frame', { final: true }), {
    allowed: false, message: '当前参考模式需要1张图片素材',
  });
  assert.equal(validateCanvasVideoMedia(['image'], capabilities, 'video-model', 'first_frame', { final: true }).allowed, true);
  assert.equal(validateCanvasVideoMedia(['image', 'image'], capabilities, 'video-model', 'first_frame').allowed, false);
  assert.equal(validateCanvasVideoMedia(['image'], capabilities, 'video-model', 'start_end').allowed, true);
  assert.equal(validateCanvasVideoMedia(['image'], capabilities, 'video-model', 'start_end', { final: true }).allowed, false);
  assert.equal(validateCanvasVideoMedia(['image', 'image'], capabilities, 'video-model', 'start_end', { final: true }).allowed, true);
  assert.equal(validateCanvasVideoMedia(['image'], capabilities, 'video-model', 'last_frame', { final: true }).allowed, true);
  assert.equal(validateCanvasVideoMedia(['image'], capabilities, 'video-model', 'text_to_video').allowed, false);
});

test('视频参考与编辑模式按模式要求至少一条视频，上限由当前能力决定', () => {
  const caps = { ...capabilities, max_reference_videos: 2 };
  for (const mode of ['video_ref', 'video_edit']) {
    for (const model of ['onelink:model:1', 'custom:model:2', 'other-video']) {
      assert.equal(validateCanvasVideoMedia([], caps, model, mode).allowed, true);
      assert.equal(validateCanvasVideoMedia([], caps, model, mode, { final: true }).allowed, false);
      assert.deepEqual(validateCanvasVideoMedia(['image'], caps, model, mode, { final: true }), {
        allowed: false, message: '当前参考模式需要1条视频素材',
      });
      assert.equal(validateCanvasVideoMedia(['video'], caps, model, mode, { final: true }).allowed, true);
      assert.equal(validateCanvasVideoMedia(['video', 'video'], caps, model, mode, { final: true }).allowed, true);
      assert.equal(validateCanvasVideoMedia(['video', 'video', 'video'], caps, model, mode, { final: true }).allowed, false);
    }
  }
});

test('编辑模式保留视频数量约束，纯音频限制仅依据当前模式能力', () => {
  const editCaps = { ...capabilities, max_reference_images: 5, max_reference_videos: 1, max_reference_audios: 0, max_total_attachments: 6 };
  assert.deepEqual(validateCanvasVideoMedia([], editCaps, 'happyhorse-1.0-video-edit', 'video_edit', { final: true }), {
    allowed: false, message: '当前参考模式需要1条视频素材',
  });
  assert.equal(validateCanvasVideoMedia(['video'], editCaps, 'happyhorse-1.0-video-edit', 'video_edit', { final: true }).allowed, true);
  assert.equal(validateCanvasVideoMedia(['video', 'video'], editCaps, 'happyhorse-1.0-video-edit', 'video_edit').allowed, false);
  const seedanceCaps = { ...capabilities, max_reference_images: 9, max_reference_videos: 3, max_reference_audios: 3,
    max_total_attachments: 15, referenceAudioRequiresVisual: true };
  assert.equal(validateCanvasVideoMedia(['audio'], seedanceCaps, 'doubao-seedance-2.0', 'full', { final: true }).allowed, false);
  assert.equal(validateCanvasVideoMedia(['audio', 'image'], seedanceCaps, 'doubao-seedance-2.0', 'full', { final: true }).allowed, true);
  assert.equal(validateCanvasVideoMedia(['audio'], seedanceCaps, 'onelink:model:1', 'full').allowed, true);
  assert.equal(validateCanvasVideoMedia(['audio'], seedanceCaps, 'onelink:model:1', 'full', { final: true }).allowed, false);
  assert.equal(validateCanvasVideoMedia(['audio', 'video'], seedanceCaps, 'onelink:model:1', 'full', { final: true }).allowed, true);
  const audioOnlyCaps = { ...seedanceCaps, referenceAudioRequiresVisual: false, max_reference_audios: 10, max_total_attachments: 16 };
  assert.equal(validateCanvasVideoMedia(['audio'], audioOnlyCaps, 'doubao-seedance-2-5-260628', 'full', { final: true }).allowed, true);
  assert.equal(validateCanvasVideoMedia(['audio'], audioOnlyCaps, 'doubao-seedance-2.0', 'full', { final: true }).allowed, true);
  assert.equal(validateCanvasVideoMedia(['audio'], capabilities, 'doubao-seedance-2.0', 'full', { final: true }).allowed, true);
});

test('视频素材上限按媒体类型和总媒体数计算，文本不计入总数，超限按连接顺序标记', () => {
  const nodes = [node('text', 'text'), node('image', 'image1'), node('image', 'image2'), node('video', 'video1'), node('audio', 'audio1'), node('video', 'target', ['text', 'image1', 'image2', 'video1', 'audio1'])];
  nodes.at(-1).data.asset = null;
  // 能力已回填到节点后，边渲染才有真实上限可判定。
  nodes.at(-1).data.videoCapabilities = capabilities;
  const status = getCanvasVideoReferenceStatus(nodes, 'target', capabilities);
  assert.deepEqual(status.mediaSourceIds, ['image1', 'image2', 'video1', 'audio1']);
  assert.deepEqual(status.overflowSourceIds, ['audio1']);
  assert.equal(status.canGenerate, false);
  assert.deepEqual(validateCanvasVideoMedia(['text', 'image', 'image', 'video', 'audio'], capabilities, 'video-model', 'full'), {
    allowed: false, message: '参考素材总数超出当前模型上限',
  });
  assert.equal(getCanvasVideoEdges(nodes).find((edge) => edge.source === 'audio1').data.overflow, true);
});

test('空媒体占名额；其他类型超限不阻止仍有名额的媒体与文本', () => {
  const caps = { ...capabilities, max_reference_images: 1, max_total_attachments: 5 };
  const target = node('video', 'target', ['i1', 'i2'], { asset: null, videoCapabilities: caps, generationMode: 'reference_subjects' });
  const nodes = [node('image', 'i1', [], { asset: null }), node('image', 'i2', [], { asset: null }),
    node('image', 'i3'), node('audio', 'a'), node('text', 't'), target];
  assert.equal(canConnectCanvasVideo(nodes, { source: 'i3', target: 'target' }), false);
  assert.equal(canConnectCanvasVideo(nodes, { source: 'a', target: 'target' }), true);
  assert.equal(canConnectCanvasVideo(nodes, { source: 't', target: 'target' }), true);
  assert.equal(validateCanvasVideoReferenceAddition(nodes, 'target', { asset_type: 'audio' }).allowed, true);
  assert.deepEqual(getCanvasVideoReferenceStatus(nodes, 'target').overflowSourceIds, ['i2']);
  target.data.videoSourceIds = ['i1'];
  assert.deepEqual(getCanvasVideoReferenceStatus(nodes, 'target').mediaSourceIds, ['i1']);
  assert.equal(canConnectCanvasVideo(nodes, { source: 'a', target: 'target' }, { ...caps, max_total_attachments: 1 }), false);
});

test('视频节点的文本连线与媒体连线共用一条顺序稳定的边', () => {
  const text = node('text', 'text');
  const image = node('image', 'image');
  const target = node('video', 'target', ['text', 'image']);
  const edges = getCanvasVideoEdges([text, image, target]);
  assert.deepEqual(edges.map((edge) => edge.source), ['text', 'image']);
  assert.equal(new Set(edges.map((edge) => edge.id)).size, 2);
});

test('时长展示格式化不污染数值，不给空值和特殊值添加单位', () => {
  assert.equal(typeof formatCanvasVideoDuration, 'function');
  assert.equal(formatCanvasVideoDuration('8'), '8s');
  assert.equal(formatCanvasVideoDuration(4), '4s');
  assert.equal(formatCanvasVideoDuration('1.5'), '1.5s');
  assert.equal(formatCanvasVideoDuration('8s'), '8s');
  assert.equal(formatCanvasVideoDuration(''), '');
  assert.equal(formatCanvasVideoDuration(undefined), '');
  assert.equal(formatCanvasVideoDuration('智能'), '智能');
  assert.equal(formatCanvasVideoDuration('-1'), '-1');
});

describe('画布视频菜单按控件传入的选项渲染', () => {
  let server;
  let CanvasMediaControls;
  let VideoParamsSelector;
  before(async () => {
    server = await createServer({
      configFile: false, envDir: false, plugins: [react()], appType: 'custom',
      server: { middlewareMode: true, hmr: false, ws: false },
    });
    CanvasMediaControls = (await server.ssrLoadModule('/src/components/canvas/CanvasMediaControls.jsx')).default;
    VideoParamsSelector = (await server.ssrLoadModule('/src/components/creation/CreationVideoParamsSelector.jsx')).VideoParamsSelector;
  });
  after(async () => { await server?.close(); });

  function renderCanvas(mode, duration = '8', resolution = '720P') {
    return renderToStaticMarkup(createElement(CanvasMediaControls, { nodeType: 'video', controls: {
      model: 'test-video', options: [{ value: 'test-video', label: '测试视频' }],
      refMode: mode, videoRatio: 'adaptive', videoResolution: resolution, videoDuration: duration,
      creationParams: {
        ratios: [{ value: 'adaptive', label: '智能' }], durations: [duration], resolutions: [resolution],
        refModes: [{ value: mode, label: VIDEO_MODE_LABELS[mode] ?? mode }],
      },
    } }));
  }

  test('画布参数摘要显示智能和秒单位，已有单位不重复', () => {
    assert.ok(renderCanvas('first_frame').includes('>智能</span>'));
    assert.ok(renderCanvas('first_frame').includes('>8s</span>'));
    assert.ok(renderCanvas('last_frame', '10s').includes('>10s</span>'));
    assert.doesNotMatch(renderCanvas('last_frame', '10s'), /10ss/);
  });

  test('视频参考和编辑菜单保留给定比例、时长、分辨率及模式文案', () => {
    for (const mode of ['video_ref', 'video_edit']) {
      const markup = renderCanvas(mode, '-1', '1080P');
      assert.ok(markup.includes('>智能</span>'));
      assert.ok(markup.includes('>-1</span>'));
      assert.ok(markup.includes('>1080P</span>'));
      assert.ok(markup.includes(mode === 'video_edit' ? '视频编辑' : '视频参考'));
      assert.doesNotMatch(markup, /-1s/);
    }
  });

  test('共享视频参数组件默认展示不受画布影响', () => {
    const markup = renderToStaticMarkup(createElement(VideoParamsSelector, { ratio: 'adaptive', duration: '8', resolution: '720P' }));
    assert.ok(markup.includes('>adaptive</span>'));
    assert.ok(markup.includes('>8</span>'));
  });

  test('首尾帧图标只弱化非参考一侧，默认透明度和尺寸符合设计', () => {
    for (const [mode, dimSide] of [['first_frame', 'right'], ['last_frame', 'left'], ['start_end', null]]) {
      const markup = renderCanvas(mode);
      const icon = markup.match(/<svg[^>]*data-canvas-video-mode=[^>]*>[\s\S]*?<\/svg>/)?.[0];
      assert.ok(icon, `${mode} 应使用画布模式图标`);
      assert.match(icon, /width="16" height="16"/);
      assert.match(icon, /opacity:0.6/);
      for (const side of ['left', 'right']) {
        const group = icon.match(new RegExp(`<g data-frame-side="${side}"[^>]*>`))?.[0];
        assert.ok(group);
        assert.ok(group.includes(side === dimSide ? '--color-white-40' : '--color-white-100'));
      }
    }
  });

  test('文生、图片主体、视频参考编辑均使用对应图标，不回退全能参考', () => {
    for (const mode of ['text_to_video', 'reference_images', 'reference_subjects', 'video_ref', 'video_edit']) {
      assert.ok(renderCanvas(mode).includes(`data-canvas-video-mode="${mode}"`), mode);
    }
  });
});
