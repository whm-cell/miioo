import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { hookFixture } from './lib/workbench-hook-harness.mjs';
import { buildDubbingVoiceModify, readDubbingEffects, DUBBING_EMOTIONS, DUBBING_INTERJECTION_API_VALUES } from '../src/utils/DubbingVoiceSettings.js';
import { resolveDubbingDraftState, saveCreationDraft, readCreationDraft, clearCreationDrafts } from '../src/components/creation/CreationDraftStorage.js';

test('保存并恢复高级模式、情绪正文和效果', async () => {
  const draft = { dubbingAdvancedEnabled: true, prompt: '你好', promptHTML: '<span data-emotion="true">你好</span>', dubbingEffects: { toneValues: { brightness: 3 }, selectedEffects: ['test-effect'] } };
  await saveCreationDraft('dubbing', draft);
  const restored = await readCreationDraft('dubbing');
  assert.equal(restored.promptHTML, draft.promptHTML);
  assert.deepEqual(resolveDubbingDraftState(restored), { advancedEnabled: true, effects: { toneValues: { brightness: 3, softness: 0, clarity: 0 }, selectedEffects: ['test-effect'] } });
  await clearCreationDrafts();
  assert.equal(await readCreationDraft('dubbing'), null);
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

test('实际保存回调在恢复状态提交前不写入，提交后正常保存', () => {
  const source = readFileSync(new URL('../src/components/creation/CreationInputCard.jsx', import.meta.url), 'utf8');
  const start = source.indexOf('const persistDraft = useCallback((force = false) => {');
  const end = source.indexOf('\n  }, [', start);
  const body = source.slice(source.indexOf('{', start) + 1, end);
  const effects = { toneValues: {}, selectedEffects: [] };
  const pending = { current: { advancedEnabled: true, effects } };
  const writes = [];
  const run = (enabled, currentEffects, force = false) => new Function('draftStorage', 'pendingDubbingRestoreRef', 'genType', 'dubbingAdvancedEnabled', 'dubbingEffects', 'hydratedGenTypeRef', 'force', 'saveCreationDraft', 'createDraftSnapshot', 'latestDraftRevisionRef', 'readCreationDraftFromMemory', body)(null, pending, 'dubbing', enabled, currentEffects, { current: 'dubbing' }, force, (_type, draft) => writes.push(draft), () => ({ dubbingAdvancedEnabled: enabled }), { current: null }, () => null);
  run(false, effects, true);
  run(true, {}, true);
  assert.equal(writes.length, 0);
  run(true, effects);
  assert.equal(pending.current, null);
  assert.deepEqual(writes, [{ dubbingAdvancedEnabled: true }]);
  run(false, effects);
  assert.deepEqual(writes[1], { dubbingAdvancedEnabled: false });
});

test('同名型号按 modelRef 分别使用 TTS 接口下发的菜单、效果器范围与格式', async t => {
  const server = await createTestViteServer({
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] }, appType: 'custom',
  });
  t.after(() => server.close());
  const { apiListModels } = await server.ssrLoadModule('/src/api/config.js');
  const { adaptModels, getModelParams } = await server.ssrLoadModule('/src/utils/modelAdapter.js');
  const { default: Toolbar } = await server.ssrLoadModule('/src/components/creation/CreationDubbingAdvancedToolbar.jsx');
  const { default: Effects } = await server.ssrLoadModule('/src/components/creation/CreationDubbingEffectsMenu.jsx');
  const { default: Interjections } = await server.ssrLoadModule('/src/components/creation/CreationDubbingInterjectionMenu.jsx');
  const range = { min: -36, max: 42 };
  const voiceModify = { pitch: range, intensity: range, timbre: range, formats: ['mp3'], soundEffects: ['robotic'] };
  const parameters = { emotions: ['angry'], voiceModify, textMarkers: { pause: true, interjections: ['snorts', 'laughs'], segmentedEmotion: false } };
  const disabled = { emotions: [], voiceModify: null, textMarkers: { pause: false, interjections: [], segmentedEmotion: false } };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/v1/audio/models?operation=tts');
    assert.equal(options.method || 'GET', 'GET');
    return Response.json({ items: [
      { modelRef: 'one', modelId: 'speech', name: '配音', parameters },
      { modelRef: 'custom', modelId: 'speech', name: '配音', providerId: 'card', parameters: disabled },
    ] });
  });
  const models = await apiListModels({ category: 'voice', fresh: true, availableOnly: true });
  const { capabilitiesMap } = adaptModels(models, 'dubbing');
  const live = getModelParams('dubbing', 'one', capabilitiesMap);
  const custom = getModelParams('dubbing', 'custom', capabilitiesMap);
  const markup = (component, props) => renderToStaticMarkup(createElement(component, props));
  const toolbar = markup(Toolbar, { dubbingParams: live, emotion: 'angry' });
  for (const label of ['生气', '停顿', '语气词', '叠加效果器']) assert.ok(toolbar.includes(label));
  for (const params of [custom, getModelParams('dubbing', 'missing', capabilitiesMap)]) {
    assert.doesNotMatch(markup(Toolbar, { dubbingParams: params }), /情绪|停顿|语气词|叠加效果器/);
  }
  const interjections = markup(Interjections, { dubbingParams: live });
  assert.match(interjections, /喷鼻息/);
  assert.match(interjections, /笑声/);
  assert.doesNotMatch(interjections, /哼唱|喘气/);
  const effects = markup(Effects, { voiceModify: live.voiceModify });
  assert.match(effects, /min="-36" max="42"/);
  assert.match(effects, /电音/);
  assert.doesNotMatch(effects, /空旷回声|礼堂广播|电话失真/);
  const draft = readDubbingEffects({ pitch: -24, timbre: 15, soundEffects: 'robotic' });
  assert.deepEqual(buildDubbingVoiceModify(draft, live.voiceModify), { pitch: -24, timbre: 15, sound_effects: 'robotic' });
  assert.equal(buildDubbingVoiceModify(draft, custom.voiceModify), undefined);
  assert.equal(buildDubbingVoiceModify({ selectedEffects: ['telephone'] }, live.voiceModify), undefined);
  const otherFormat = getModelParams('dubbing', 'wav', { wav: { voiceModify: { ...voiceModify, formats: ['wav'] } } });
  assert.equal(otherFormat.voiceModify, null);
});

