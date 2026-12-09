import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { transformWithOxc } from 'vite';
import * as parameters from '../src/utils/WorkbenchParameters.js';
import { hookFixture } from './lib/workbench-hook-harness.mjs';

const source = (await readFile(new URL('../src/components/canvas/CanvasMediaControls.jsx', import.meta.url), 'utf8'))
  .replace(/^import .*\n/gm, '').replace('export default function ', 'function ');
const { code } = await transformWithOxc(source, 'CanvasMediaControls.jsx', { jsx: { runtime: 'classic', pragma: 'element', pragmaFrag: 'Fragment' } });
const markup = {
  element: (type, props, ...children) => ({ type, props, children }), Fragment: 'fragment', ModelSelector: 'model',
  ParamsSelector: 'params', RefModeSelector: 'mode', VideoParamsSelector: 'video-params', DubbingAdjust: 'audio-params',
  CANVAS_VIDEO_MODE_ICONS: {}, formatCanvasVideoDuration: () => '',
};
const CanvasMediaControls = new Function(...Object.keys(markup), `${code}\nreturn CanvasMediaControls;`)(...Object.values(markup));

for (const [usage, chooseLabel] of [['image', '请选择图片模型'], ['video', '请选择视频模型']]) {
  test(`画布 ${usage} 目录有选项无默认时可手选，能力请求跟随实际选择`, async () => {
    const image = {
      parameters: { allowedAspectRatios: ['1:1'], allowedSizes: ['1024x1024'], defaultSize: '1024x1024', maxN: 3, maxReferenceImages: 2 },
      adaptation: { metadata: { image: { modes: ['generate', 'edit'], references: { maxImages: 2 } } } },
    };
    const first = { modelRef: 'first', modelId: 'legacy-first', name: '首项', image,
      preferences: [{ usage, enabled: true, isDefault: true }] };
    const preset = { modelRef: 'directory-default', name: '平台默认', image: {
      parameters: { allowedAspectRatios: [], allowedSizes: null, defaultSize: null, maxN: 1, maxReferenceImages: 0 },
      adaptation: { metadata: { image: { modes: ['generate'] } } },
    } };
    let catalog = { models: [first, preset], defaultModel: null, loading: false, error: '' };
    const capabilityReads = [];
    const hook = await hookFixture('../../src/components/canvas/UseCanvasMediaControls.js', 'useCanvasMediaControls', {
      ...parameters, useMemo: compute => compute(), useCreationParamsState: () => ({}),
      useWorkbenchModelDirectory: (type, active) => { assert.equal(type, usage); assert.equal(active, true); return catalog; },
      useWorkbenchVideoCapabilities: ref => {
        capabilityReads.push(ref);
        return ref ? { capability: { available: true, modes: [{ mode: 'text_to_video', supported: true, parameters: {} }] } } : {};
      },
    });
    const selected = [];
    const render = manual => hook.render(usage, manual, undefined, true, value => selected.push(value));
    const select = controls => CanvasMediaControls({ nodeType: usage, controls }).children.find(node => node?.type === 'model').props;

    const withoutDefault = render('');
    assert.equal(withoutDefault.requestModel, undefined);
    assert.equal(capabilityReads.at(-1), usage === 'video' ? undefined : null);
    const selector = select(withoutDefault);
    assert.equal(selector.value, chooseLabel);
    assert.equal(selector.disabled, false);
    selector.onChange('first');
    assert.deepEqual(selected, ['first']);

    catalog = { ...catalog, defaultModel: preset };
    const presetControls = render('');
    assert.equal(presetControls.requestModel, preset.modelRef);
    assert.equal(capabilityReads.at(-1), usage === 'video' ? preset.modelRef : null);
    const manualControls = render('legacy-first');
    assert.equal(manualControls.requestModel, first.modelRef);
    assert.equal(render('removed').requestModel, preset.modelRef);
    catalog = { ...catalog, defaultModel: { modelRef: 'missing' } };
    assert.equal(render('removed').requestModel, undefined);

    if (usage === 'image') {
      const params = controls => CanvasMediaControls({ nodeType: usage, controls }).children.find(node => node?.type === 'params').props;
      assert.equal(withoutDefault.imageReferenceLimit, undefined);
      assert.equal(presetControls.imageReferenceLimit, 0);
      assert.deepEqual(params(presetControls).countOptions, [1]);
      assert.equal(manualControls.imageReferenceLimit, 2);
      assert.deepEqual(params(manualControls).countOptions, [1, 2, 3]);
      assert.deepEqual(params(manualControls).ratioOptions, [{ value: '1:1', label: '1:1' }]);
      assert.deepEqual(params(manualControls).resolutionOptions, ['1024x1024']);
      assert.equal(manualControls.creationParams.defaults.resolution, '1024x1024');
      catalog = { ...catalog, models: [{ ...first, image: { ...image, parameters: null } }] };
      const missingSpec = render(first.modelRef);
      assert.equal(missingSpec.capabilities, null);
      assert.equal(missingSpec.imageReferenceLimit, undefined);
    }

    catalog = { models: [], loading: false, error: 'offline' };
    const failed = select(render(''));
    assert.equal(failed.value, '模型加载失败');
    assert.equal(failed.disabled, true);
  });
}

test('画布配音采用同一目录默认，无匹配时仍取首项并保留手选', async () => {
  const first = { modelRef: 'voice-first', parameters: {} };
  const second = { modelRef: 'voice-second', modelId: 'voice-old-id', parameters: {} };
  let defaultModel = null;
  const fixture = await hookFixture('../../src/components/canvas/UseCanvasMediaControls.js', 'useCanvasMediaControls', {
    ...parameters, useMemo: compute => compute(), useCreationParamsState: () => ({}), useWorkbenchVideoCapabilities: () => ({}),
    useWorkbenchModelDirectory: (genType) => {
      assert.equal(genType, 'dubbing');
      return { models: [first, second], defaultModel };
    },
  });
  assert.equal(fixture.render('audio', '', undefined, true).requestModel, first.modelRef);
  assert.equal(fixture.render('audio', 'voice-old-id', undefined, true).requestModel, second.modelRef);
  defaultModel = second;
  assert.equal(fixture.render('audio', '', undefined, true).requestModel, second.modelRef);
  assert.equal(fixture.render('audio', first.modelRef, undefined, true).requestModel, first.modelRef);
});
