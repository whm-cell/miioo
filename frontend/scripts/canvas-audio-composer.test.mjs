import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { dubbingBrowser, voice } from './lib/dubbing-browser.mjs';

const read = (name) => readFileSync(new URL(`../src/components/${name}`, import.meta.url), 'utf8');
const selected = { id: voice.voiceRef, name: voice.name, source: voice.source, modelRef: 'one' };
const effects = { toneValues: { brightness: 18 }, selectedEffects: ['echo'] };

test('模型可用时提示补选音色，确认不自动发，空正文轻提示，普通花括号执行一笔', async t => {
  const { editor, posts, button, send, pickVoice, page } = await dubbingBrowser(t, 'canvas', { effects });
  await button('同款配音').waitFor();
  assert.equal(await send.isEnabled(), true);
  await send.click();
  await pickVoice();
  await editor.fill('  ');
  await send.click();
  await page.waitForFunction(() => window.notice() === '请先输入台词');
  assert.deepEqual(posts, []);
  await editor.fill('  {变量}台词  ');
  await send.click();
  await page.waitForFunction(() => window.receipt);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].path, '/api/v1/canvases/art/executions');
  const { body } = posts[0];
  assert.equal(body.modelRef, 'one');
  assert.equal(body.operation, 'audio.generate');
  assert.deepEqual([body.baseRevision, body.expectedOutputVersion], [5, 2]);
  assert.deepEqual(body.parameters, { voiceRef: voice.voiceRef, text: '  {变量}台词  ',
    parameters: { speed: 1, volume: 1, pitch: 0 } });
});

test('音频使用独立高级创作组件，草稿状态保留在常驻节点外壳', () => {
  assert.match(read('canvas/CanvasCreationPanel.jsx'), /<CanvasAudioCreationPanel/);
  assert.match(read('canvas/CanvasNodeShell.jsx'), /audioDraft/);
});
test('旧模型已移除时，节点和弹窗均保留正文、明确提示并阻止执行', async t => {
  const { editor, posts, button, send, page } = await dubbingBrowser(t, 'canvas', { model: 'gone', prompt: '台词', voice: selected, effects });
  for (const expanded of [false, true]) {
    if (expanded) await button('更多参数').click();
    await page.getByRole('status').filter({ hasText: '模型不可用，请重新选择模型' }).waitFor();
    assert.equal(await editor.textContent(), '台词');
    assert.equal(await send.isDisabled(), true);
    await editor.press('Enter');
    assert.equal(posts.length, 0);
  }
});
test('音频空编辑区光标让开音色卡片12px，非空保留绕排', () => {
  const source = read('canvas/CanvasAudioCreationPanel.jsx');
  const editor = read('creation/CreationPromptEditor.jsx');
  const css = read('canvas/canvas-nodes.css');
  assert.match(source, /voiceWrapGap=\{12\}/);
  assert.match(editor, /data-empty=\{!hasContent\}/);
  assert.match(css, /\.canvas-audio-creation-panel \.creation-prompt-editor--voice-wrap\[data-empty='true'\]\s*\{[^}]*padding-left: var\(--creation-voice-wrap-width\)/s);
  assert.match(css, /\.canvas-audio-creation-panel \.creation-prompt-editor--voice-wrap\[data-empty='true'\]::before\s*\{\s*display: none;/s);
});
test('复用高级编辑、音色弹窗和工具栏，不新增模式开关', () => {
  assert.ok(existsSync(new URL('../src/components/canvas/CanvasAudioCreationPanel.jsx', import.meta.url)));
  const source = read('canvas/CanvasAudioCreationPanel.jsx');
  for (const component of ['CreationPromptEditor', 'CreationDubbingAdvancedToolbar', 'DubbingVoiceModal', 'useCreationPromptInteraction']) assert.ok(source.includes(component));
  assert.match(source, /dubbingAdvancedEnabled: true/);
  assert.match(source, /getPromptSnapshot/);
  assert.match(source, /currentVoice=\{voice\?\.id\}/);
  assert.match(source, /handleFileSelect:/);
  assert.doesNotMatch(source, /onAdvancedChange/);
});
test('节点和弹窗都不提供情绪或效果器，展开后按同名型号的实际能力过滤，缺失和自定义型号关闭菜单', async t => {
  const { page, editor, posts, button } = await dubbingBrowser(t, 'canvas', { prompt: '正文', voice: selected, effects });
  const css = read('canvas/canvas-nodes.css');
  const rows = page.locator('.canvas-audio-creation-panel__advanced-row');
  const assertNoEmotionOrEffects = async () => {
    await editor.selectText();
    assert.equal(await page.getByRole('button', { name: /情绪|效果器/ }).count(), 0);
    assert.equal(await page.getByText('叠加效果器', { exact: true }).count(), 0);
    assert.equal(await page.getByRole('menu', { name: '情绪选择' }).count(), 0);
  };
  await button('同款配音').waitFor();
  assert.equal(await rows.count(), 1);
  await assertNoEmotionOrEffects();
  await button('更多参数').click();
  await page.getByRole('dialog', { name: '编辑提示词' }).waitFor();
  assert.equal(await rows.count(), 2);
  assert.equal(await rows.first().getByRole('button', { name: '上传文本' }).count(), 1);
  assert.equal(await rows.last().getByRole('button', { name: '发送创作请求' }).count(), 1);
  await assertNoEmotionOrEffects();
  assert.equal(await button('停顿').count(), 1);
  await editor.press('End');
  await button('语气词').click();
  assert.deepEqual(await page.getByRole('menuitem').allTextContents(), ['笑声', '喷鼻息']);
  await page.getByRole('menuitem', { name: '笑声' }).click();
  await button('同款配音').click();
  await page.getByText('同款配音', { exact: true }).last().click();
  assert.equal(await button('停顿').count(), 0);
  await assertNoEmotionOrEffects();
  await button('语气词').click();
  assert.deepEqual(await page.getByRole('menuitem').allTextContents(), ['咳嗽']);
  await button('同款配音').click();
  await page.getByText('未声明', { exact: true }).click();
  for (const name of ['未声明', '自定义']) {
    if (name === '自定义') {
      await button('未声明').click();
      await page.getByText(name, { exact: true }).click();
    }
    await button(name).waitFor();
    await assertNoEmotionOrEffects();
    assert.equal(await button('停顿').count(), 0);
    assert.equal(await button('语气词').count(), 0);
    assert.equal(await page.getByRole('menuitem').count(), 0);
  }
  await button('缩小编辑框').click();
  assert.equal(await rows.count(), 1);
  await assertNoEmotionOrEffects();
  assert.equal(posts.length, 0);
  assert.match(css, /\.canvas-audio-creation-panel\s*\{[^}]*width: 700px/s);
  assert.match(css, /\.canvas-audio-creation-panel \.composer-surface__toolbar\s*\{[^}]*flex-direction: column;[^}]*align-items: stretch;/s);
  assert.match(css, /\.canvas-audio-creation-panel__advanced-row\s*\{[^}]*justify-content: space-between;[^}]*gap: 32px;/s);
  assert.doesNotMatch(css, /\.canvas-audio-creation-panel__controls\s*\{/);
  assert.match(css, /\.canvas-audio-creation-panel \.composer-surface__body\s*\{[^}]*height: 110px/s);
});