test('不选中文本也能设置整段情绪，不包裹或替换正文，一个型号只显示已声明项', async t => {
  const chosen = [];
  const dubbingParams = { emotions: ['sad'] };
  const editor = await hookFixture('../../src/components/creation/useCreationPromptInteraction.js', 'useCreationPromptInteraction', {
    document: new EventTarget(), window: { innerWidth: 1024, innerHeight: 768 },
  });
  const render = () => editor.render({
    genType: 'dubbing', files: [], dubbingAdvancedEnabled: true, dubbingParams,
    onWholeEmotionChange: key => chosen.push(key),
  });
  const menu = await hookFixture('../../src/components/creation/CreationDubbingEmotionMenu.jsx', 'CreationDubbingEmotionMenu', {
    element: createElement, document: {}, createPortal: value => value, DUBBING_EMOTIONS,
  });
  t.after(() => { menu.unmount(); editor.unmount(); });
  const actions = render();
  actions.openEmotionMenu({ getClientRects: () => [{ top: 120, bottom: 152, left: 280, width: 75 }] });
  const opened = render();
  const options = menu.render({ position: opened.emotionMenuPosition, dubbingParams, onSelect: opened.applyEmotion });
  assert.deepEqual(options.props.children.map(option => option.props.children), ['难过']);
  options.props.children[0].props.onClick();
  assert.deepEqual(chosen, ['sad']);
  assert.equal(render().emotionMenuPosition, null);
});

test('工作台旧选区草稿只提交正文，保留换行、停顿精度、语气词和手写花括号', async t => {
  const serializer = await hookFixture('../../src/components/creation/useCreationPromptInteraction.js', 'serializeDubbingText', {
    Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 }, DUBBING_INTERJECTION_API_VALUES,
  });
  t.after(() => serializer.unmount());
  const text = textContent => ({ nodeType: 3, textContent });
  const tag = (dataset, childNodes = []) => ({ nodeType: 1, matches: () => false, dataset, childNodes });
  const editor = { childNodes: [
    tag({ emotion: 'true', emotionKey: 'sad' }, [text('第一句')]),
    tag({ dubbingInlineTag: 'pause', dubbingInlineValue: '#1.20#' }),
    text('第二句'), tag({ dubbingInlineTag: 'interjection', dubbingInlineValue: '喷鼻息' }),
    { ...tag({}), tagName: 'BR' }, text('{happy}原文{/happy}'),
  ] };
  assert.equal(serializer.render(editor, true), '第一句<#1.20#>第二句(snorts)\n{happy}原文{/happy}');
  assert.equal(serializer.render({ childNodes: [text('  原文  ')] }, true), '  原文  ');
  assert.equal(serializer.render({ childNodes: [editor.childNodes[0]] }, false), '{sad}第一句{/sad}');
});
