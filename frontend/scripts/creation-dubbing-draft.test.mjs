import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { tabStorage } from './lib/creation-media-edits.mjs';
import { dubbingBrowser, voice } from './lib/dubbing-browser.mjs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { hookFixture } from './lib/workbench-hook-harness.mjs';
import { buildDubbingVoiceModify, readDubbingEffects, DUBBING_EMOTIONS, DUBBING_INTERJECTION_API_VALUES } from '../src/utils/DubbingVoiceSettings.js';
import { dubbingSegmentStatus } from '../src/components/creation/DubbingSegments.js';
import { resolveDubbingDraftState, saveCreationDraft, readCreationDraft, clearCreationDrafts } from '../src/components/creation/CreationDraftStorage.js';

test('保存并恢复高级模式、情绪正文和效果', async () => {
  const draft = { dubbingAdvancedEnabled: true, prompt: '你好', promptHTML: '<span data-emotion="true">你好</span>', dubbingEffects: { toneValues: { brightness: 3 }, selectedEffects: ['test-effect'] } };
  await saveCreationDraft('dubbing', draft);
  const restored = await readCreationDraft('dubbing');
  assert.equal(restored.promptHTML, draft.promptHTML);
  assert.deepEqual(resolveDubbingDraftState(restored), { advancedEnabled: true, effects: { toneValues: { brightness: 3 }, selectedEffects: ['test-effect'] } });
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
  assert.deepEqual(state.effects, { toneValues: { brightness: 3 }, selectedEffects: ['test-effect'] });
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
  const parameters = { formats: ['mp3'], emotions: ['angry'], voiceModify, textMarkers: { pause: true, interjections: ['snorts', 'laughs'], segmentedEmotion: false } };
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
  assert.equal(live.supportsSegmentedSynthesis, false);
  const segmented = { one: { ...parameters, supportsSegmentedSynthesis: true } };
  assert.equal(getModelParams('dubbing', 'one', segmented).supportsSegmentedSynthesis, true);
  assert.equal(getModelParams('dubbing', 'one', segmented, 'canvas').supportsSegmentedSynthesis, false);
  for (const missing of [
    { formats: ['wav'] }, { emotions: [] }, { emotions: ['unknown'] },
    { supportsSegmentedSynthesis: false }, { supportsSegmentedSynthesis: 1 }, { supportsSegmentedSynthesis: 'true' },
  ]) {
    assert.equal(getModelParams('dubbing', 'one', { one: { ...segmented.one, ...missing } }).supportsSegmentedSynthesis, false);
  }
  const custom = getModelParams('dubbing', 'custom', capabilitiesMap);
  const markup = (component, props) => renderToStaticMarkup(createElement(component, props));
  const { default: Preview } = await server.ssrLoadModule('/src/components/creation/CreationDubbingPromptPreview.jsx');
  const historical = markup(Preview, { prompt: '{happy}甲\n乙<#1.20#>丙(laughs){/happy}' });
  for (const label of ['开心', '甲\n乙', '1.20s', '笑声']) assert.ok(historical.includes(label));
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
  assert.deepEqual(buildDubbingVoiceModify(draft, live.voiceModify), { pitch: -24, timbre: 15, soundEffects: 'robotic' });
  assert.equal(buildDubbingVoiceModify(draft, custom.voiceModify), undefined);
  assert.equal(buildDubbingVoiceModify({ selectedEffects: ['telephone'] }, live.voiceModify), undefined);
  const otherFormat = getModelParams('dubbing', 'wav', { wav: { voiceModify: { ...voiceModify, formats: ['wav'] } } });
  assert.equal(otherFormat.voiceModify, null);
  assert.equal(getModelParams('dubbing', 'wav', { wav: { ...parameters, formats: ['wav'] } }).voiceModify, null);
  assert.equal(getModelParams('dubbing', 'empty', { empty: { formats: ['mp3'], voiceModify: { formats: ['mp3'] } } }).voiceModify, null);
  assert.deepEqual(buildDubbingVoiceModify(readDubbingEffects({ pitch: 0, intensity: 90 }), live.voiceModify), { pitch: 0, intensity: 42 });
  assert.doesNotMatch(markup(Toolbar, {}), /情绪|停顿|语气词|叠加效果器/);
  assert.equal(markup(Interjections, {}), '');
  assert.equal(markup(Effects, {}), '');
  const canvas = getModelParams('dubbing', 'one', capabilitiesMap, 'canvas');
  assert.deepEqual(canvas.textMarkers, live.textMarkers);
  assert.deepEqual(canvas.emotions, []);
  assert.equal(canvas.voiceModify, null);
  const mapped = adaptModels(models.map(model => ({ ...model, model_id: '同名' })), 'dubbing');
  assert.deepEqual(mapped.modelOptions.map(item => item.value), ['one', 'custom']);
  assert.deepEqual(getModelParams('dubbing', 'custom', mapped.capabilitiesMap).emotions, []);
  assert.deepEqual(getModelParams('dubbing', 'one', mapped.capabilitiesMap).emotions, ['angry']);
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
  for (const params of [undefined, {}, { emotions: [] }]) {
    const blocked = () => editor.render({ genType: 'dubbing', files: [], dubbingAdvancedEnabled: true,
      dubbingParams: params, onWholeEmotionChange: key => chosen.push(key) });
    blocked().openEmotionMenu();
    blocked().applyEmotion(DUBBING_EMOTIONS.happy);
    assert.equal(blocked().emotionMenuPosition, null);
    assert.equal(menu.render({ position: { top: 0, left: 0 }, dubbingParams: params }), null);
  }
  assert.deepEqual(chosen, ['sad']);
});

