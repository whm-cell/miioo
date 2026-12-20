// NODE_PATH 指向本机已安装 Playwright。真实 Home 路由、登录恢复和页面事件，仅 HTTP 上游隔离。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';

const { chromium } = createRequire(import.meta.url)('playwright');
const dir = mkdtempSync(join(tmpdir(), 'pw-acceptance-storyboard-'));
const report = [];
let server, base, browser, active;
before(async () => {
  const entry = resolve('storyboard-click.jsx');
  const source = `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import './src/index.css';
    import Home from './src/pages/Home.jsx';
    import GlobalToast from './src/components/feedback/GlobalToast.jsx';
    createRoot(document.getElementById('root')).render(<React.StrictMode><Home/><GlobalToast/></React.StrictMode>);
  `;
  const { output } = await build({
    configFile: false, envFile: false, logLevel: 'error', cacheDir: join(dir, 'cache'),
    plugins: [react(), tailwind(), { name: 'storyboard-click', resolveId: id => id === entry ? entry : null,
      load: id => id === entry ? source : null }],
    build: { write: false, target: 'esnext', minify: false, rollupOptions: { input: entry } },
  });
  const files = new Map(output.map(file => ['/' + file.fileName, file]));
  const html = '<!DOCTYPE html><meta charset="utf-8"><div id="root"></div>'
    + output.filter(f => f.fileName.endsWith('.css')).map(f => '<link rel="stylesheet" href="/' + f.fileName + '">').join('')
    + '<script type="module" src="/' + output.find(f => f.isEntry).fileName + '"></script>';
  server = createServer(async (req, res) => {
    const path = req.url.split('?')[0];
    const send = (type, data) => { res.setHeader('Content-Type', type); res.end(data); };
    if (path.startsWith('/project/')) return send('text/html', html);
    if (files.has(path)) {
      const file = files.get(path);
      return send(path.endsWith('.css') ? 'text/css' : 'application/javascript', file.code ?? file.source);
    }
    if (path.startsWith('/images/')) return send('image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="red"/></svg>');
    if (!path.startsWith('/api/')) { res.writeHead(404).end(); return; }
    const state = active;
    try {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const event = { method: req.method, path: req.url, contentType: req.headers['content-type'], body: raw ? JSON.parse(raw) : undefined };
      state.http.push(event);
      const result = await state.reply(path, event);
      if (result === 'disconnect') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '90' });
        return res.write('{"id":', () => res.destroy());
      }
      res.statusCode = event.status || 200;
      send('application/json', JSON.stringify(result));
    } catch (error) {
      state.errors.push(error.stack);
      res.writeHead(500).end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  console.log('Evidence', dir, base);
  browser = await chromium.launch({ channel: 'chrome', headless: true });
});
after(async () => {
  await browser?.close();
  server?.closeAllConnections();
  server?.close();
  writeFileSync(join(dir, 'report.html'), '<!doctype html><meta charset="utf-8"><h1>分镜联动</h1>' +
    report.map(({ title, id, shots }) => '<p><a href="' + id + '.json">' + title + '</a> ' +
      shots.map(name => '<a href="' + name + '">' + name + '</a>').join(' ') + '</p>').join(''));
});

