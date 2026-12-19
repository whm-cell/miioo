import test from 'node:test';
import assert from 'node:assert/strict';
import { matchImageParams, imageRatios } from '../src/utils/ImageGenerationParams.js';

const model = { value: 'default', is_default: true, resolutions: ['2K', '4K'], ratios: ['16:9', '1:1'], resolutionSizeMap: {} };
test('原模型优先，原比例不变，1K 回退到 2K', () => {
  assert.deepEqual(matchImageParams([model], { model: 'removed', ratio: '16:9', resolution: '1K' }), { model: 'default', ratio: '16:9', resolution: '2K' });
  const original = { ...model, value: 'original', is_default: false };
  assert.equal(matchImageParams([model, original], { model: 'original', ratio: '16:9', resolution: '4K' }).model, 'original');
});
test('不支持比例、缺少参数或默认模型时需要用户选择', () => {
  assert.equal(matchImageParams([model], { ratio: '9:16', resolution: '2K' }), null);
  assert.equal(matchImageParams([model], { ratio: '16:9' }), null);
  assert.equal(matchImageParams([{ ...model, is_default: false }], { ratio: '16:9', resolution: '2K' }), null);
});
test('按比例分辨率组合校验，空映射沿用全局比例', () => {
  const mapped = { ...model, resolutionSizeMap: { '2K': { '1:1': '2048x2048' }, '4K': {} } };
  assert.deepEqual(imageRatios(mapped, '4K'), model.ratios);
  assert.equal(matchImageParams([mapped], { ratio: '16:9', resolution: '2K' }).resolution, '4K');
});

import { after } from 'node:test';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';

const server = await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: 'custom' });
after(() => server.close());
const { subjectImageSelection, assertSubjectImageParams } = await server.ssrLoadModule('/src/api/SubjectGeneration.js');

test('主体分辨率决定比例，非空映射优先，清空映射时保留全局合法比例', () => {
  const option = { ...model, resolutions: ['3K', '4K'], ratios: ['1:1', '16:9'],
    resolutionSizeMap: { '3K': { '3:4': '768x1024' }, '4K': {} } };
  const initial = subjectImageSelection([option], { resolution: 'old', ratio: '16:9' });
  assert.equal(initial.resolution, '3K');
  assert.deepEqual(initial.availableResolutions, ['3K', '4K']);
  assert.deepEqual(initial.availableRatios, ['3:4']);
  assert.equal(initial.ratio, '3:4');
  const next = subjectImageSelection([option], { ...initial, resolution: '4K' });
  assert.equal(next.ratio, '16:9');
  assert.equal(subjectImageSelection([option], { ...next, ratio: '1:1' }).ratio, '1:1');
});

test('可选参数和 parametersOnly 的必填约束不同，空选项不产生伪造值', () => {
  for (const [resolutions, ratios] of [[['auto'], []], [[], ['3:4']]]) {
    const options = [{ ...model, resolutions, ratios }];
    const selection = subjectImageSelection(options, { resolution: '2K', ratio: '16:9' });
    assert.equal(selection.resolution, resolutions[0] || '');
    assert.equal(selection.ratio, ratios[0] || '');
    assert.equal(selection.parameterError, '');
    assert.ok(subjectImageSelection(options, selection, true).parameterError);
  }
  const incomplete = { ...model, ratios: [], resolutionSizeMap: { '2K': { '1:1': '2048x2048' }, '4K': {} } };
  assert.ok(subjectImageSelection([incomplete], { resolution: '4K' }).parameterError);
  assert.equal(subjectImageSelection([incomplete], { resolution: '2K' }).parameterError, '');
});

test('首次提交对照新目录检查实际选择，不改写过期参数', () => {
  const latest = { model_id: 'default', capabilities: { supported_resolutions: ['auto'], supported_aspect_ratios: [] } };
  const stale = { model: 'default', resolution: '2K', ratio: '16:9' };
  assert.throws(() => assertSubjectImageParams(latest, stale), /模型参数已变化/);
  assert.deepEqual(stale, { model: 'default', resolution: '2K', ratio: '16:9' });
  assert.doesNotThrow(() => assertSubjectImageParams(latest, { model: 'default', resolution: 'auto' }));
});

test('已下架分辨率的映射不影响唯一支持的 auto', () => {
  const resolutionSizeMap = { '2K': { '1:1': '2048x2048' } };
  const selection = subjectImageSelection([{ ...model, resolutions: ['auto'], ratios: [], resolutionSizeMap }],
    { resolution: '2K', ratio: '1:1' });
  assert.deepEqual([selection.resolution, selection.ratio, selection.parameterError], ['auto', '', '']);
  const latest = { model_id: 'default', capabilities: { supported_resolutions: ['auto'], resolution_size_map: resolutionSizeMap } };
  assert.doesNotThrow(() => assertSubjectImageParams(latest, selection));
});