test('工作台旧选区草稿只提交正文，保留换行、停顿精度、语气词和手写花括号', async t => {
  const serializer = await hookFixture('../../src/components/creation/DubbingSegments.js', 'readDubbingEditor', {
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
  assert.equal(serializer.render(editor, true).text, '第一句<#1.20#>第二句(snorts)\n{happy}原文{/happy}');
  assert.equal(serializer.render({ childNodes: [text('  原文  ')] }, true).text, '  原文  ');
  assert.equal(serializer.render({ childNodes: [editor.childNodes[0]] }, false).text, '{sad}第一句{/sad}');
});

for (const kind of ['home', 'creation']) {
  test((kind === 'home' ? '首页' : '创作') + '真实编辑器整段切换、取消、手写标记拒绝与单笔提交', async t => {
    const { page, editor, send, posts, button, pickVoice } = await dubbingBrowser(t, kind);
    if (kind === 'home') {
      await button('视频生成').click();
      await button('配音生成').click();
      await button('更多参数').click();
    }
    const emotion = button('整段情绪');
    await button('选择音色').click();
    await pickVoice();
    await editor.fill('{任意}你好{/任意}');
    await send.click();
    await page.waitForFunction(() => window.notice()?.includes('花括号'));
    assert.equal(await editor.textContent(), '{任意}你好{/任意}');
    assert.equal(posts.length, 0);
    await editor.fill('你好再见');
    await editor.press('End');
    const choose = async label => {
      await emotion.click();
      assert.deepEqual(await page.getByRole('menuitem').allTextContents(), ['开心', '难过']);
      await page.getByRole('menuitem', { name: label }).click();
    };
    await choose('开心');
    assert.equal(await emotion.textContent(), '整段·开心');
    await choose('开心');
    assert.equal(await emotion.textContent(), '整段情绪');
    await choose('开心');
    await choose('难过');
    assert.equal(await emotion.textContent(), '整段·难过');
    assert.equal(await editor.textContent(), '你好再见');
    assert.equal(await editor.locator('[data-emotion]').count(), 0);
    await send.click();
    await page.waitForFunction(() => window.receipt);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].path, '/api/v1/creation/turns');
    assert.equal(posts[0].body.kind, 'audio.generate');
    assert.deepEqual(posts[0].body.input, {
      modelRef: 'one', voiceRef: voice.voiceRef, text: '你好再见', mode: 'standard',
      parameters: { speed: 1, pitch: 0, volume: 1, emotion: 'sad' },
    });
    if (kind === 'creation') {
      const draft = await page.evaluate(() => window.draft());
      assert.equal(draft.dubbingEmotion, 'sad');
      assert.equal(draft.prompt, '你好再见');
      await page.evaluate(() => window.mount('restored'));
      await page.getByText('整段·难过', { exact: true }).waitFor();
      assert.equal(await editor.textContent(), '你好再见');
    }
    await page.evaluate(() => window.mount('reedit'));
    await page.getByText('整段·难过', { exact: true }).waitFor();
    assert.equal(await editor.textContent(), '你好再见');
    assert.equal(await send.isEnabled(), true);
    await page.waitForFunction(() => new Promise(resolve => {
      const request = indexedDB.open('miioo-creation-drafts');
      request.onsuccess = () => {
        const read = request.result.transaction('drafts').objectStore('drafts').getAll();
        read.onsuccess = () => resolve(read.result.some(draft => draft.prompt === '你好再见' && draft.dubbingEmotion === 'sad'));
        request.result.close();
      };
    }));
    await page.reload();
    await page.evaluate(() => {
      document.querySelector('#root').style.visibility = 'hidden';
      return window.mount('creation');
    });
    await page.waitForFunction(() => document.querySelector('.composer-surface__editor')?.textContent === '你好再见');
    await page.evaluate(() => { document.querySelector('#root').style.visibility = 'visible'; });
    await page.getByText('整段·难过', { exact: true }).waitFor();
    assert.equal(await editor.innerText(), '你好再见');
    assert.equal(await editor.getAttribute('data-empty'), 'false');
    assert.equal(await page.getByText('请输入要生成的文本内容', { exact: true }).count(), 0);
    assert.equal(await send.isEnabled(), true);
    assert.equal(posts.length, 1);
  });
}