const uid = n => '5187abef-1562-43c4-9871-' + String(n).padStart(12, '0');
const episodes = [1, 2, 3].map(i => ({ id: 'ep' + i, title: '剧集' + i, episodeNumber: i, projectId: 'p', text: '剧本', status: 'published' }));
const project = { id: 'p', name: '样片', revision: 3, aspectRatio: '16:9', status: 'active' };
const homeKey = 'miioo:pending_storyboard_generation:u:p';
const pendingKey = 'miioo:pending_tasks';
const modelRef = 'onelink:model:m1';
const board = (episodeId, count, version = 1) => {
  const set = { id: episodeId + '-v' + version, projectId: 'p', episodeId, revision: 7, version };
  return { set: count ? set : null, shots: Array.from({ length: count }, (_, n) => ({
    id: uid(Number(episodeId.at(-1)) * 1000 + version * 100 + n), setId: set.id, episodeId, projectId: 'p', shotNumber: n + 1,
    description: episodeId + '场景' + (n + 1) + '版本' + version, revision: 1, durationSeconds: 5,
    imagePrompt: '静态' + n, videoPrompt: '动态' + n, dialogues: [], subjectIds: [], creationForm: {},
  })) };
};
function upstream(counts) {
  return {
    http: [], requests: [], errors: [], shots: [], ui: [], posts: [], jobs: [], user: 'u', model: modelRef,
    boards: Object.fromEntries(episodes.map((ep, i) => [ep.id, board(ep.id, counts[i])])),
    async reply(path, event) {
      const { body, method } = event;
      if (path === '/api/auth/get-session') return { user: { id: this.user }, session: { id: 'browser' } };
      if (path === '/api/v1/me' || path === '/api/v1/me/profile') return { userId: this.user, sessionId: 'browser', name: '测试' };
      if (path === '/api/v1/providers/onelink/models') return { items: this.model ? [
        { modelRef: this.model, modelId: 'm1', name: '模型', enabled: true, runnable: true, category: 'chat',
          image: { runnable: true, enabled: true, parameters: { allowedSizes: ['2K'], allowedAspectRatios: ['16:9'] } },
          adaptation: { metadata: { contextWindow: 32000 } } }] : [], defaults: [{ usage: 'chat', effective: true, modelRef: this.model }] };
      if (path === '/api/v1/drama-projects') return { items: [project, { ...project, id: 'q', name: '另一个项目' }] };
      if (path === '/api/v1/drama-projects/q') return { ...project, id: 'q', name: '另一个项目' };
      if (path === '/api/v1/drama-projects/q/episodes') return { items: [] };
      if (path === '/api/v1/drama-projects/p') return project;
      if (path.endsWith('/episodes')) return { items: this.episodes || episodes };
      if (path.endsWith('/candidates')) return { items: this.candidates || [], revision: 1 };
      if (path === '/api/v1/assets/resolve') return { assets: body.assetIds.map(assetId => ({ assetId, available: true, originalUrl: '/images/' + assetId })) };
      if (path.endsWith('/image-generations')) {
        const job = { id: 'media', projectId: 'p', state: 'pending', action: 'shot_image', itemId: path.split('/')[4] };
        this.jobs.push(job);
        return job;
      }
      if (path.startsWith('/api/v1/drama-shots/') && method === 'PATCH') {
        const row = Object.values(this.boards).flatMap(b => b.shots).find(r => r.id === path.split('/')[4]);
        assert.equal(body.baseRevision, row.revision);
        const { requestId, baseRevision, ...fields } = body;
        Object.assign(row, fields);
        row.revision++;
        this.boards[row.episodeId].set.revision++;
        return row;
      }
      const episodeId = path.split('/')[4];
      if (path.endsWith('/shots') && method === 'POST') {
        const b = this.boards[episodeId];
        const added = { ...b.shots[0], id: uid(9999), shotNumber: body.shotNumber, description: '' };
        b.shots.push(added);
        b.set.revision++;
        return added;
      }
      if (path.endsWith('/storyboard')) {
        assert.equal(method, 'GET');
        assert.ok(this.boards[episodeId]);
        if (this.failRead) { event.status = 503; return { error: { code: 'UNAVAILABLE' } }; }
        return this.boards[episodeId];
      }
      if (path.endsWith('/storyboard/generations')) {
        assert.equal(method, 'POST');
        this.posts.push(event);
        if (this.reject) { event.status = this.reject; return { error: { code: 'INPUT_INVALID', message: '拒绝提交' } }; }
        let job = this.jobs.find(item => item.requestId === body.requestId);
        if (!job) {
          job = { id: 'task' + this.jobs.length, projectId: 'p', itemId: episodeId, requestId: body.requestId,
            modelRef: body.modelRef, action: 'storyboard_generate', state: 'pending' };
          this.jobs.push(job);
        }
        if (this.hold) await this.hold.promise;
        if (this.drop) return 'disconnect';
        return { ...job, ...this.receipt };
      }
      if (path.startsWith('/api/v1/drama-projects/p/tasks/')) {
        assert.equal(method, 'GET');
        const job = this.jobs.find(item => path.endsWith('/' + item.id));
        assert.ok(job, path);
        if (this.holdQuery) await this.holdQuery.promise;
        if (job.action === 'shot_image') {
          this.candidates = [{ id: uid(8), shotId: job.itemId, assetId: uid(9), mediaType: 'image', taskId: job.id, source: 'generated' }];
          return { ...job, state: 'succeeded', output: [{ shotId: job.itemId, candidateIds: [uid(8)] }] };
        }
        if (this.query === 'offline') return 'disconnect';
        if (this.query === 404) { event.status = 404; return { error: { code: 'TASK_NOT_FOUND' } }; }
        const state = this.query || (this.compete && this.boards[job.itemId].set.version > 1 && !job.output ? 'conflicted' : 'succeeded');
        if (state === 'succeeded' && !job.output) {
          this.boards[job.itemId] = board(job.itemId, 1, 2);
          job.output = { storyboardSet: this.boards[job.itemId].set };
          this.failRead = this.failResult;
        }
        return { ...job, state, ...this.replyOverride };
      }
      assert.equal(method, 'GET', path);
      return { items: [] };
    },
  };
}
const button = (page, name) => page.getByRole('button', { name, exact: true });
const wait = async (check, timeout = 7000) => {
  const until = Date.now() + timeout;
  while (!await check()) {
    assert.ok(Date.now() < until, '等待超时 ' + check);
    await new Promise(resolve => setTimeout(resolve, 30));
  }
};
const storage = page => page.evaluate(() => ({
  tasks: JSON.parse(localStorage.getItem('miioo:pending_tasks') || '[]'),
  home: JSON.parse(localStorage.getItem('miioo:pending_storyboard_generation:u:p')),
  archive: Object.keys(localStorage).filter(key => key.includes(':superseded:')),
  journal: Object.entries(sessionStorage).filter(([key]) => key.startsWith('mio:project-write:')).map(([, raw]) => JSON.parse(raw)),
}));
async function scenario(t, { counts = [1, 0, 1], step = 'storyboard', records = {}, setup } = {}) {
  const state = active = upstream(counts);
  state.title = t.name;
  state.id = t.name.split(' ')[0];
  const context = await browser.newContext({ viewport: { width: 1620, height: 960 }, serviceWorkers: 'block',
    storageState: { cookies: [], origins: [{ origin: base,
      localStorage: Object.entries({ miioo_unlocked_steps_p: ['subject'], ...records }).map(([name, value]) => ({ name, value: JSON.stringify(value) })) }] } });
  await context.route('**/*', route => route.request().url().startsWith(base + '/') ? route.continue() : route.abort());
  context.on('request', req => {
    const url = new URL(req.url());
    if (url.pathname.startsWith('/api/')) state.requests.push([req.method(), url.pathname + url.search]);
  });
  const shot = async (page, name) => {
    const file = state.id + '-' + name + '.png';
    state.shots.push(file);
    state.ui.push({ name, text: (await page.locator('body').innerText()).slice(-1000), storage: await storage(page) });
    await page.screenshot({ path: join(dir, file) });
  };
  t.after(async () => {
    try {
      for (const page of context.pages()) if (!page.isClosed()) await shot(page, 'end-' + state.shots.length);
    } finally {
      await context.close();
      report.push(state);
      writeFileSync(join(dir, state.id + '.json'), JSON.stringify(state, null, 2));
    }
    assert.deepEqual(state.errors, []);
    assert.equal(state.posts.length, state.requests.filter(([m, url]) => m === 'POST' && /\/storyboard\/(generations|rework)$/.test(url)).length);
  });
  await setup?.(state, context);
  const open = async () => {
    const page = await context.newPage();
    page.setDefaultTimeout(5500);
    page.on('pageerror', error => state.errors.push(error.stack));
    await page.goto(base + '/project/p/' + step);
    return page;
  };
  return { state, context, open, page: await open(), shot };
}
async function choose(page, number) {
  await page.getByText(/^0\d\.剧集\d$/).first().click();
  await page.getByText('0' + number + '.剧集' + number, { exact: true }).last().click();
}
async function regenerate(page, text = '') {
  await button(page, '重新分镜').click();
  await page.getByRole('dialog').locator('textarea').fill(text);
  await button(page, '开始重新分镜').click();
}

