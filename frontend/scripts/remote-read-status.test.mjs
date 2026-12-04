import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { SourceTextModule, SyntheticModule } from 'node:vm';
import { transformWithOxc } from 'vite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as jsxRuntime from 'react/jsx-runtime';
import { getErrorMessage } from '../src/api/error.js';

const source = readFileSync(new URL('../src/components/feedback/RemoteReadStatus.jsx', import.meta.url), 'utf8');
const transformed = await transformWithOxc(source, 'RemoteReadStatus.jsx', { jsx: { runtime: 'automatic' } });
const module = new SourceTextModule(transformed.code);
await module.link((name) => {
  const modules = {
    'react/jsx-runtime': jsxRuntime,
    '../../api/error.js': { getErrorMessage },
    './ListLoading': { default: () => createElement('span', { role: 'status' }, '正在读取，请稍候…') },
    '../ui': { Button: ({ children, onClick }) => createElement('button', { onClick }, children) },
  };
  const exports = modules[name];
  assert.ok(exports, `Unexpected import ${name}`);
  return new SyntheticModule(Object.keys(exports), function () {
    for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
  });
});
await module.evaluate();
const render = (props) => renderToStaticMarkup(createElement(module.namespace.default, props));

test('成功读取不输出加载或错误提示', () => {
  assert.equal(render({}), '');
});
test('等待时优先显示读取状态，不显示旧错误与重试按钮', () => {
  const html = render({ loading: true, error: '旧错误', onRetry() {} });
  assert.match(html, /role="status"/);
  assert.doesNotMatch(html, /旧错误|<button/);
});
test('读取失败显示错误和显式重试入口', () => {
  const html = render({ error: '读取失败', onRetry() {} });
  assert.match(html, /role="alert"/);
  assert.match(html, /读取失败/);
  assert.match(html, /<button>重试<\/button>/);
});
test('后台创作历史返回 Error 时显示错误文本，已打开页面可以继续渲染', () => {
  const html = render({ error: new Error('创作历史读取失败'), onRetry() {} });
  assert.match(html, /role="alert"/);
  assert.match(html, /创作历史读取失败/);
  assert.match(html, /<button>重试<\/button>/);
});