test('工作台历史视觉包装只保留正文，恢复时按型号裁剪效果，换型号后不允许执行旧标记', async t => {
  const promptHTML = '<span data-emotion="true" data-emotion-key="happy"><span data-emotion-label>开心</span>'
    + '<span data-emotion-text>甲<br>乙<span data-dubbing-inline-tag="pause" data-dubbing-inline-value="#1.20#">1.20s</span>'
    + '丙<span data-dubbing-inline-tag="interjection" data-dubbing-inline-value="笑声">笑声</span></span></span>';
  const { page, editor, posts, send, button } = await dubbingBrowser(t, 'draft', {
    prompt: '{happy}甲\n乙<#1.20#>丙(laughs){/happy}', promptHTML, selectedVoiceId: voice.voiceRef, model: 'one',
    voiceModify: { pitch: 0, intensity: 201, soundEffects: 'robotic' },
  });
  await page.getByText(voice.name, { exact: true }).waitFor();
  assert.equal(await editor.locator('[data-emotion]').count(), 0);
  await send.click();
  await page.waitForFunction(() => window.receipt);
  assert.equal(posts[0].body.input.text, '甲\n乙<#1.20#>丙(laughs)');
  assert.deepEqual(posts[0].body.input.parameters.voiceModify, { pitch: 0, intensity: 42, soundEffects: 'robotic' });
  const draft = await page.evaluate(() => window.draft());
  assert.deepEqual(draft.voiceModify, { pitch: 0, intensity: 42, soundEffects: 'robotic' });
  assert.equal(Object.hasOwn(draft, 'dubbingEffects'), false);
  assert.equal(draft.prompt, posts[0].body.input.text);
  await button('同款配音').click();
  await page.getByText('同款配音', { exact: true }).last().click();
  await editor.locator('[data-dubbing-inline-tag="pause"]').click();
  assert.equal(await button('停顿').count(), 0);
  await send.click();
  await page.waitForFunction(() => window.notice()?.includes('停顿'));
  assert.equal(posts.length, 1);
});

// 旧版未调过的滑块也会保存为 0，但不会进入请求。测试型号默认 wav，效果器要求 mp3。
for (const { toneValues, selectedEffects, expected } of [
  { toneValues: { brightness: 0, softness: 0, clarity: 0 }, selectedEffects: [], expected: null },
  { toneValues: { brightness: 0, softness: -3, clarity: 0 }, selectedEffects: ['electronic'],
    expected: { intensity: -3, soundEffects: 'robotic' } },
]) {
  test('旧效果草稿恢复后只发送旧版生效项 ' + JSON.stringify(toneValues), async t => {
    const { page, posts, send } = await dubbingBrowser(t, 'draft', {
      model: 'one', selectedVoiceId: voice.voiceRef, prompt: '历史台词',
      dubbingEffects: { toneValues, selectedEffects },
    });
    await page.getByText(voice.name, { exact: true }).waitFor();
    await send.click();
    await page.waitForFunction(() => window.receipt);
    assert.equal(posts.length, 1);
    assert.deepEqual(posts[0].body.input.parameters, {
      speed: 1, pitch: 0, volume: 1, ...(expected ? { format: 'mp3', voiceModify: expected } : {}),
    });
    const saved = await page.evaluate(() => window.draft());
    assert.deepEqual(saved.voiceModify, expected);
    assert.equal(Object.hasOwn(saved, 'dubbingEffects'), false);
    assert.deepEqual(resolveDubbingDraftState(saved).effects, readDubbingEffects(expected));
  });
}