test('画布直接输入、粘贴与文件导入保留开闭情绪标记并拒绝发送，不把标记转换成情绪控件', async t => {
  const { page, editor, posts, button, send } = await dubbingBrowser(t, 'canvas', { voice: selected });
  await page.getByText(voice.name, { exact: true }).waitFor();
  const feedback = page.getByRole('status').filter({ hasText: '不支持情绪标记' });
  await editor.fill('{HaPpY}直接输入');
  await editor.press('Enter');
  await feedback.waitFor();
  assert.deepEqual(posts, []);
  await button('更多参数').click();
  await editor.selectText();
  await editor.evaluate((element) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', '{sad}粘贴{/sad}');
    element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
  });
  assert.equal(await editor.textContent(), '{sad}粘贴{/sad}');
  assert.equal(await editor.locator('[data-emotion]').count(), 0);
  await send.click();
  await feedback.waitFor();
  assert.deepEqual(posts, []);
  await page.locator('input[type="file"][accept*=".txt"]').setInputFiles({
    name: 'test.txt', mimeType: 'text/plain', buffer: Buffer.from('文档\n{/SAD}'),
  });
  await feedback.waitFor({ state: 'hidden' });
  assert.equal(await editor.textContent(), '文档\n{/SAD}');
  await send.click();
  await feedback.waitFor();
  assert.deepEqual(posts, []);
});

test('画布历史情绪标签只可移除，保留正文、换行、停顿与语气词，清除前零执行', async t => {
  const html = '<span data-emotion="true" data-emotion-key="happy"><span data-emotion-label>开心</span>'
    + '<span data-emotion-text>甲<br>乙<span data-dubbing-inline-tag="pause" data-dubbing-inline-value="#1.20#">1.20s</span>'
    + '丙<span data-dubbing-inline-tag="interjection" data-dubbing-inline-value="笑声">笑声</span></span></span>';
  const { page, editor, posts, send } = await dubbingBrowser(t, 'canvas', { prompt: '{happy}甲\n乙<#1.20#>丙(laughs){/happy}',
    snapshot: { html }, voice: selected });
  await page.getByText(voice.name, { exact: true }).waitFor();
  const label = editor.locator('[data-emotion-label]');
  await label.click();
  assert.equal(await page.getByRole('menu', { name: '情绪选择' }).count(), 0);
  await send.click();
  await page.getByRole('status').filter({ hasText: '不支持情绪标记' }).waitFor();
  assert.equal(posts.length, 0);
  await label.hover();
  await editor.getByRole('button', { name: '移除情绪' }).click();
  assert.equal(await editor.locator('[data-emotion]').count(), 0);
  await send.click();
  await page.waitForFunction(() => window.receipt);
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].body.parameters, { voiceRef: voice.voiceRef, text: '甲\n乙<#1.20#>丙(laughs)',
    parameters: { speed: 1, volume: 1, pitch: 0 } });
});

test('旧配音同步与长文均在出站前拒绝，真实多角度 Hook 仍只发图片请求', async t => {
  const { page, posts, button } = await dubbingBrowser(t, 'angle');
  for (const text of ['短句', '长文'.repeat(2000)]) {
    await assert.rejects(page.evaluate(prompt => window.legacy({ genType: 'dubbing', model: 'speech-2.8-turbo', prompt }), text), /配音请使用工作台/);
  }
  assert.deepEqual(posts, []);
  await button('生成多机位').click();
  await page.waitForFunction(() => window.receipt);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].path, '/api/creation/images/generate');
  assert.equal(posts[0].body.project_id, 'project');
  assert.match(posts[0].body.prompt, /水平45度，垂直15度/);
});
