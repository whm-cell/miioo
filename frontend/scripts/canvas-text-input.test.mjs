import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { hookFixture } from './lib/workbench-hook-harness.mjs';
import { stageCanvasResult } from '../src/components/canvas/CanvasServerResults.js';
import { getCanvasOperationLocks } from '../src/components/canvas/CanvasOperationGuards.js';

function textSession(data) {
  const page = readFileSync(new URL('../src/pages/CanvasPage.jsx', import.meta.url), 'utf8');
  const callback = page.slice(page.indexOf('  const commitUserText ='), page.indexOf('  const textEditor ='));
  let nodes = [{ id: 'text-1', type: 'text', data }];
  const context = vm.createContext({
    useCallback: fn => fn, history: { getCurrentNodes: () => nodes },
    readOnly: false, getCanvasOperationLocks,
    setNodes: update => { nodes = update(nodes); return true; },
    stageCanvasResult,
  });
  vm.runInContext(callback + ';globalThis.submit = commitUserText;', context);
  return { submit: value => context.submit('text-1', value), current: () => nodes[0].data };
}

test('页面正文提交允许删除最后一个字，并保留可回选的旧结果', () => {
  const session = textSession({ content: '今', canvasNodeState: { currentResultId: 'old', currentResult: { resultId: 'old', text: '今' }, outputVersion: 0 } });
  assert.equal(session.submit(''), true);
  assert.equal(session.current().content, '');
  assert.equal(session.current().canvasNodeState.currentResult.text, '今');
  assert.equal(session.current().canvasPendingResult[0].value.text, '');
});

async function mount(initialContent = '# 标题', onChange) {
  const changes = [], listeners = new Map();
  let options, markdown = initialContent, pending, finishes = 0;
  const blur = () => { editor.isFocused = false; options.onBlur({ editor }); };
  const update = value => { markdown = value; options.onUpdate({ editor }); };
  const flush = () => {
    if (pending === undefined) return;
    const value = pending;
    pending = undefined;
    update(value);
  };
  const editor = { isDestroyed: false, isFocused: true, view: { composing: false, dom: { blur }, domObserver: { flush } },
    commands: { blur: () => setImmediate(blur) },
    storage: { markdown: { getMarkdown: () => markdown } } };
  const fixture = await hookFixture('../../src/components/canvas/CanvasInlineTextEditor.jsx', 'CanvasInlineTextEditor', {
    element: (_, props) => props, EditorContent: 'editor', window: { setTimeout },
    useEditor: (value) => { options = value; return editor; }, createCanvasTextEditorExtensions: () => [],
    document: { addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: (name) => listeners.delete(name) },
  });
  const render = content => fixture.render({ initialContent: content,
    onContentChange: value => { changes.push(value); onChange?.(value); }, onFinish: () => finishes++ });
  const handlers = render(initialContent);
  handlers.ref.current = { contains: target => target === 'inside' };
  return { ...handlers, changes, editor, listeners, blur, render, update, unmount: fixture.unmount,
    updateDOM: value => { pending = value; queueMicrotask(flush); }, finishes: () => finishes };
}
test('无修改退出不改写Markdown，失焦不重复结束', async () => {
  const state = await mount();
  state.blur();
  state.blur();
  assert.deepEqual(state.changes, []);
  assert.equal(state.finishes(), 1);
});
test('标题、粗体、列表和删除同步，同值不重复提交', async () => {
  const state = await mount();
  for (const value of ['# 新标题', '**粗体**', '- 列表', '']) state.update(value);
  state.update('');
  assert.deepEqual(state.changes, ['# 新标题', '**粗体**', '- 列表', '']);
});
test('组合结束立即排入正文结果，外部回传和紧接的失焦不重复入队', async () => {
  const session = textSession({ content: '' });
  const state = await mount('', session.submit);
  state.onCompositionStart();
  state.update('ni'); state.update('nihao');
  state.update('你好');
  const rerendered = state.render('外部回传');
  assert.deepEqual(state.changes, []);
  rerendered.onCompositionEnd();
  assert.equal(session.current().canvasPendingResult?.[0].value.text, '你好');
  state.update('你好');
  state.blur();
  assert.equal(session.current().canvasPendingResult.length, 1);
  assert.equal(state.finishes(), 1);
});
test('最终中文仍待编辑器同步时，两种失焦顺序都只提交中文一次', async () => {
  for (const blurFirst of [true, false]) {
    const state = await mount('');
    state.onCompositionStart();
    state.update('ni');
    if (blurFirst) state.blur();
    assert.deepEqual(state.changes, []);
    assert.equal(state.finishes(), 0);
    state.updateDOM('你');
    state.onCompositionEnd();
    if (!blurFirst) state.blur();
    assert.deepEqual(state.changes, ['你']);
    assert.equal(state.finishes(), 1);
    await Promise.resolve();
    assert.deepEqual(state.changes, ['你']);
  }
});
test('编辑器仍在组词时不提交，下一轮仍受保护', async () => {
  const state = await mount('');
  state.update('你好');
  state.editor.view.composing = true;
  state.update('你好shi');
  assert.deepEqual(state.changes, ['你好']);
  state.editor.view.composing = false;
  state.update('你好世界');
  assert.deepEqual(state.changes, ['你好', '你好世界']);
});
test('外部点击同步提交最终正文，清理监听', async () => {
  const state = await mount();
  state.listeners.get('pointerdown')({ target: 'inside' });
  assert.equal(state.finishes(), 0);
  state.editor.view.composing = true;
  state.update('最终正文');
  state.listeners.get('pointerdown')({ target: 'outside' });
  assert.deepEqual(state.changes, ['最终正文']);
  assert.equal(state.finishes(), 1);
  state.unmount();
  assert.equal(state.listeners.size, 0);
});