test('P0-01 第三集重拆只发送一次到所选分集并回读新版本', async t => {
  const { page, state, shot } = await scenario(t);
  await choose(page, 3);
  await page.getByText('ep3场景1版本1', { exact: true }).first().waitFor();
  await regenerate(page, '  只在雨中拍窗帘  ');
  await page.getByText('ep3场景1版本2', { exact: true }).first().waitFor();
  assert.equal(state.posts.length, 1);
  const [{ path, body }] = state.posts;
  assert.equal(path, '/api/v1/drama-episodes/ep3/storyboard/generations');
  assert.deepEqual(body, { modelRef, requestId: state.jobs[0].requestId, baseSetRevision: 7, instruction: '只在雨中拍窗帘' });
  assert.deepEqual((await storage(page)).tasks, []);
  await shot(page, 'third');
});

const start = page => button(page, '开始智能分镜');
const queryCount = s => s.http.filter(e => e.path.includes('/tasks/')).length;
const checkTask = page => button(page, '核对原任务');
const text = (page, value) => page.getByText(value, { exact: true }).first();
const awaitBoard = (page, n = 1, version = 1) => text(page, 'ep' + n + '场景1版本' + version).waitFor();

test('P0-02a 空集失败后刷新只读，再次生成留在本集', async t => {
  const { state, page, shot } = await scenario(t);
  state.query = 'failed';
  await choose(page, 2);
  await start(page).click();
  await button(page, '再次生成').waitFor();
  await shot(page, 'failed');
  assert.deepEqual((await storage(page)).tasks, []);
  const before = state.http.length;
  await button(page, '刷新').click();
  await wait(() => state.http.slice(before).some(e => e.path.endsWith('ep2/storyboard')));
  assert.equal(state.posts.length, 1);
  state.query = null;
  await button(page, '再次生成').click();
  await awaitBoard(page, 2, 2);
  assert.equal(state.posts.length, 2);
  assert.notEqual(state.posts[0].body.requestId, state.posts[1].body.requestId);
  for (const { path, body } of state.posts) {
    assert.equal(path, '/api/v1/drama-episodes/ep2/storyboard/generations');
    assert.deepEqual(Object.keys(body).sort(), ['modelRef', 'requestId']);
  }
});

