import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { hookFixture, flush } from './lib/workbench-hook-harness.mjs';

const modal = '../../src/components/NotificationCenterModal.jsx';
const log = { id: 'first', kind: 'notification', eventKind: 'completed', title: '创作完成', content: '已生成' };
const image = { name: '原图.png', downloadUrl: 'https://files.example/1?sig=a%2Bb&x=1', expiresAt: '2026-12-22T12:00:00Z' };

async function detailFixture(t, writeText) {
  const requests = [], copies = [], toasts = [];
  let links, buttons;
  const detail = await hookFixture(modal, 'NotificationDetailModal', {
    Button: 'button',
    element(type, props, ...children) {
      if (typeof type === 'function') return type(props);
      const text = children.flat().filter(child => typeof child === 'string' || typeof child === 'number').join('');
      if (type === 'a') links.push({ text, ...props });
      if (type === 'button') buttons.push({ text, ...props });
      return text;
    },
    apiGetNotificationDownloads(id, { signal }) {
      return new Promise((resolve, reject) => requests.push({ id, signal, resolve, reject }));
    },
    navigator: { clipboard: { writeText: writeText ?? (async value => copies.push(value)) } },
  });
  t.after(detail.unmount);
  function render(item = log) {
    links = [];
    buttons = [];
    const text = detail.render({ item, showToast: (...args) => toasts.push(args) });
    return { text, links, buttons };
  }
  return { render, requests, copies, toasts, unmount: detail.unmount };
}

test('列表卡片只显示两行截断的摘要，不放原件链接', async () => {
  const card = await hookFixture(modal, 'NotificationCard', { element: createElement });
  const html = renderToStaticMarkup(card.render({ item: { ...log, downloadUrl: image.downloadUrl } }));
  assert.match(html, /已生成/);
  assert.match(html, /-webkit-line-clamp:2/);
  assert.doesNotMatch(html, /files\.example|<a |复制链接/);
});

test('公告与失败日志不请求也不展示下载区', async t => {
  const h = await detailFixture(t);
  for (const item of [{ ...log, kind: 'announcement' }, { ...log, eventKind: 'failed' }]) {
    const { text, links } = h.render(item);
    assert.match(text, /已生成/);
    assert.doesNotMatch(text, /下载|复制|有效/);
    assert.equal(links.length, 0);
  }
  assert.equal(h.requests.length, 0);
});

test('详情展示多份原件、完整链接和时效，复制所选链接后提示成功', async t => {
  const h = await detailFixture(t);
  assert.match(h.render().text, /加载|正在获取/);
  const files = [image, { ...image, name: '第二张.png', downloadUrl: 'https://files.example/2?sig=b%3D' }];
  h.requests[0].resolve({ notificationId: log.id, ttlSeconds: 86400, items: files });
  await flush();
  const { text, links, buttons } = h.render();
  assert.match(text, /原始下载链接（24 小时内有效）/);
  assert.equal(h.requests.length, 1);
  assert.equal(links.length, 2);
  for (const [index, file] of files.entries()) {
    assert.ok(text.includes(file.name));
    assert.equal(links[index].text, file.downloadUrl);
    assert.equal(links[index].href, file.downloadUrl);
    assert.match(links[index].className, /select-text/);
  }
  await buttons.filter(button => button.text === '复制链接')[1].onClick();
  assert.deepEqual(h.copies, [files[1].downloadUrl]);
  assert.deepEqual(h.toasts, [['链接已复制', 'success']]);
});

test('按实际有效期提示，剪贴板拒绝写入时保留明文供手动复制', async t => {
  const h = await detailFixture(t, async () => { throw new Error('无权限'); });
  h.render();
  h.requests[0].resolve({ notificationId: log.id, ttlSeconds: 3600, items: [image] });
  await flush();
  const { text, buttons } = h.render();
  assert.match(text, /1 小时内有效/);
  await buttons.find(button => button.text === '复制链接').onClick();
  assert.deepEqual(h.toasts, [['复制失败，请手动选中链接复制', 'warning']]);
  assert.equal(h.render().links[0].text, image.downloadUrl);
});

test('失败可重试同一条日志，重试后空结果与失败分开展示', async t => {
  const h = await detailFixture(t);
  h.render();
  h.requests[0].reject(new Error('请求失败'));
  await flush();
  const failed = h.render();
  assert.match(failed.text, /失败/);
  assert.doesNotMatch(failed.text, /暂无/);
  failed.buttons.find(button => button.text === '重试').onClick();
  assert.match(h.render().text, /加载|正在获取/);
  assert.deepEqual(h.requests.map(request => request.id), [log.id, log.id]);
  h.requests[1].resolve({ notificationId: log.id, ttlSeconds: 86400, items: [] });
  await flush();
  assert.match(h.render().text, /暂无可用下载链接（作品可能已删除或仍在同步中）/);
});

test('切换和关闭取消下载请求，迟到响应不覆盖新详情，重开重新取链接', async t => {
  const h = await detailFixture(t);
  const next = { ...log, id: 'second' };
  h.render();
  h.render(next);
  assert.equal(h.requests[0].signal.aborted, true);
  assert.equal(h.requests[1].id, next.id);
  h.requests[1].resolve({ notificationId: next.id, ttlSeconds: 86400, items: [] });
  await flush();
  h.requests[0].resolve({ notificationId: log.id, ttlSeconds: 86400, items: [image] });
  await flush();
  assert.match(h.render(next).text, /暂无可用下载链接/);
  h.render(log);
  h.unmount();
  assert.equal(h.requests[2].signal.aborted, true);
  const reopened = await detailFixture(t);
  assert.equal(reopened.render().links.length, 0);
  assert.equal(reopened.requests[0].id, log.id);
});