test('工作台三个滑块显式调回零后，草稿恢复、发送与回执再编辑均保留零', async t => {
  const { page, editor, posts, send } = await dubbingBrowser(t, 'draft', {
    model: 'one', selectedVoiceId: voice.voiceRef, prompt: '回到零', voiceModify: null,
  });
  await page.getByText(voice.name, { exact: true }).waitFor();
  await page.getByText('叠加效果器', { exact: true }).click();
  const sliders = page.getByRole('dialog', { name: '叠加效果器设置' }).getByRole('slider');
  assert.equal(await sliders.count(), 3);
  for (const slider of await sliders.all()) {
    await slider.press('ArrowRight');
    await slider.press('ArrowLeft');
    assert.equal(await slider.inputValue(), '0');
  }
  await editor.click();
  const voiceModify = { pitch: 0, intensity: 0, timbre: 0 };
  const saved = await page.evaluate(() => window.draft());
  assert.deepEqual(saved.voiceModify, voiceModify);
  assert.equal(Object.hasOwn(saved, 'dubbingEffects'), false);
  for (const kind of ['restored', 'reedit']) {
    const previous = await editor.elementHandle();
    await page.evaluate(kind => window.mount(kind), kind);
    await previous.waitForElementState('hidden');
    await page.getByText(voice.name, { exact: true }).waitFor();
    assert.equal(await editor.innerText(), '回到零');
    await Promise.all([page.waitForResponse('**/api/v1/creation/turns'), send.click()]);
    await page.waitForFunction(() => window.receipt);
    assert.deepEqual(posts.at(-1).body.input.parameters, { speed: 1, pitch: 0, volume: 1, format: 'mp3', voiceModify });
  }
  assert.equal(posts.length, 2);
});

async function markFromEdge({ page, editor, button }, edge, length, label) {
  await editor.press(edge);
  for (let i = 0; i < length; i++) await editor.press(edge === 'Home' ? 'Shift+ArrowRight' : 'Shift+ArrowLeft');
  await button('选区情绪').click();
  await page.getByRole('menuitem', { name: label }).click();
}

const standard = [{ text: '你好', emotion: 'happy' }, { text: '再见', emotion: 'sad' }];

test('切开非数字停顿标记也必须立即拒绝分段', () => {
  const segments = [{ text: '你<#ab' }, { text: 'c#>好' }];
  assert.deepEqual(dubbingSegmentStatus(segments, { supportsSegmentedSynthesis: true }), {
    error: '情绪分段不能切开停顿或语气词，请重新选择',
  });
});

test('3000 字逐字交替情绪可计为 3000 笔，长文末段仍校验空白、情绪和标记边界', () => {
  const params = { supportsSegmentedSynthesis: true, emotions: ['happy', 'sad'] };
  const parts = Array.from({ length: 3000 }, (_, i) => ({ text: '字', emotion: params.emotions[i % 2] }));
  assert.deepEqual(dubbingSegmentStatus(parts, params), { requests: 3000 });
  const prefix = parts.slice(0, 34);
  assert.match(dubbingSegmentStatus([...prefix, { text: ' ' }], params).error, /空白/);
  assert.match(dubbingSegmentStatus([...prefix, { text: '尾', emotion: 'angry' }], params).error, /不支持已标注的情绪/);
  assert.match(dubbingSegmentStatus([...prefix, { text: '甲(lau' }, { text: 'ghs)乙' }], params).error, /切开/);
  assert.match(dubbingSegmentStatus([...prefix, { text: '尾<#0.20#>' }], params).error, /停顿前后/);
});

test('损坏的分段兜底草稿返回 null', async t => {
  if (!globalThis.sessionStorage) {
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: tabStorage() });
    t.after(() => { delete globalThis.sessionStorage; });
  }
  const storage = globalThis.sessionStorage;
  const key = 'miioo:creation_draft_prompt:segments:dubbing';
  t.after(() => storage.removeItem(key));
  for (const saved of [{ segments: 'broken' }, { segments: [{}] }, { segments: [] }, null]) {
    storage.setItem(key, JSON.stringify(saved));
    assert.equal(await readCreationDraft('dubbing'), null);
  }
  storage.setItem(key, JSON.stringify({ segments: standard }));
  assert.equal((await readCreationDraft('dubbing')).prompt, '你好再见');
});