// 771cdd2f 的 Home 写入账号、项目、状态和任务号，不含分集与请求号。
const legacy = { ownerId: 'u', projectId: 'p', createdAt: 1740000000000 };
for (const confirmed of [false, true]) {
  test('P0-02' + (confirmed ? 'b 主体页确认后归档旧占位' : 'c 首页首抽') + '只提交首集', async t => {
    const { state, page, shot } = await scenario(t, { counts: [confirmed ? 1 : 0, 0, 1], step: 'subjects',
      records: confirmed ? { [homeKey]: { ...legacy, status: 'unknown' } } : {} });
    await start(page).click();
    if (confirmed) {
      await button(page, '确认重新生成').waitFor();
      await page.getByText(/首集.*新的分镜版本/).waitFor();
      await shot(page, 'confirm');
      assert.equal(state.posts.length, 0);
      await button(page, '确认重新生成').click();
    }
    await awaitBoard(page, 1, 2);
    await wait(async () => !(await storage(page)).home);
    assert.equal(state.posts.length, 1);
    assert.equal(state.posts[0].path, '/api/v1/drama-episodes/ep1/storyboard/generations');
    assert.equal(state.posts[0].body.baseSetRevision, confirmed ? 7 : undefined);
    assert.equal((await storage(page)).archive.length, confirmed ? 1 : 0);
  });
}
test('P0-02d 旧有号记录按任务归属读第三集', async t => {
  const { state, page } = await scenario(t, { records: { [homeKey]: { ...legacy, taskId: 'old', status: 'running' } },
    setup: s => s.jobs.push({ action: 'storyboard_generate', id: 'old', itemId: 'ep3', requestId: 'r', projectId: 'p' }) });
  await wait(() => state.http.some(e => e.path.endsWith('ep3/storyboard')));
  assert.equal((await storage(page)).home, null);
  assert.equal(state.posts.length, 0);
});

