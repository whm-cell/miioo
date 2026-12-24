import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/components/canvas/TextCanvasNode.jsx', import.meta.url), 'utf8');
const handlers = source.slice(source.indexOf('  const handleDoubleClick'), source.indexOf('  const handleFileChange'));

function editText(guest) {
  const events = [];
  const data = {
    onGuestLogin: guest ? () => events.push('login') : undefined,
    onCancelPendingClick: () => events.push('cancel'),
    onEnterEditing: () => events.push('inline'),
    onEditContent: () => events.push('editor'),
  };
  const { handleDoubleClick, handleToolbarAction } = vm.runInNewContext(
    handlers + '\n({ handleDoubleClick, handleToolbarAction })',
    { data, id: 'letter', editing: false, setEditing: value => events.push(value) },
  );
  handleToolbarAction('edit');
  handleDoubleClick({ target: { closest: () => null }, stopPropagation() {} });
  return events;
}

test('官方画布访客从文字工具栏或双击正文编辑都只触发登录', () => {
  assert.deepEqual(editText(true), ['cancel', 'login', 'cancel', 'login']);
});

test('个人画布仍可打开文字编辑器并双击就地编辑', () => {
  assert.deepEqual(editText(false), ['cancel', 'editor', 'cancel', 'inline', true]);
});