for (const kind of ['home', 'creation']) {
  test((kind === 'home' ? '首页' : '创作') + '选区分别标注开心和难过，同一音色仅一次提交，刷新再编辑保持原段', async t => {
    const ui = await dubbingBrowser(t, kind);
    const { page, posts, editor, button, send, pickVoice } = ui;
    if (kind === 'home') {
      await button('视频生成').click();
      await button('配音生成').click();
      await button('更多参数').click();
    }
    await button('选择音色').click();
    await pickVoice();
    await editor.fill('你好再见');
    await page.getByText('付费请求 1 笔', { exact: true }).waitFor();
    await markFromEdge(ui, 'Home', 2, '开心');
    await page.getByText('付费请求 2 笔', { exact: true }).waitFor();
    await markFromEdge(ui, 'End', 2, '难过');
    const labels = editor.locator('[data-emotion-label]');
    assert.deepEqual(await labels.allTextContents(), ['开心', '难过']);
    assert.deepEqual(await editor.locator('[data-emotion-text]').allTextContents(), ['你好', '再见']);
    assert.equal(await button('整段情绪').count(), 0);
    assert.equal(await button('选区情绪').isDisabled(), true);
    if (kind === 'creation') {
      const draft = await page.evaluate(() => window.draft());
      assert.deepEqual(draft.segments, standard);
      assert.equal(draft.prompt, '你好再见');
      assert.equal(draft.promptHTML, '');
      assert.equal(Object.hasOwn(draft, 'dubbingEmotion'), false);
      await page.waitForFunction(() => new Promise(resolve => {
        const request = indexedDB.open('miioo-creation-drafts');
        request.onsuccess = () => {
          const read = request.result.transaction('drafts').objectStore('drafts').getAll();
          read.onsuccess = () => resolve(read.result.some(draft => draft.segments?.[1]?.emotion === 'sad'));
          request.result.close();
        };
      }));
      await page.reload();
      await page.evaluate(() => window.mount('creation'));
      await page.getByText(voice.name, { exact: true }).waitFor();
      assert.deepEqual(await labels.allTextContents(), ['开心', '难过']);
    }
    assert.equal(posts.length, 0);
    await send.click();
    await page.waitForFunction(() => window.receipt);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].path, '/api/v1/creation/turns');
    assert.deepEqual(posts[0].body.input, {
      modelRef: 'one', voiceRef: voice.voiceRef, segments: standard, mode: 'standard',
      parameters: { speed: 1, pitch: 0, volume: 1, format: 'mp3' },
    });
    const previous = await editor.elementHandle();
    await page.evaluate(() => window.mount('reedit'));
    await previous.waitForElementState('hidden');
    await page.getByText(voice.name, { exact: true }).waitFor();
    assert.deepEqual(await labels.allTextContents(), ['开心', '难过']);
    await labels.last().click();
    await page.getByRole('menuitem', { name: '开心' }).click();
    await page.getByText('付费请求 1 笔', { exact: true }).waitFor();
    assert.deepEqual(await labels.allTextContents(), ['开心', '开心']);
    assert.deepEqual(await page.evaluate(() => window.draft().segments),
      [{ text: '你好', emotion: 'happy' }, { text: '再见', emotion: 'happy' }]);
    for (let i = 0; i < 2; i++) {
      await labels.first().hover();
      await labels.first().getByRole('button', { name: '移除情绪' }).click();
    }
    assert.equal(await labels.count(), 0);
    assert.equal(await editor.textContent(), '你好再见');
    assert.equal(await button('整段情绪').isEnabled(), true);
    assert.equal(posts.length, 1);
  });
}

test('已标注内容在不支持分段的同名型号上提示并禁止提交，切回后保留原段和重复文字', async t => {
  const segments = [{ text: ' 你好😀', emotion: 'happy' }, { text: '你<#0.20#>好', emotion: 'happy' },
    { text: '\n(laughs)' }, { text: '再见 ', emotion: 'sad' }];
  const { page, posts, editor, button, send } = await dubbingBrowser(t, 'draft', {
    model: 'one', selectedVoiceId: voice.voiceRef, prompt: ' 你好😀你<#0.20#>好\n(laughs)再见 ', segments,
  });
  await page.getByText(voice.name, { exact: true }).waitFor();
  await page.getByText('付费请求 3 笔', { exact: true }).waitFor();
  assert.equal(await editor.locator('[data-dubbing-inline-tag]').count(), 2);
  await button('同款配音').click();
  await page.getByText('同款配音', { exact: true }).last().click();
  await page.getByText(/当前型号不支持分段情绪/).first().waitFor();
  assert.equal(await send.isDisabled(), true);
  assert.equal(await button('整段情绪').count(), 0);
  await editor.locator('[data-emotion-label]').first().click();
  assert.equal(await page.getByRole('menuitem').count(), 0);
  await editor.press('Enter');
  assert.equal(posts.length, 0);
  assert.deepEqual(await page.evaluate(() => window.draft().segments), segments);
  await button('同款配音').click();
  await page.getByText('同款配音', { exact: true }).nth(1).click();
  await page.getByText('付费请求 3 笔', { exact: true }).waitFor();
  await send.click();
  await page.waitForFunction(() => window.receipt);
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].body.input.segments, segments);
});