test('P0-03a 预检失败、拒单和双击，历史占位不阻断新生成', async t => {
  const old = { ...legacy, episodeId: 'ep1', taskId: 'storyboard-submit-1740000000000', type: 'storyboard', submissionUnknown: true };
  const { state, page, shot } = await scenario(t, { records: { [pendingKey]: [old] } });
  await awaitBoard(page);
  state.model = null;
  await regenerate(page, '   ');
  await page.getByRole('dialog').getByText(/默认文本模型/).waitFor();
  assert.equal(state.posts.length, 0);
  await shot(page, 'preflight');
  state.model = modelRef;
  state.reject = 422;
  await button(page, '开始重新分镜').click();
  await wait(() => state.posts.length === 1);
  await wait(async () => (await storage(page)).tasks.length === 1);
  assert.deepEqual((await storage(page)).tasks, [old]);
  state.reject = null;
  await button(page, '开始重新分镜').dblclick();
  await awaitBoard(page, 1, 2);
  assert.equal(state.posts.length, 2);
  assert.equal('instruction' in state.posts[1].body, false);
  assert.deepEqual((await storage(page)).tasks, [old]);
});
function blockStorage(context, handoff) {
  // 浏览器存储故障注入，仅拒绝指定写入，不更改应用状态或请求。
  return context.addInitScript(accepted => {
    if (performance.getEntriesByType('navigation')[0]?.type === 'reload') return;
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, raw) {
      if (key === 'miioo:pending_tasks' && (!accepted || JSON.parse(raw).some(item => item.taskId === 'task0'))) {
        throw new DOMException('quota', 'QuotaExceededError');
      }
      write.call(this, key, raw);
    };
  }, handoff);
}
test('P0-03b 存储不可写零提交', async t => {
  const { state, page } = await scenario(t, { setup: (_, context) => blockStorage(context, false) });
  await regenerate(page);
  await page.getByText(/任务记录保存或清理失败/).first().waitFor();
  assert.equal(state.posts.length, 0);
  assert.deepEqual((await storage(page)).tasks, []);
});
test('P0-04a 受理时离开，返回同一集依旧只交接原编号', async t => {
  const { state, page } = await scenario(t);
  const hold = state.hold = Promise.withResolvers();
  await regenerate(page);
  await wait(() => state.posts.length === 1);
  await page.goto(base + '/project/p/subjects');
  await start(page).waitFor();
  hold.resolve();
  await page.goto(base + '/project/p/storyboard');
  await button(page, '续办原请求').waitFor();
  assert.equal(state.posts.length, 1);
  assert.equal((await storage(page)).tasks[0].requestId, state.jobs[0].requestId);
});
for (const [field, value] of Object.entries({ id: 'other', requestId: 'other', action: 'shot_image', itemId: 'ep2', projectId: 'q' })) {
  test('P0-04-' + field + ' 查询身份不符不清理原记录', async t => {
    const { state, page } = await scenario(t);
    state.query = 'running';
    state.replyOverride = { [field]: value };
    await regenerate(page);
    await checkTask(page).waitFor();
    const { tasks } = await storage(page);
    assert.equal(tasks[0].taskId, 'task0');
    assert.equal(tasks[0].episodeId, 'ep1');
    assert.equal(tasks[0].requestId, state.posts[0].body.requestId);
    assert.equal(queryCount(state), 1);
    assert.equal(state.posts.length, 1);
  });
}
test('P0-05a 响应丢失，刷新和取消零补发，明确确认按原号原体续办', async t => {
  const { state, page, shot } = await scenario(t);
  state.drop = true;
  await regenerate(page, '减对白');
  await checkTask(page).waitFor();
  const { journal, tasks } = await storage(page);
  assert.equal(journal[0].requestId, tasks[0].requestId);
  assert.deepEqual(journal[0].body, state.posts[0].body);
  state.drop = false;
  state.model = 'changed';
  await page.reload();
  await button(page, '续办原请求').click();
  await page.getByText(/首次产生费用/).first().waitFor();
  await shot(page, 'continue');
  await button(page, '取消').click();
  assert.equal(state.posts.length, 1);
  await button(page, '续办原请求').click();
  await button(page, '确认续办').click();
  await awaitBoard(page, 1, 2);
  assert.equal(state.posts.length, 2);
  assert.deepEqual(state.posts[1], state.posts[0]);
  assert.deepEqual((await storage(page)).tasks, []);
  assert.deepEqual((await storage(page)).journal, []);
});
for (const failure of ['offline', 404, 'unknown', 'read', 'handoff']) {
  test('P0-05-' + failure + ' 有号仅查询，读回成功才清原记录', async t => {
    const { state, page } = await scenario(t, { setup: (_, c) => failure === 'handoff' ? blockStorage(c, true) : undefined });
    if (failure === 'read') state.failResult = true;
    else if (failure !== 'handoff') state.query = failure;
    await regenerate(page);
    await checkTask(page).waitFor();
    const saved = await storage(page);
    assert.equal(failure === 'handoff' ? saved.journal[0].taskId : saved.tasks[0].taskId, 'task0');
    state.query = null;
    state.failRead = false;
    if (failure === 'handoff') await page.reload();
    else await checkTask(page).click();
    await wait(() => queryCount(state) >= (failure === 'handoff' ? 1 : 2));
    await wait(async () => !(await storage(page)).tasks.length);
    await awaitBoard(page, 1, 2);
    assert.deepEqual((await storage(page)).journal, []);
    assert.equal(state.posts.length, 1);
  });
}
test('P0-06 版本冲突终止且能明确开始新请求', async t => {
  const { state, page } = await scenario(t);
  state.query = 'conflicted';
  await regenerate(page);
  await page.getByRole('dialog').getByText(/内容已变化/).waitFor();
  assert.deepEqual((await storage(page)).tasks, []);
  state.query = null;
  await button(page, '开始重新分镜').click();
  await awaitBoard(page, 1, 2);
  assert.equal(state.posts.length, 2);
  assert.notEqual(state.posts[0].body.requestId, state.posts[1].body.requestId);
});

