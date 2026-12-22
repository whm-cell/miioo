import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { dubbingBrowser, voice } from './lib/dubbing-browser.mjs';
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