test('未标注分段从轮次再编辑，切到不支持的同名型号改字仍拦截，切回按原始边界发送', async t => {
  const segments = [{ text: '甲' }, { text: '乙' }];
  const { page, posts, editor, button, send } = await dubbingBrowser(t, 'draft', {
    model: 'one', selectedVoiceId: voice.voiceRef, prompt: '甲乙', segments,
  });
  await page.getByText(voice.name, { exact: true }).waitFor();
  await send.click();
  await page.waitForFunction(() => window.receipt);
  assert.equal(posts[0].path, '/api/v1/creation/turns');
  assert.deepEqual(posts[0].body.input.segments, segments);
  const previous = await editor.elementHandle();
  await page.evaluate(() => window.mount('reedit'));
  await previous.waitForElementState('hidden');
  await page.getByText(voice.name, { exact: true }).waitFor();
  assert.equal(await editor.innerText(), '甲乙');
  await button('同款配音').click();
  await page.getByText('同款配音', { exact: true }).last().click();
  const warning = page.getByRole('status').filter({ hasText: '当前型号不支持分段情绪' });
  await warning.waitFor();
  assert.equal(await send.isDisabled(), true);
  await editor.press('End');
  await editor.press('Shift+ArrowLeft');
  await page.keyboard.insertText('丙');
  const edited = [{ text: '甲' }, { text: '丙' }];
  assert.equal(await editor.innerText(), '甲丙');
  assert.equal(await send.isDisabled(), true);
  assert.equal(await warning.isVisible(), true);
  assert.deepEqual(await page.evaluate(() => window.draft().segments), edited);
  await editor.press('Enter');
  assert.equal(posts.length, 1);
  await button('同款配音').click();
  await page.getByText('同款配音', { exact: true }).nth(1).click();
  await page.getByText('付费请求 1 笔', { exact: true }).waitFor();
  await Promise.all([page.waitForResponse('**/api/v1/creation/turns'), send.click()]);
  assert.equal(posts.length, 2);
  assert.deepEqual(posts[1].body.input, { ...posts[0].body.input, segments: edited });
  assert.equal(Object.hasOwn(posts[1].body.input, 'text'), false);
  await editor.fill('');
  assert.equal(await page.evaluate(() => window.draft().segments), undefined);
  assert.equal(await send.isDisabled(), true);
  assert.equal(await button('整段情绪').isEnabled(), true);
});

test('不同情绪的下一笔不能补足上一笔末尾停顿，移除标注后相邻未标注原段可合并朗读', async t => {
  const segments = [{ text: ' 你好😀', emotion: 'happy' }, { text: '你好<#0.20#>', emotion: 'happy' },
    { text: '\n(laughs)' }, { text: '再见 ', emotion: 'sad' }];
  const { page, posts, editor, send } = await dubbingBrowser(t, 'draft', {
    model: 'one', selectedVoiceId: voice.voiceRef, prompt: ' 你好😀你好<#0.20#>\n(laughs)再见 ', segments,
  });
  await page.getByText(voice.name, { exact: true }).waitFor();
  assert.equal(await send.isDisabled(), true);
  await page.getByRole('status').filter({ hasText: '停顿前后' }).waitFor();
  await editor.press('Enter');
  assert.equal(posts.length, 0);
  assert.deepEqual(await page.evaluate(() => window.draft().segments), segments);
  const label = editor.locator('[data-emotion-label]').nth(1);
  await label.hover();
  await label.getByRole('button', { name: '移除情绪' }).click();
  await page.getByText('付费请求 3 笔', { exact: true }).waitFor();
  await send.click();
  await page.waitForFunction(() => window.receipt);
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].body.input.segments, [segments[0], { text: segments[1].text }, segments[2], segments[3]]);
});