test('P0-03c 活跃批量媒体阻止整集重拆，原候选读回后解除', async t => {
  const { state, page, shot } = await scenario(t);
  const hold = state.holdQuery = Promise.withResolvers();
  await button(page, '批量生成').click();
  await text(page, '批量生成分镜图').click();
  await button(page, '开始生成').click();
  await wait(() => queryCount(state) > 0);
  await regenerate(page);
  await page.getByText(/正在批量生成图片或视频/).first().waitFor();
  assert.equal(state.posts.length, 0);
  await shot(page, 'blocked');
  await button(page, '取消').click();
  hold.resolve();
  await wait(async () => !(await storage(page)).tasks.length);
  assert.ok(state.http.some(e => e.path === '/api/v1/assets/resolve' && e.body.assetIds.includes(uid(9))));
  assert.equal(state.http.filter(e => e.path.endsWith('/image-generations')).length, 1);
  assert.equal(state.http.filter(e => e.method === 'POST' && e.path.endsWith('/candidates')).length, 0);
});

test('P0-04b 旧版有号记录恢复时切集，回到原集再查，迟到结果不改第二集', async t => {
  const pending = { ...legacy, episodeId: 'ep1', taskId: 'old', type: 'storyboard', shotId: null };
  const { state, page } = await scenario(t, {
    records: { [pendingKey]: [pending] },
    setup: s => {
      s.query = 'unknown';
      s.jobs.push({ id: 'old', itemId: 'ep1', action: 'storyboard_generate', projectId: 'p', requestId: 'old-r' });
    },
  });
  await awaitBoard(page);
  await checkTask(page).waitFor();
  state.query = null;
  state.holdQuery = Promise.withResolvers();
  const count = queryCount(state);
  await checkTask(page).click();
  await wait(() => queryCount(state) > count);
  await choose(page, 2);
  await start(page).waitFor();
  state.holdQuery.resolve();
  await wait(() => state.jobs[0].output);
  assert.equal((await storage(page)).tasks[0].taskId, 'old');
  assert.ok(await start(page).isVisible());
  await choose(page, 1);
  await awaitBoard(page, 1, 2);
  await wait(async () => !(await storage(page)).tasks.length);
  assert.equal(state.posts.length, 0);
});
test('P0-04c 换账号不认领旧任务，切回原账号后仅查原编号', async t => {
  const { state, page } = await scenario(t);
  state.query = 'unknown';
  await regenerate(page);
  await checkTask(page).waitFor();
  const queries = queryCount(state);
  state.user = 'second';
  await page.reload();
  await awaitBoard(page);
  assert.equal(queryCount(state), queries);
  assert.equal((await storage(page)).tasks[0].ownerId, 'u');
  state.user = 'u';
  state.query = undefined;
  await page.reload();
  await awaitBoard(page, 1, 2);
  assert.equal(state.posts.length, 1);
  assert.equal((await storage(page)).tasks.length, 0);
});
test('P0-05b 无编号旧记录与另一集日志并存不得接管，刷新零补发', async t => {
  const { state, page } = await scenario(t, { records: { [homeKey]: { ...legacy, status: 'submitting' } } });
  await choose(page, 3);
  await awaitBoard(page, 3);
  state.drop = true;
  await regenerate(page);
  await checkTask(page).waitFor();
  await page.reload();
  await awaitBoard(page);
  assert.equal((await storage(page)).home.status, 'submitting');
  assert.equal((await storage(page)).journal.length, 1);
  assert.equal(state.posts.length, 1);
  assert.equal(queryCount(state), 0);
});

