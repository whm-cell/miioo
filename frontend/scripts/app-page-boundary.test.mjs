import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const source = read('src/components/feedback/PageErrorBoundary.jsx');
const handler = source.slice(source.indexOf('  handleRetry ='), source.indexOf('  render()'));
function fixture(reloadOnRetry) {
  let reloads = 0, resets = 0, callbacks = 0;
  const instance = new Function('window', 'return new class { ' + handler + ' }')({ location: { reload: () => reloads++ } });
  instance.props = { reloadOnRetry, onRetry: () => callbacks++ };
  instance.setState = () => resets++;
  return { instance, snapshot: () => ({ reloads, resets, callbacks }) };
}
test('顶层错误不自动刷新，只有主动重试才刷新', () => {
  const f = fixture(true);
  assert.deepEqual(f.snapshot(), { reloads: 0, resets: 0, callbacks: 0 });
  f.instance.handleRetry();
  assert.deepEqual(f.snapshot(), { reloads: 1, resets: 0, callbacks: 0 });
});
test('原项目页重试仍重置错误并执行回调，不刷新', () => {
  const f = fixture(false); f.instance.handleRetry();
  assert.deepEqual(f.snapshot(), { reloads: 0, resets: 1, callbacks: 1 });
});
test('加载反馈静态导入且不依赖动画和远程资源', () => {
  const boundary = read('src/components/feedback/AppPageBoundary.jsx');
  assert.match(boundary, /role="status"/);
  assert.match(boundary, /加载中/);
  assert.match(boundary, /reloadOnRetry/);
  assert.doesNotMatch(boundary, /LoadingAnimation|https?:|setTimeout|location.reload/);
});
test('首页保留页面边界，分享和剪辑保留独立入口', () => {
  const app = read('src/App.jsx');
  assert.match(app, /<AppPageBoundary key="home">/);
  assert.match(app, /<SharedCanvasPage token=/);
  assert.ok(app.includes("<CompositionEditorPage />"));
  assert.equal((app.match(/<AppPageBoundary /g) || []).length, 1);
});

test('Home 主内容和常驻工作台分别承接各自的懒加载与错误重试', () => {
  const home = read('src/pages/Home.jsx');
  const boundaries = [...home.matchAll(/<PageErrorBoundary\b[\s\S]*?<\/PageErrorBoundary>/g)];
  assert.equal(boundaries.length, 2);
  const [[main], [creation]] = boundaries;
  assert.match(main, /key=\{pageKey\} onRetry=\{\(\) => \{\s*if \(activeProject\?\.id\) loadProjectDetails\(activeProject\.id\);/);
  assert.match(main, /<HomeSloganText\b/);
  assert.match(main, /<StoryboardPage\b/);
  assert.match(main, /<AssetsPage\b/);
  assert.doesNotMatch(main, /<CreationPage\b/);
  assert.match(home.slice(boundaries[0].index + main.length, boundaries[1].index),
    /^\s*<div style=\{\{ display: activeKey === 'create' \? 'flex' : 'none', [^\n]+>\s*$/);
  assert.match(creation, /key=\{`\$\{pageKey\}:\$\{assetOwnerId \?\? 'guest'\}`}\s*>/);
  assert.match(creation, /<CreationPage\s+ownerId=\{assetOwnerId\}/);
  assert.doesNotMatch(creation, /onRetry=|reloadOnRetry|loadProjectDetails/);
  for (const region of [main, creation]) assert.match(region, /<Suspense fallback=\{pageLoadingFallback\}>/);
});