test('跨原段的停顿按相邻同情绪合并校验，修改情绪使停顿一侧只剩标点或符号时阻止修改', async t => {
  const segments = [{ text: '你<#0.20#>，😀', emotion: 'happy' }, { text: '好', emotion: 'happy' }];
  const { page, posts, editor, send } = await dubbingBrowser(t, 'draft', {
    model: 'one', selectedVoiceId: voice.voiceRef, prompt: '你<#0.20#>，😀好', segments,
  });
  await page.getByText(voice.name, { exact: true }).waitFor();
  await page.getByText('付费请求 1 笔', { exact: true }).waitFor();
  await editor.locator('[data-emotion-label]').last().click();
  await page.getByRole('menuitem', { name: '难过' }).click();
  assert.deepEqual(await editor.locator('[data-emotion-label]').allTextContents(), ['开心', '开心']);
  await page.waitForFunction(() => window.notice()?.includes('停顿前后'));
  assert.equal(posts.length, 0);
  await send.click();
  await page.waitForFunction(() => window.receipt);
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].body.input.segments, segments);
});

test('工作台选择半个停顿、语气词或纯空白时保留完整正文，已标注范围不会带入全局情绪', async t => {
  const ui = await dubbingBrowser(t, 'draft', { model: 'one', selectedVoiceId: voice.voiceRef });
  const { page, posts, editor, button, send } = ui;
  await page.getByText(voice.name, { exact: true }).waitFor();
  for (const prompt of ['甲<#0.25#>乙', '甲(laughs)乙', '  甲乙']) {
    await editor.fill(prompt);
    await markFromEdge(ui, 'Home', 2, '开心');
    await page.waitForFunction(() => /切开|请选择要标注/.test(window.notice()));
    assert.equal(await editor.textContent(), prompt);
    assert.equal(await editor.locator('[data-emotion]').count(), 0);
  }
  for (const prompt of ['甲<#0.25#>乙', '甲乙<#0.25#>，😀<#0.20#>丙']) {
    await editor.fill(prompt);
    await markFromEdge(ui, 'Home', 1, '开心');
    await page.waitForFunction(() => window.notice()?.includes('停顿前后'));
    assert.equal(await editor.textContent(), prompt);
    assert.equal(await editor.locator('[data-emotion]').count(), 0);
    assert.equal(posts.length, 0);
  }
  await editor.fill('甲乙丙');
  await editor.press('End');
  await button('整段情绪').click();
  await page.getByRole('menuitem', { name: '难过' }).click();
  await markFromEdge(ui, 'Home', 1, '开心');
  await send.click();
  await page.waitForFunction(() => window.receipt);
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].body.input.segments, [{ text: '甲', emotion: 'happy' }, { text: '乙丙', emotion: 'sad' }]);
  assert.equal(Object.hasOwn(posts[0].body.input.parameters, 'emotion'), false);
});

test('工作台选区新增第 4 笔，句末追加和删除实时更新第 5 笔，直接发送只提交当前可见文字', async t => {
  const segments = [...standard, { text: '今天', emotion: 'happy' }];
  const ui = await dubbingBrowser(t, 'draft', {
    model: 'one', selectedVoiceId: voice.voiceRef, prompt: '你好再见今天', segments,
  });
  const { page, posts, editor, send } = ui;
  await page.getByText(voice.name, { exact: true }).waitFor();
  await editor.press('End');
  await editor.press('ArrowLeft');
  await editor.press('z');
  await page.getByText('付费请求 3 笔', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.draft().segments), [...standard, { text: '今z天', emotion: 'happy' }]);
  await markFromEdge(ui, 'End', 1, '难过');
  const four = [...standard, { text: '今z', emotion: 'happy' }, { text: '天', emotion: 'sad' }];
  await page.getByText('付费请求 4 笔', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.draft().segments), four);
  assert.equal(await send.isEnabled(), true);
  await editor.press('End');
  await editor.press('x');
  await page.getByText('付费请求 5 笔', { exact: true }).waitFor();
  assert.equal(await send.isEnabled(), true);
  await editor.press('Backspace');
  await page.getByText('付费请求 4 笔', { exact: true }).waitFor();
  await page.keyboard.insertText('好');
  await markFromEdge(ui, 'End', 1, '开心');
  await page.getByText('付费请求 5 笔', { exact: true }).waitFor();
  const five = [...four, { text: '好', emotion: 'happy' }];
  assert.equal(posts.length, 0);
  await send.click();
  await page.waitForFunction(() => window.receipt);
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].body.input, {
    modelRef: 'one', voiceRef: voice.voiceRef, mode: 'standard', segments: five,
    parameters: { speed: 1, pitch: 0, volume: 1, format: 'mp3' },
  });
  const previous = await editor.elementHandle();
  await page.evaluate(() => window.mount('reedit'));
  await previous.waitForElementState('hidden');
  await page.getByText('付费请求 5 笔', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.draft().segments), five);
  await editor.locator('[data-emotion-label]').last().click();
  await page.getByRole('menuitem', { name: '难过' }).click();
  await page.getByText('付费请求 4 笔', { exact: true }).waitFor();
  await Promise.all([page.waitForResponse('**/api/v1/creation/turns'), send.click()]);
  assert.equal(posts.length, 2);
  assert.deepEqual(posts[1].body.input.segments, [...four, { text: '好', emotion: 'sad' }]);
});

