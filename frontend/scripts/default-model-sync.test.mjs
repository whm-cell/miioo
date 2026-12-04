import assert from 'node:assert/strict';
import test from 'node:test';
import { workbenchDefaultModel } from '../src/utils/WorkbenchParameters.js';
import { hookFixture } from './lib/workbench-hook-harness.mjs';
import './lib/mio-contract-harness.mjs';

const { selectWorkbenchModel } = await import('../src/components/creation/useWorkbenchModels.js');

test('工作台目录按当前用途读取，只采用该目录解析出的默认，保留手选与历史草稿引用', async () => {
  const queries = [];
  const first = { modelRef: 'first', name: '首项', preferences: [{ usage: 'image', enabled: true, isDefault: true }] };
  const imageDefault = { modelRef: 'image-default', name: '图片默认' };
  const videoDefault = { modelRef: 'video-default', name: '视频默认' };
  const catalogs = {
    image: { models: [first, imageDefault], defaultModel: imageDefault, error: '' },
    video: { models: [first, videoDefault], defaultModel: videoDefault, error: '' },
  };
  const hook = await hookFixture('../../src/components/creation/useWorkbenchModels.js', 'useWorkbenchModelDirectory', {
    useAvailableModels: (usage, active) => { queries.push([usage, active]); return catalogs[usage]; },
  });
  const images = hook.render('image', true);
  assert.strictEqual(selectWorkbenchModel(images, 'image').model, imageDefault);
  assert.strictEqual(selectWorkbenchModel(images, 'image', 'first').model, first);
  const removedDraft = selectWorkbenchModel(images, 'image', 'old-image');
  assert.equal(removedDraft.model, undefined);
  assert.equal(removedDraft.modelRef, 'old-image');
  assert.deepEqual(removedDraft.options.map(option => option.value), ['first', 'image-default']);

  const videos = hook.render('video', true);
  assert.strictEqual(selectWorkbenchModel(videos, 'video').model, videoDefault);
  assert.deepEqual(queries, [['image', true], ['video', true]]);
  assert.equal(selectWorkbenchModel({ ...images, defaultModel: null }, 'image').modelRef, undefined);
  assert.equal(selectWorkbenchModel({ ...images, defaultModel: videoDefault }, 'image').modelRef, undefined);
  assert.equal(workbenchDefaultModel([first], 'image'), undefined);
  assert.equal(workbenchDefaultModel([], 'image', imageDefault.modelRef), undefined);
});

test('工作台音频默认使用执行目录首项，已选模型优先', () => {
  const first = { modelRef: 'first', modelId: 'voice-first', name: '音频模型一',
    parameters: { formats: ['mp3'], defaultFormat: 'mp3' }, verification: { status: 'unverified' } };
  const second = { ...first, modelRef: 'second', modelId: 'voice-second', name: '音频模型二' };
  const models = [first, second];
  for (const usage of ['dubbing', 'voice']) {
    assert.strictEqual(workbenchDefaultModel(models, usage, second.modelRef), first);
    assert.equal(workbenchDefaultModel([], usage), undefined);
  }
  assert.strictEqual(selectWorkbenchModel({ models }, 'dubbing').model, first);
  assert.strictEqual(selectWorkbenchModel({ models }, 'dubbing', second.modelRef).model, second);
});
