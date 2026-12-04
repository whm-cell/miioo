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
    const image = { parameters: { supportedOperations: ['generate'], allowedSizes: ['1024x1024'] } };
    const first = { modelRef: 'first', modelId: 'legacy-first', name: '首项', image,
      preferences: [{ usage, enabled: true, isDefault: true }] };
    const preset = { modelRef: 'directory-default', name: '平台默认', image };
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
    assert.equal(render('').requestModel, preset.modelRef);
    assert.equal(capabilityReads.at(-1), usage === 'video' ? preset.modelRef : null);
    assert.equal(render('legacy-first').requestModel, first.modelRef);
    assert.equal(render('removed').requestModel, preset.modelRef);
    catalog = { ...catalog, defaultModel: { modelRef: 'missing' } };
    assert.equal(render('removed').requestModel, undefined);

    catalog = { models: [], loading: false, error: 'offline' };
    const failed = select(render(''));
    assert.equal(failed.value, '模型加载失败');
    assert.equal(failed.disabled, true);
  });
}

test('画布音频继续使用音频目录的首项并保留手选', async () => {
  const first = { modelRef: 'voice-first', parameters: {} };
  const second = { modelRef: 'voice-second', modelId: 'voice-old-id', parameters: {} };
  const fixture = await hookFixture('../../src/components/canvas/UseCanvasMediaControls.js', 'useCanvasMediaControls', {
    ...parameters, useMemo: compute => compute(), useCreationParamsState: () => ({}), useWorkbenchVideoCapabilities: () => ({}),
    useWorkbenchModelDirectory: (genType) => {
      assert.equal(genType, 'dubbing');
      return { models: [first, second] };
    },
  });
  assert.equal(fixture.render('audio', '', undefined, true).requestModel, first.modelRef);
  assert.equal(fixture.render('audio', 'voice-old-id', undefined, true).requestModel, second.modelRef);
});