test('长草稿刷新后 35 段合并为 34 笔，生成时一次提交原始有序分段', async t => {
  const segments = Array.from({ length: 34 }, (_, i) => ({ text: '第' + i + '句', emotion: i % 2 ? 'sad' : 'happy' }));
  segments.push({ text: '结尾', emotion: 'sad' });
  const { page, posts, editor, send } = await dubbingBrowser(t, 'draft', {
    model: 'one', selectedVoiceId: voice.voiceRef, prompt: segments.map(part => part.text).join(''), segments,
  });
  await page.reload();
  await page.evaluate(() => window.mount('creation'));
  await page.getByText(voice.name, { exact: true }).waitFor();
  await page.getByText('付费请求 34 笔', { exact: true }).waitFor();
  assert.equal(await editor.locator('[data-emotion-label]').count(), 35);
  assert.equal(posts.length, 0);
  await send.click();
  await page.waitForFunction(() => window.receipt);
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].body.input.segments, segments);
});

test('完整草稿不可用时按同一草稿恢复有序分段，纯文本、清空与受理不复活旧分段', async t => {
  const initial = { model: 'one', prompt: '你好再见', segments: standard };
  const { page, editor, posts } = await dubbingBrowser(t, 'draft', initial);
  const labels = editor.locator('[data-emotion-label]');
  const reloadFallback = async () => {
    const previous = await editor.elementHandle();
    await page.evaluate(() => window.mount('angle'));
    await previous.waitForElementState('hidden');
    await page.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase('miioo-creation-drafts');
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    }));
    await page.reload();
    await page.evaluate(() => window.mount('creation'));
    await editor.waitFor();
  };
  await labels.first().waitFor();
  await reloadFallback();
  assert.deepEqual(await labels.allTextContents(), ['开心', '难过']);
  assert.deepEqual(await page.evaluate(() => window.draft().segments), standard);
  const raw = JSON.stringify(initial);
  await editor.fill(raw);
  await reloadFallback();
  assert.equal(await editor.textContent(), raw);
  assert.equal(await labels.count(), 0);
  for (const method of ['acceptDraft', 'clearDrafts']) {
    await page.evaluate(value => window.mount('draft', value), initial);
    await labels.first().waitFor();
    await page.evaluate(method => window[method](), method);
    await reloadFallback();
    assert.equal(await editor.textContent(), '');
    assert.equal(await labels.count(), 0);
  }
  assert.equal(posts.length, 0);
});

test('键盘删除情绪标签立即取消对应标注，删空正文时不留孤立标签或隐藏情绪', async t => {
  const { page, posts, editor, send, button } = await dubbingBrowser(t, 'draft', {
    model: 'one', selectedVoiceId: voice.voiceRef, prompt: '你好再见', segments: standard,
  });
  await page.getByText(voice.name, { exact: true }).waitFor();
  await editor.press('Home');
  await editor.press('Delete');
  assert.deepEqual(await editor.locator('[data-emotion-label]').allTextContents(), ['难过']);
  assert.deepEqual(await page.evaluate(() => window.draft().segments), [{ text: '你好' }, standard[1]]);
  await send.click();
  await page.waitForFunction(() => window.receipt);
  assert.deepEqual(posts[0].body.input.segments, [{ text: '你好' }, standard[1]]);
  await editor.press('End');
  await editor.press('Backspace');
  await editor.press('Backspace');
  assert.equal(await editor.innerText(), '你好');
  assert.equal(await editor.locator('[data-emotion]').count(), 0);
  assert.equal(await button('整段情绪').isEnabled(), true);
  assert.equal(await page.evaluate(() => window.draft().segments), undefined);
  await editor.press('Backspace');
  await editor.press('Backspace');
  assert.equal(await send.isDisabled(), true);
  assert.equal(posts.length, 1);
});