for (const mode of ['storage', 'number', 'corrupt', 'archive']) {
  test('P0-05-home-' + mode + ' 首页拒写、旧记录及编号恢复验证', async t => {
    const { state, page } = await scenario(t, { step: 'subjects', counts: [mode === 'archive' ? 1 : 0, 0, 1],
      records: mode === 'corrupt' ? { [homeKey]: { ownerId: 'other', status: 'unknown' } }
        : mode === 'archive' ? { [homeKey]: { ...legacy, status: 'unknown' } } : {},
      setup: (_, c) => c.addInitScript(({ mode, key }) => {
        if (performance.getEntriesByType('navigation')[0]?.type === 'reload') return;
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = function (name, raw) {
          if ((name === key && (mode === 'storage' || (mode === 'number' && JSON.parse(raw).taskId)))
            || (mode === 'archive' && name.includes(':superseded:'))) throw new DOMException('quota');
          write.call(this, name, raw);
        };
      }, { mode, key: homeKey }) });
    await start(page).click();
    if (mode === 'archive') await button(page, '确认重新生成').click();
    if (mode === 'number') {
      await checkTask(page).waitFor();
      assert.equal((await storage(page)).journal[0].taskId, 'task0');
      await page.reload();
      await awaitBoard(page, 1, 2);
      assert.equal(state.posts.length, 1);
      assert.equal((await storage(page)).home, null);
      assert.ok(queryCount(state) > 0);
    } else {
      await page.getByText(/保存失败|归属异常|quota/).first().waitFor();
      assert.equal(state.posts.length, 0);
      if (mode === 'archive') assert.equal((await storage(page)).home.status, 'unknown');
      if (mode === 'corrupt') assert.equal((await storage(page)).home.ownerId, 'other');
    }
  });
}

