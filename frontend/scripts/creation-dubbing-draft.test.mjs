import assert from 'node:assert/strict';
import test from 'node:test';
import { captureCreationDraftScope, resolveDubbingDraftState, saveCreationDraft, readCreationDraft, clearCreationDrafts } from '../src/components/creation/CreationDraftStorage.js';

test('保存并恢复高级模式、情绪正文和效果', async () => {
  const draft = { dubbingAdvancedEnabled: true, prompt: '你好', promptHTML: '<span data-emotion="true">你好</span>', dubbingEffects: { toneValues: { brightness: 3 }, selectedEffects: ['test-effect'] } };
  const scope = captureCreationDraftScope();
  await saveCreationDraft('dubbing', draft, scope);
  const restored = await readCreationDraft('dubbing', scope);
  assert.equal(restored.promptHTML, draft.promptHTML);
  assert.deepEqual(resolveDubbingDraftState(restored), { advancedEnabled: true, effects: { toneValues: { brightness: 3, softness: 0, clarity: 0 }, selectedEffects: ['test-effect'] } });
  await clearCreationDrafts(scope);
  assert.equal(await readCreationDraft('dubbing', captureCreationDraftScope()), null);
});

test('旧情绪、停顿、普通文本和空草稿均使用高级编辑能力', () => {
  for (const attr of ['data-emotion', 'data-dubbing-inline-tag']) {
    assert.equal(resolveDubbingDraftState({ promptHTML: '<span ' + attr + '="true">你好</span>' }).advancedEnabled, true);
  }
  for (const draft of [null, {}, { promptHTML: '普通文本 data-emotion' }, { promptHTML: '<span data-emotion-label="true">标签</span>' }]) {
    assert.equal(resolveDubbingDraftState(draft).advancedEnabled, true);
  }
});

test('旧关闭模式字段不再禁用高级能力或丢弃已保存效果', () => {
  const state = resolveDubbingDraftState({ dubbingAdvancedEnabled: false, promptHTML: '<span data-emotion="true">你好</span>', dubbingEffects: { toneValues: { brightness: 3 }, selectedEffects: ['test-effect'] } });
  assert.equal(state.advancedEnabled, true);
  assert.deepEqual(state.effects, { toneValues: { brightness: 3, softness: 0, clarity: 0 }, selectedEffects: ['test-effect'] });
});

test('空高级草稿仍保持开关打开，效果恢复不共享可变数组', () => {
  const draft = { dubbingAdvancedEnabled: true, dubbingEffects: { selectedEffects: ['test-effect'] } };
  const state = resolveDubbingDraftState(draft);
  assert.equal(state.advancedEnabled, true);
  state.effects.selectedEffects.push('new');
  assert.deepEqual(draft.dubbingEffects.selectedEffects, ['test-effect']);
});

test('工作台草稿保留原分段标记、零音高和稳定引用供重新校验', async () => {
  const draft = { prompt: '{happy}你好{/happy}', modelRef: 'tts-model', parameters: { pitch: 0 },
    voiceRef: 'voice-ref', references: [{ assetId: 'asset-id', mediaType: 'audio' }] };
  const scope = captureCreationDraftScope();
  await saveCreationDraft('dubbing', draft, scope);
  const restored = await readCreationDraft('dubbing', scope);
  assert.equal(restored.prompt, draft.prompt);
  assert.equal(restored.parameters.pitch, 0);
  assert.deepEqual(restored.references, draft.references);
  await clearCreationDrafts(scope);
});