test('P0-06b 两标签同时发起独立操作，不混号且各自只提交一次', async t => {
  const { state, page, open } = await scenario(t);
  const second = await open();
  state.compete = true;
  const hold = state.hold = Promise.withResolvers();
  await Promise.all([regenerate(page, '甲'), regenerate(second, '乙')]);
  await wait(() => state.posts.length === 2);
  assert.equal(new Set(state.posts.map(event => event.body.requestId)).size, 2);
  assert.deepEqual(state.posts.map(event => event.body.instruction).sort(), ['乙', '甲']);
  hold.resolve();
  await wait(() => queryCount(state) >= 2);
  await Promise.any([page, second].map(tab => tab.getByRole('dialog').getByText(/内容已变化/).waitFor()));
  assert.equal(state.jobs.filter(job => job.output).length, 1);
  await wait(async () => !(await storage(page)).tasks.length);
  assert.equal(state.posts.length, 2);
});

test('P0-04d POST 回执迟到仍归原集，切换项目与返回均不补发', async t => {
  const { page, state } = await scenario(t);
  const hold = state.hold = Promise.withResolvers();
  await choose(page, 2);
  await start(page).click();
  await wait(() => state.posts.length === 1);
  await text(page, '主体').click();
  await start(page).waitFor();
  hold.resolve();
  await wait(async () => (await storage(page)).tasks[0]?.taskId === 'task0');
  await page.goto(base + '/project/q/subjects');
  await start(page).waitFor();
  assert.equal(queryCount(state), 0);
  assert.equal((await storage(page)).tasks[0].episodeId, 'ep2');
  await page.goto(base + '/project/p/storyboard');
  await choose(page, 2);
  await awaitBoard(page, 2, 2);
  assert.equal(state.posts.length, 1);
  await wait(async () => !(await storage(page)).tasks.length);
});

for (const before of [false, true]) {
  test('P0-04-return-' + before + ' 回执前回到本集，续办遇到原请求在途或编号已落盘均不重发', async t => {
    const { page, state } = await scenario(t);
    const hold = state.hold = Promise.withResolvers();
    await choose(page, 2);
    await start(page).click();
    await wait(() => state.posts.length === 1);
    await text(page, '主体').click();
    await start(page).waitFor();
    await text(page, '分镜').click();
    await choose(page, 2);
    await button(page, '续办原请求').waitFor();
    if (!before) {
      hold.resolve();
      await wait(async () => (await storage(page)).tasks[0]?.taskId === 'task0');
    }
    await button(page, '续办原请求').click();
    await button(page, '确认续办').click();
    if (before) hold.resolve();
    await awaitBoard(page, 2, 2);
    await wait(async () => !(await storage(page)).tasks.length);
    assert.equal(state.posts.length, 1);
    assert.ok(queryCount(state) > 0);
  });
}
for (const entry of ['subjects', 'storyboard']) {
  for (const failure of ['set', 'missing', 'model']) {
    test('P0-04-' + entry + '-' + failure + ' 错版、缺版或模型不符不得清理任务', async t => {
      const { state, page } = await scenario(t, { step: entry, counts: [entry === 'subjects' ? 0 : 1, 0, 1] });
      state.replyOverride = failure === 'model' ? { modelRef: 'wrong' }
        : { output: failure === 'set' ? { storyboardSet: { id: 'different' } } : {} };
      if (entry === 'subjects') await start(page).click();
      else await regenerate(page);
      await checkTask(page).waitFor();
      const { home, tasks } = await storage(page);
      assert.equal((home || tasks[0]).taskId, 'task0');
      assert.equal(state.posts.length, 1);
    });
  }
}
test('P0-02e 添加空白镜后换集，保留空集开始入口', async t => {
  const { page, state } = await scenario(t);
  await awaitBoard(page);
  await text(page, '添加空白分镜').click();
  await page.locator('[data-storyboard-shot-row]').nth(1).waitFor();
  await choose(page, 2);
  await start(page).waitFor();
  assert.equal(state.posts.length, 0);
});
