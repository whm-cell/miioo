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
      req.setEncoding('utf8');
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
const videoModes = ['text_to_video', 'full', 'first_frame', 'start_end'].map(mode => ({
  mode, supported: true, parameters: { resolutions: ['720p'], durations: [5, 8], maxImages: 3 },
}));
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
          video: { runnable: true, enabled: true, modes: videoModes },
          adaptation: { metadata: { contextWindow: 32000 } } }] : [], defaults: [{ usage: 'chat', effective: true, modelRef: this.model }] };
      if (path === '/api/v1/generations/videos/capabilities') {
        return { modelRef: this.model, capabilitiesVersion: 'v1', available: true, modes: videoModes };
      }
      if (path === '/api/v1/drama-projects') return { items: [project, { ...project, id: 'q', name: '另一个项目' }] };
      if (path === '/api/v1/drama-projects/q') return { ...project, id: 'q', name: '另一个项目' };
      if (path === '/api/v1/drama-projects/q/episodes') return { items: [] };
      if (path === '/api/v1/drama-projects/p') return project;
      if (path.endsWith('/episodes')) {
        if (this.lateList && ++this.listCalls > 1) {
          await this.lateList.promise;
          return { items: episodes.map(ep => ep.id === 'ep1' ? { ...ep, title: '迟到的剧集' } : ep) };
        }
        return { items: this.episodes || episodes };
      }
      if (path.endsWith('/subjects') && this.subjects) return { items: this.subjects.filter(item => event.path.includes('kind=' + item.kind)) };
      if (path.includes('/drama-subjects/') && path.endsWith('/candidates')) {
        const subject = this.subjects.find(item => item.id === path.split('/')[4]);
        return { items: subject.candidates, revision: subject.revision, primaryCandidateId: subject.primaryCandidateId };
      }
      if (path.endsWith('/candidates')) {
        const row = Object.values(this.boards).flatMap(b => b.shots).find(r => r.id === path.split('/')[4]);
        return { items: (this.candidates || []).filter(item => item.shotId === row?.id), revision: row?.revision ?? 1,
          finalImageCandidateId: row?.finalImageCandidateId };
      }
      if (path === '/api/v1/assets/resolve') return { assets: body.assetIds.map(assetId => ({ assetId, available: true, originalUrl: '/images/' + assetId })) };
      if (path.endsWith('/image-generations') || path.endsWith('/video-generations')) {
        const type = path.endsWith('/video-generations') ? 'video' : 'image';
        const itemId = path.split('/')[4];
        const row = Object.values(this.boards).flatMap(b => b.shots).find(r => r.id === itemId);
        assert.equal(body.baseRevision, row.revision);
        const job = { id: uid(6000 + this.jobs.length), projectId: 'p', state: 'pending', action: 'shot_' + type, itemId };
        this.jobs.push(job);
        return job;
      }
      if (path.startsWith('/api/v1/drama-shots/') && method === 'PATCH') {
        const row = Object.values(this.boards).flatMap(b => b.shots).find(r => r.id === path.split('/')[4]);
        if (this.holdPatch) await this.holdPatch.promise;
        if (this.patchError) { event.status = 409; return { error: { code: 'REVISION_CONFLICT' } }; }
        assert.equal(body.baseRevision, row.revision);
        const { requestId, baseRevision, ...fields } = body;
        Object.assign(row, fields);
        row.revision++;
        const setRevision = ++this.boards[row.episodeId].set.revision;
        return { ...row, setRevision };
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
        if (this.holdRead?.episodeId === episodeId) await this.holdRead.promise;
        if (this.failRead) { event.status = 503; return { error: { code: 'UNAVAILABLE' } }; }
        return this.boards[episodeId];
      }
      if (path.endsWith('/storyboard/order')) {
        assert.equal(method, 'PUT');
        const b = this.boards[episodeId];
        if (this.holdOrder) await this.holdOrder.promise;
        if (this.orderError) { event.status = 409; return { error: { code: 'STORYBOARD_ORDER_CONFLICT' } }; }
        assert.equal(b.set.revision, body.baseRevision);
        assert.deepEqual(new Set(body.shotIds), new Set(b.shots.map(row => row.id)));
        b.shots = body.shotIds.map(id => b.shots.find(row => row.id === id));
        b.set.revision++;
        return b;
      }
      if (path.endsWith('/storyboard/rework')) {
        assert.equal(method, 'POST');
        this.posts.push(event);
        const b = this.boards[episodeId];
        const previous = this.jobs.find(job => job.requestId === body.requestId);
        if (previous) assert.deepEqual(body, previous.input);
        else {
          assert.equal(body.baseSetRevision, b.set.revision);
          assert.ok(body.targetShotIds.length && body.targetShotIds.every(id => b.shots.some(row => row.id === id)));
          assert.equal(new Set(body.targetShotIds).size, body.targetShotIds.length);
          assert.ok(body.instruction.trim() && Array.from(body.instruction).length <= 8000);
          if (body.mode === 'execute') {
            const original = this.jobs.find(job => job.id === body.analysisTaskId);
            assert.equal(original.output.mode, 'analyze');
            assert.equal(original.output.needsClarification, false);
            assert.equal(body.instruction, original.input.instruction);
            assert.equal(body.modelRef, original.modelRef);
            assert.ok(body.targetShotIds.every(id => original.output.targets.some(row => row.shotId === id)));
          } else {
            assert.equal(body.mode, 'analyze');
            assert.ok(!Object.hasOwn(body, 'analysisTaskId'));
          }
        }
        const job = previous || { id: uid(9000 + this.jobs.length), projectId: 'p', itemId: episodeId, input: body,
          action: 'storyboard_rework', baseRevision: body.baseSetRevision, modelRef: body.modelRef, requestId: body.requestId };
        if (!previous) this.jobs.push(job);
        if (this.drop === body.mode) return 'disconnect';
        return reworkReply(this, job, event);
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
        if (job.action === 'storyboard_rework') return reworkReply(this, job, event);
        if (job.action === 'shot_image' || job.action === 'shot_video') {
          const n = 8 + this.jobs.indexOf(job) * 2;
          this.candidates ??= [];
          if (!this.candidates.some(item => item.taskId === job.id)) {
            this.candidates.push({ id: uid(n), shotId: job.itemId, assetId: uid(n + 1), mediaType: job.action.slice(5), taskId: job.id, source: 'generated' });
          }
          return { ...job, state: 'succeeded', output: [{ shotId: job.itemId, candidateIds: [uid(n)] }] };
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
function reworkReply(state, job, event) {
  const { input, ...task } = job;
  const { mode, targetShotIds } = input;
  const { set, shots } = state.boards[job.itemId];
  if (state.immediate !== mode && event.method === 'POST') return { ...task, state: 'pending' };
  if (state.conflict && mode === 'execute') {
    event.status = 409;
    return { error: { code: state.conflict } };
  }
  if (state.unknown === mode) return { ...task, state: 'unknown' };
  if (state.runningOnce && event.method === 'GET') {
    state.runningOnce = false;
    state.runningAt = Date.now();
    return { ...task, state: 'running' };
  }
  if (state.runningAt) state.finishedAt = Date.now();
  if (!job.output) {
    if (mode === 'analyze') {
      const targets = (state.allowed ?? targetShotIds).map(shotId => ({
        shotId, shotNumber: shots.find(row => row.id === shotId).shotNumber, fields: state.reworkFields ?? ['description', 'durationSeconds'],
      })).reverse();
      job.output = { mode, targets, needsClarification: !!state.question, clarification: state.question ?? null };
    } else {
      const changes = targetShotIds.slice(0, state.changeCount ?? targetShotIds.length).map(shotId => {
        const row = shots.find(s => s.id === shotId);
        const fields = { description: '改写后' + row.shotNumber, durationSeconds: 8, ...state.promptChanges };
        Object.assign(row, fields);
        row.revision++;
        return { shotId, changes: fields };
      });
      set.revision++;
      job.output = { mode, changes, storyboardSet: { id: set.id, version: set.version, revision: set.revision } };
      state.failRead = state.failResult;
    }
    job.settledRevision = set.revision;
  }
  return { ...task, state: 'succeeded', output: job.output, settledRevision: job.settledRevision };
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
  const hold = Promise.withResolvers();
  const { state, page } = await scenario(t, { records: { [homeKey]: { ...legacy, taskId: 'old', status: 'running' } },
    setup: s => {
      s.jobs.push({ action: 'storyboard_generate', id: 'old', itemId: 'ep3', requestId: 'r', projectId: 'p' });
      s.holdRead = { episodeId: 'ep3', promise: hold.promise };
    } });
  try {
    await wait(() => state.http.some(e => e.path.endsWith('ep3/storyboard')));
    const { home } = await storage(page);
    assert.equal(home.taskId, 'old');
    assert.equal(home.episodeId, 'ep3');
  } finally {
    hold.resolve();
  }
  await page.waitForFunction(key => localStorage.getItem(key) === null, homeKey);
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
function blockStorage(context, handoff, blockedId = 'task0') {
  // 浏览器存储故障注入，仅拒绝指定写入，不更改应用状态或请求。
  return context.addInitScript(({ accepted, blockedId }) => {
    if (performance.getEntriesByType('navigation')[0]?.type === 'reload') return;
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, raw) {
      if (key === 'miioo:pending_tasks' && (!accepted || JSON.parse(raw).some(item => item.taskId === blockedId))) {
        throw new DOMException('quota', 'QuotaExceededError');
      }
      write.call(this, key, raw);
    };
  }, { accepted: handoff, blockedId });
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

const rows = page => page.locator('[data-storyboard-shot-row]');
const pick = (page, n) => rows(page).nth(n - 1).getByRole('checkbox', { name: '', exact: true }).click();
const submitAnalysis = page => button(page, '分析范围');
const execute = page => button(page, '确认改写');
const requirement = page => page.getByRole('dialog').locator('textarea');
const noMedia = state => assert.equal(state.http.filter(e => /\/(image|video)-generations/.test(e.path)).length, 0);
async function selectShots(page, numbers = [1]) {
  await button(page, '局部改写').click();
  assert.ok(await button(page, '改写所选（0）').isDisabled());
  for (const n of numbers) await pick(page, n);
  await button(page, '改写所选（' + numbers.length + '）').click();
  assert.ok(await submitAnalysis(page).isDisabled());
}
async function analyze(page, numbers, request = '  调亮光线  ') {
  await selectShots(page, numbers);
  await requirement(page).fill(request);
  await submitAnalysis(page).click();
}
async function dragThird(page) {
  const row = rows(page).nth(2);
  await row.hover();
  const handle = row.locator('[style*="cursor: grab"]').first();
  await handle.dragTo(rows(page).first(), { targetPosition: { x: 100, y: 50 } });
}
async function loadSecondPage(page) {
  await rows(page).nth(2).hover();
  await page.mouse.wheel(0, 2300);
  await rows(page).nth(11).waitFor();
}

for (const fail of [false, true]) {
  test('P0-02f' + Number(fail) + ' 切到空集首帧前' + (fail ? '读取失败，保留刷新' : '读取完成，显示开始入口') + '且不显示上集镜头', async t => {
    const { state, page } = await scenario(t);
    await awaitBoard(page);
    await page.getByText(/^0\d\.剧集\d$/).first().click();
    const next = text(page, '02.剧集2');
    await next.waitFor();
    const now = Date.now();
    await page.clock.install({ time: now });
    await page.clock.pauseAt(now + 1000);
    state.failRead = fail;
    const response = page.waitForResponse(r => r.url().endsWith('/ep2/storyboard'));
    await next.click();
    assert.equal(await (await response).finished(), null);
    const action = fail ? button(page, '刷新') : start(page);
    try {
      await action.waitFor();
      assert.equal(await rows(page).count(), 0);
      await page.clock.runFor(50);
      assert.equal(await action.isVisible(), true);
      assert.equal(await rows(page).count(), 0);
    } finally { await page.clock.resume(); }
    assert.equal(state.posts.length, 0);
  });
}

test('P1-01a 拖动第 3 镜到首位，跨页不连续选镜，按当前顺序展示分析并执行确认子集', async t => {
  const { state, page, shot } = await scenario(t, { counts: [12, 0, 1] });
  await awaitBoard(page);
  await dragThird(page);
  await rows(page).first().getByText('ep1场景3版本1').waitFor();
  await loadSecondPage(page);
  await analyze(page, [1, 5, 12]);
  await execute(page).waitFor();
  const ids = [uid(1102), uid(1104), uid(1111)];
  const first = state.posts[0];
  assert.equal(first.path, '/api/v1/drama-episodes/ep1/storyboard/rework');
  assert.deepEqual(first.body, { mode: 'analyze', requestId: state.jobs[0].requestId, modelRef,
    targetShotIds: ids, instruction: '调亮光线', baseSetRevision: 8 });
  const dialog = page.getByRole('dialog');
  assert.match(await dialog.innerText(), /第1镜 · ep1场景3版本1.*画面描述、时长.*第5镜.*第12镜 · ep1场景12版本1/s);
  await shot(page, 'scope');
  const boxes = dialog.getByRole('checkbox');
  for (const box of await boxes.all()) await box.click();
  assert.ok(await execute(page).isDisabled());
  await boxes.nth(2).click();
  await execute(page).click();
  await rows(page).nth(11).getByText('改写后12').waitFor();
  const second = state.posts[1];
  assert.equal(second.path, first.path);
  assert.deepEqual(second.body, { ...first.body, mode: 'execute', analysisTaskId: state.jobs[0].id,
    requestId: state.jobs[1].requestId, targetShotIds: [ids[2]] });
  assert.notEqual(first.body.requestId, second.body.requestId);
  await text(page, '分镜数12，总时长63秒').waitFor();
  assert.equal(await rows(page).count(), 12);
  assert.equal(state.posts.length, 2);
  assert.equal(state.boards.ep1.set.id, 'ep1-v1');
  assert.deepEqual((await storage(page)).tasks, []);
  assert.equal(state.http.filter(e => e.method === 'PATCH').length, 0);
  noMedia(state);
});

test('P1-03a 分析可取消，刷新只查原分析恢复确认，取消后不执行', async t => {
  const { page, state, shot } = await scenario(t);
  await analyze(page);
  await execute(page).waitFor();
  const record = (await storage(page)).tasks[0];
  assert.equal(record.mode, 'analyze');
  assert.equal(record.taskId, state.jobs[0].id);
  const before = queryCount(state);
  await page.reload();
  await execute(page).waitFor();
  assert.ok(queryCount(state) > before);
  assert.equal(await requirement(page).inputValue(), '调亮光线');
  await shot(page, 'recovered');
  await button(page, '取消').click();
  await wait(async () => !(await storage(page)).tasks.length);
  await page.reload();
  await awaitBoard(page);
  assert.equal(await execute(page).count(), 0);
  assert.equal(state.posts.length, 1);
});

test('P1-04a 执行立即终态，按实际修改条数回读，保留定稿、候选与人工提示词', async t => {
  const { page, state } = await scenario(t, { counts: [3, 0, 1], setup: s => {
    s.immediate = 'execute';
    s.changeCount = 1;
    s.reworkFields = ['description', 'durationSeconds', 'imagePrompt', 'videoPrompt'];
    s.promptChanges = { imagePrompt: '新版构图', videoPrompt: '新版运镜' };
    const first = s.boards.ep1.shots[0];
    first.creationForm = { videoPromptOverride: '人工运镜', imagePromptOverride: '人工构图', videoFramePrompt: null };
    first.finalImageCandidateId = uid(7);
    first.finalImageAssetId = uid(9);
    s.candidates = [7, 8].map(id => ({ id: uid(id), shotId: first.id, assetId: uid(id + 2), mediaType: 'image', source: 'generated' }));
  } });
  await analyze(page, [1, 3]);
  await execute(page).click();
  await text(page, '已改写 1 个镜头').waitFor();
  await rows(page).first().getByText('改写后1').waitFor();
  assert.ok(await rows(page).nth(2).getByText('ep1场景3版本1').isVisible());
  assert.equal(queryCount(state), 1);
  assert.equal(state.posts.length, 2);
  assert.deepEqual(state.boards.ep1.shots.map(row => row.id), [1100, 1101, 1102].map(uid));
  assert.equal(state.boards.ep1.shots[0].creationForm.imagePromptOverride, '人工构图');
  assert.equal(state.http.filter(e => e.method === 'PATCH').length, 0);
  await rows(page).first().locator('img[src$="' + uid(9) + '"]').first().waitFor();
  await rows(page).first().locator('img[src$="' + uid(10) + '"]').first().waitFor();
  assert.ok(await rows(page).first().getByRole('checkbox', { name: '已定稿', exact: true }).isChecked());
  await rows(page).first().getByTitle('创作', { exact: true }).click();
  await page.getByText('人工运镜', { exact: true }).first().waitFor();
  await button(page, '创作图片').click();
  await page.getByText('人工构图', { exact: true }).first().waitFor();
  await page.locator('header').filter({ has: button(page, '创作图片') }).locator('div[style*="cursor: pointer"]').click();
  assert.equal(patches(state).length, 0);
  const lighting = rows(page).first().getByPlaceholder('点击编辑…').first();
  await lighting.fill('微光');
  await lighting.press('Tab');
  await wait(() => patches(state).length > 0);
  assert.equal(state.boards.ep1.shots[0].imagePrompt, '新版构图');
  assert.equal(state.boards.ep1.shots[0].videoPrompt, '新版运镜');
  assert.equal(patches(state).at(-1).body.creationForm.videoFramePrompt, null);
  assert.equal(patches(state).at(-1).body.creationForm.videoPromptOverride, '人工运镜');
  assert.equal(patches(state).at(-1).body.creationForm.imagePromptOverride, '人工构图');
  noMedia(state);
});

test('P1-01b 下载、局部选镜、切集和取消互相隔离，合成编号不可提交', async t => {
  const { page, state } = await scenario(t, { setup: s => { s.boards.ep3.shots[0].id = 'no-backend-uuid'; } });
  await awaitBoard(page);
  await button(page, '批量下载').click();
  await pick(page, 1);
  assert.equal(await button(page, '局部改写').count(), 0);
  await button(page, '取消').click();
  await button(page, '局部改写').click();
  assert.ok(await button(page, '改写所选（0）').isDisabled());
  await pick(page, 1);
  await button(page, '取消选镜').click();
  await button(page, '批量下载').click();
  assert.equal(await rows(page).first().getByRole('checkbox').isChecked(), false);
  await button(page, '取消').click();
  await button(page, '局部改写').click();
  await pick(page, 1);
  await choose(page, 3);
  await awaitBoard(page, 3);
  await button(page, '局部改写').click();
  await pick(page, 1);
  await page.getByText(/镜头缺少真实编号/).waitFor();
  assert.ok(await button(page, '改写所选（0）').isDisabled());
  assert.equal(state.posts.length, 0);
});

for (const [i, change] of ['替换目标', '换版', '修订变化'].entries()) {
  test('P1-01c' + i + ' ' + change + '后不能把旧选择套到新版本', async t => {
    const { page, state } = await scenario(t);
    await selectShots(page);
    const b = state.boards.ep1;
    if (i === 0) b.shots[0].id = uid(1105);
    if (i === 1) state.boards.ep1 = board('ep1', 1, 2);
    if (i === 2) b.set.revision++;
    await requirement(page).fill('  ');
    assert.ok(await submitAnalysis(page).isDisabled());
    await requirement(page).fill('慢一点');
    await submitAnalysis(page).click();
    await page.getByRole('dialog').getByText(/刷新核对/).waitFor();
    assert.equal(state.posts.length, 0);
  });
}
const patches = s => s.http.filter(event => event.method === 'PATCH');
for (const fail of [false, true]) {
  test('P1-02a' + Number(fail) + ' 行内编辑保存' + (fail ? '失败保留编辑' : '完成后提交新修订'), async t => {
    const { page, state, shot } = await scenario(t, { counts: [3, 0, 1] });
    await awaitBoard(page);
    const hold = state.holdPatch = Promise.withResolvers();
    state.patchError = fail;
    const input = rows(page).nth(1).getByPlaceholder('点击编辑…').first();
    await input.fill('日出柔光');
    await analyze(page);
    await wait(() => patches(state).length > 0);
    assert.equal(state.posts.length, 0);
    assert.equal(patches(state)[0].path, '/api/v1/drama-shots/' + uid(1101));
    hold.resolve();
    if (fail) {
      await page.getByRole('dialog').getByRole('alert').waitFor();
      assert.equal(state.posts.length, 0);
      await shot(page, 'draft');
      await button(page, '取消').click();
      assert.equal(await input.inputValue(), '日出柔光');
    } else {
      await execute(page).waitFor();
      assert.equal(state.posts[0].body.baseSetRevision, 8);
      assert.equal(patches(state).length, 1);
    }
  });
  test('P1-02b' + Number(fail) + ' 等待在途拖序' + (fail ? '失败停止' : '按 ID 确认'), async t => {
    const { page, state } = await scenario(t, { counts: [3, 0, 1] });
    await awaitBoard(page);
    const hold = state.holdOrder = Promise.withResolvers();
    state.orderError = fail;
    await dragThird(page);
    await wait(() => state.http.some(e => e.method === 'PUT'));
    await analyze(page);
    assert.equal(state.posts.length, 0);
    hold.resolve();
    if (fail) {
      await page.getByRole('dialog').getByText(/排序保存失败/).waitFor();
      assert.equal(state.posts.length, 0);
    } else {
      await execute(page).waitFor();
      assert.deepEqual(state.posts[0].body.targetShotIds, [uid(1100)]);
      assert.equal(state.posts[0].body.baseSetRevision, 8);
      await text(page, '第2镜 · ep1场景1版本1').waitFor();
    }
  });
}

const character = (n, name) => ({ id: uid(n), name, projectId: 'p', kind: 'character', revision: 1, displayPrompt: name,
  generationMode: 'three_view', candidates: [], primaryCandidateId: null });
const openCreation = async (page, index = 0) => {
  await rows(page).nth(index).getByTitle('创作', { exact: true }).click();
  await button(page, '创作图片').waitFor();
};
const closeCreation = page => page.locator('header').filter({ has: button(page, '创作图片') }).locator('div[style*="cursor: pointer"]').click();
function assertOriginalPrompts(state) {
  for (const { body } of patches(state)) {
    for (const key of ['imagePrompt', 'videoPrompt', 'video_prompt_mentions']) assert.ok(!Object.hasOwn(body, key), key);
  }
  state.boards.ep1.shots.forEach((row, index) => {
    assert.equal(row.imagePrompt, '静态' + index);
    assert.equal(row.videoPrompt, '动态' + index);
  });
}

test('R1 中英文、一致性标题和无标题自由文本加载、打开与关闭均零写入', async t => {
  const prompts = ['小桃推开窗\n角色一致性：小桃，白衣', 'Cut to @Alice.\nCharacter consistency: Alice', '小桃望向窗外', 'Free text without headings'];
  const { page, state } = await scenario(t, { counts: [prompts.length, 0, 1], setup: s => {
    s.subjects = [character(2, '小桃'), { ...character(3, 'Alice'), primaryCandidateId: uid(30),
      candidates: [{ id: uid(30), assetId: uid(31), subjectId: uid(3), source: 'generated' }] },
      { ...character(4, '窗边'), kind: 'scene' }, { ...character(5, '信笺'), kind: 'prop' }];
    s.boards.ep1.shots.forEach((row, i) => Object.assign(row, { videoPrompt: prompts[i], subjectIds: [uid(i + 2)] }));
    s.boards.ep1.shots[0].durationSeconds = 6;
    s.boards.ep1.shots[1].creationForm.references = [{ assetId: uid(31), mediaType: 'image' }];
  } });
  await awaitBoard(page);
  for (let i = 0; i < prompts.length; i++) {
    await openCreation(page, i);
    await page.getByText(prompts[i], { exact: true }).first().waitFor();
    await button(page, '创作图片').click();
    await text(page, '静态' + i).waitFor();
    if (i === 1) await page.locator('button[aria-label="移除参考图"]').first().waitFor({ state: 'attached' });
    await closeCreation(page);
  }
  assert.deepEqual(state.boards.ep1.shots.map(row => row.videoPrompt), prompts);
  assert.deepEqual(state.boards.ep1.shots[1].creationForm.references, [{ assetId: uid(31), mediaType: 'image' }]);
  assert.equal(state.boards.ep1.set.revision, 7);
  assert.deepEqual(patches(state), []);
});

test('R2 保留青山原文、结构化主体编号与同名主体，展示不生成绑定', async t => {
  const prompt = '远处青山连绵，@[' + uid(2) + ']推开窗\n角色一致性：青山，蓝衣';
  const { page, state, shot } = await scenario(t, { counts: [2, 0, 1], setup: s => {
    s.subjects = [character(2, '林青山'), ...[3, 4].map(n => ({ ...character(n, '小桃'), primaryCandidateId: uid(10 + n),
      candidates: [{ id: uid(10 + n), assetId: uid(33), subjectId: uid(n), source: 'generated' }] }))];
    Object.assign(s.boards.ep1.shots[0], { subjectIds: [uid(2)], videoPrompt: prompt });
    Object.assign(s.boards.ep1.shots[1], { subjectIds: [uid(3), uid(4)], videoPrompt: '小桃回眸\n角色一致性：小桃，白衣' });
  } });
  await awaitBoard(page);
  const initial = structuredClone(state.boards.ep1);
  await openCreation(page);
  await page.getByText(/远处青山连绵/).first().click();
  const editor = page.locator('[contenteditable="true"]:focus');
  await editor.locator('[data-mention-token]').waitFor();
  assert.equal(await editor.locator('[data-mention-token]').getAttribute('data-mention-token'), '@[' + uid(2) + ']');
  assert.equal(await editor.innerText(), prompt.replace('@[' + uid(2) + ']', '@林青山'));
  await shot(page, 'structured');
  await closeCreation(page);
  await openCreation(page, 1);
  await text(page, '小桃回眸\n角色一致性：小桃，白衣').waitFor();
  await closeCreation(page);
  assert.deepEqual(state.boards.ep1, initial);
  assert.deepEqual(patches(state), []);
});

test('R3 局部分析和执行只选第 1 镜，未选中的第 2 镜不改词、不写入', async t => {
  const { page, state } = await scenario(t, { counts: [2, 0, 1], setup: s => {
    s.subjects = [character(2, '小桃')];
    s.boards.ep1.shots[0].creationForm.videoPromptOverride = '小桃推开窗\n角色一致性：小桃，人工指定';
    Object.assign(s.boards.ep1.shots[1], { subjectIds: [uid(2)], videoPrompt: '小桃推开窗\n角色一致性：小桃，白衣' });
  } });
  const untouched = structuredClone(state.boards.ep1.shots[1]);
  await awaitBoard(page);
  await analyze(page);
  await execute(page).click();
  await text(page, '改写后1').waitFor();
  assert.deepEqual(state.posts.map(e => e.body.targetShotIds), [[uid(1100)], [uid(1100)]]);
  assert.deepEqual(patches(state), []);
  assert.deepEqual(state.boards.ep1.shots[1], untouched);
  assert.equal(state.boards.ep1.shots[0].videoPrompt, '动态0');
  assert.match(state.boards.ep1.shots[0].creationForm.videoPromptOverride, /人工指定/);
  assert.equal(state.posts[0].body.baseSetRevision, 7);
});

test('P1-02d 当前集创作表单的 450ms 待存编辑先落盘，原提示词回读可见', async t => {
  const { page, state, shot } = await scenario(t, { counts: [3, 0, 1] });
  await awaitBoard(page);
  await button(page, '局部改写').click();
  await pick(page, 1);
  const hold = state.holdPatch = Promise.withResolvers();
  await rows(page).first().getByTitle('创作', { exact: true }).click();
  await shot(page, 'video');
  await page.getByText('动态0', { exact: true }).first().click();
  const input = page.locator('[contenteditable="true"]').first();
  await input.fill('我的人工运镜');
  await button(page, '改写所选（1）').click();
  await requirement(page).fill('只改描述');
  await submitAnalysis(page).click();
  await wait(() => patches(state).length > 0);
  assert.equal(state.posts.length, 0);
  hold.resolve();
  await execute(page).click();
  await text(page, '改写后1').waitFor();
  assert.ok(patches(state).every(item => item.path.endsWith(uid(1100))));
  assert.ok(patches(state).some(item => item.body.creationForm?.videoPromptOverride === '我的人工运镜'));
  assertOriginalPrompts(state);
  assert.ok(!Object.hasOwn(state.boards.ep1.shots[0].creationForm, 'imagePromptOverride'));
  assert.equal(state.boards.ep1.shots[0].creationForm.videoFramePrompt, null);
  assert.equal(state.posts[0].body.baseSetRevision, 7 + patches(state).length);
  await rows(page).first().getByTitle('创作', { exact: true }).click();
  await page.getByText('我的人工运镜', { exact: true }).first().waitFor();
  noMedia(state);
});

test('P1-03b 澄清后必须重新分析，改指令不能复用上一次确认，限制在分析子集', async t => {
  const { state, page, shot } = await scenario(t, { counts: [3, 0, 1] });
  state.question = '哪一镜需要提亮？';
  state.allowed = [];
  state.immediate = 'analyze';
  await analyze(page, [1, 3]);
  await text(page, state.question).waitFor();
  await page.reload();
  await text(page, state.question).waitFor();
  assert.equal(await execute(page).count(), 0);
  assert.ok(await submitAnalysis(page).isDisabled());
  assert.equal(state.posts.length, 1);
  await shot(page, 'question');
  state.question = null;
  state.allowed = [uid(1102)];
  await requirement(page).fill('第3镜提亮');
  await submitAnalysis(page).click();
  await execute(page).waitFor();
  assert.equal(await page.getByRole('dialog').getByRole('checkbox').count(), 1);
  await requirement(page).fill('第3镜提亮背景');
  assert.equal(await execute(page).count(), 0);
  await submitAnalysis(page).click();
  await execute(page).click();
  await text(page, '改写后3').waitFor();
  assert.deepEqual(state.posts.map(event => event.body.mode), ['analyze', 'analyze', 'analyze', 'execute']);
  assert.deepEqual(state.posts[3].body.targetShotIds, [uid(1102)]);
  assert.equal(state.posts[3].body.analysisTaskId, state.jobs[2].id);
  assert.deepEqual((await storage(page)).tasks, []);
});

for (const [i, change] of ['默认模型', '目标', '版本'].entries()) {
  test('P1-03c' + i + ' 确认前' + change + '变化，必须重新分析', async t => {
    const { page, state } = await scenario(t);
    await analyze(page);
    await execute(page).waitFor();
    if (i === 0) state.model = 'onelink:model:different';
    if (i === 1) state.boards.ep1.shots[0].id = uid(1106);
    if (i === 2) state.boards.ep1.set.revision++;
    await execute(page).click();
    await page.getByRole('dialog').getByText(/重新分析/).waitFor();
    assert.equal(await execute(page).count(), 0);
    assert.equal(state.posts.length, 1);
    await wait(async () => !(await storage(page)).tasks.length);
  });
}
test('P1-03d 缺失分析指令时查询原任务，禁止执行并提示重新分析', async t => {
  const saved = { type: 'storyboard', mode: 'analyze', ownerId: 'u', projectId: 'p', episodeId: 'ep1', modelRef,
    taskId: uid(551), submissionId: uid(500), requestId: uid(550), setId: 'ep1-v1', baseSetRevision: 7, targetShotIds: [uid(1100)], loadedCount: 1 };
  const { state, page } = await scenario(t, { records: { [pendingKey]: [saved] }, setup: s => {
    s.jobs.push({ id: saved.taskId, projectId: 'p', itemId: 'ep1', modelRef, baseRevision: 7, requestId: saved.requestId,
      action: 'storyboard_rework', input: { mode: 'analyze', targetShotIds: saved.targetShotIds, instruction: '原始指令' } });
  } });
  await page.getByText(/缺少原分析上下文/).first().waitFor();
  assert.equal(await execute(page).count(), 0);
  assert.equal(state.posts.length, 0);
  assert.ok(queryCount(state) > 0);
});
for (const [i, code] of ['STORYBOARD_REWORK_SUBJECT_REFERENCE_LOST', 'STORYBOARD_REWORK_FIELD_SCOPE_VIOLATION',
  'STORYBOARD_REWORK_ANALYSIS_CONFLICT', 'REVISION_CONFLICT'].entries()) {
  for (const channel of i < 2 ? ['POST', 'GET', 'replay'] : ['POST']) {
    test('P1-04b' + i + channel + ' ' + code + ' 终止原执行，禁止自动重试', async t => {
      const { state, page, shot } = await scenario(t);
      await analyze(page);
      await execute(page).waitFor();
      state.conflict = code;
      if (channel !== 'GET') state.immediate = 'execute';
      if (channel === 'replay') state.drop = 'execute';
      await execute(page).click();
      if (channel === 'replay') {
        await checkTask(page).click();
        await button(page, '续办原请求').waitFor();
        assert.equal(state.posts.length, 2);
        await button(page, '续办原请求').click();
        state.drop = null;
        await button(page, '确认续办').click();
      }
      await page.getByText(i < 2 ? /模型可能已调用/ : /刷新核对后重新分析/).first().waitFor();
      await shot(page, 'stopped');
      const { tasks, journal } = await storage(page);
      assert.deepEqual(tasks, []);
      assert.deepEqual(journal, []);
      assert.equal(queryCount(state), channel === 'GET' ? 2 : 1);
      if (channel === 'replay') assert.deepEqual(state.posts[2].body, state.posts[1].body);
      await page.reload();
      await awaitBoard(page);
      assert.equal(state.posts.length, channel === 'replay' ? 3 : 2);
      assert.equal(await execute(page).count(), 0);
      noMedia(state);
    });
  }
}

for (const mode of ['analyze', 'execute']) {
  test('P1-04c' + mode + ' unknown 刷新仅查原任务，恢复到对应阶段', async t => {
    const { state, page, shot } = await scenario(t);
    state.unknown = mode;
    await analyze(page);
    if (mode === 'execute') await execute(page).click();
    await checkTask(page).waitFor();
    const records = (await storage(page)).tasks;
    assert.equal(records.length, 1);
    assert.equal(records[0].mode, mode);
    assert.equal(records[0].taskId, state.jobs.at(-1).id);
    await shot(page, 'unknown');
    state.unknown = null;
    await page.reload();
    if (mode === 'analyze') {
      await execute(page).waitFor();
      assert.equal(state.posts.length, 1);
    } else {
      await text(page, '改写后1').waitFor();
      assert.equal(state.posts.length, 2);
      assert.equal(await execute(page).count(), 0);
      await wait(async () => !(await storage(page)).tasks.length);
    }
    noMedia(state);
  });
}

test('P1-04d 回读断网后原执行查号恢复第 12 镜，结果和统计共用快照', async t => {
  const { state, page } = await scenario(t, { counts: [12, 0, 1] });
  await awaitBoard(page);
  await loadSecondPage(page);
  await analyze(page, [12]);
  await execute(page).waitFor();
  state.failResult = true;
  await execute(page).click();
  await checkTask(page).waitFor();
  assert.equal((await storage(page)).tasks[0].mode, 'execute');
  state.failRead = false;
  const at = state.http.length;
  await checkTask(page).click();
  await rows(page).nth(11).getByText('改写后12').waitFor();
  await text(page, '分镜数12，总时长63秒').waitFor();
  assert.equal(state.http.slice(at).filter(e => e.path.endsWith('/storyboard')).length, 1);
  assert.equal(state.posts.length, 2);
  assert.deepEqual((await storage(page)).tasks, []);
  noMedia(state);
});

test('P1-03e 刷新后按原分析确认第 12 镜，执行回读恢复可见范围', async t => {
  const { page, state } = await scenario(t, { counts: [12, 0, 1] });
  await awaitBoard(page);
  await loadSecondPage(page);
  await analyze(page, [12]);
  await execute(page).waitFor();
  state.listCalls = 0;
  state.lateList = Promise.withResolvers();
  await page.reload();
  await text(page, '第12镜 · ep1场景12版本1').waitFor();
  state.lateList.resolve();
  await text(page, '01.迟到的剧集').waitFor();
  assert.equal(await rows(page).count(), 12);
  assert.equal(state.posts.length, 1);
  await execute(page).click();
  await rows(page).nth(11).getByText('改写后12').waitFor();
  assert.deepEqual(state.posts[1].body.targetShotIds, [uid(1111)]);
  noMedia(state);
});

test('P1-04e 单镜图片按已受理任务恢复，局部成功保留候选', async t => {
  const media = { type: 'image', episodeId: 'ep1', ownerId: 'u', projectId: 'p', taskId: uid(17), shotId: uid(1100), transport: 'drama-v1' };
  const { page, state, shot } = await scenario(t, { records: { [pendingKey]: [media] }, setup: s => {
    s.jobs.push({ id: media.taskId, projectId: 'p', state: 'pending', action: 'shot_image', itemId: media.shotId });
  } });
  await awaitBoard(page);
  await wait(async () => !(await storage(page)).tasks.length);
  assert.ok(state.http.find(e => e.method === 'GET' && e.path.endsWith('/tasks/' + media.taskId)));
  await rows(page).first().getByRole('checkbox', { name: '未定稿' }).waitFor();
  await shot(page, 'media');
  await analyze(page);
  await execute(page).click();
  await text(page, '改写后1').waitFor();
  await rows(page).first().getByRole('checkbox', { name: '未定稿' }).waitFor();
  assert.equal(state.http.filter(e => e.method === 'POST' && e.path.endsWith('/candidates')).length, 0);
  noMedia(state);
});

test('P1-02e 未编辑的创作面板在改写另一镜时不触发保存', async t => {
  const { page, state, shot } = await scenario(t, { counts: [3, 0, 1] });
  await awaitBoard(page);
  await rows(page).first().getByTitle('创作', { exact: true }).click();
  await button(page, '创作图片').waitFor();
  await analyze(page, [2]);
  await execute(page).waitFor();
  await shot(page, 'analyzed');
  assert.equal(patches(state).length, 0);
});

test('P1-03f 刷新后修改第 12 镜改写要求并重新分析', async t => {
  const { page, state } = await scenario(t, { counts: [12, 0, 1] });
  await awaitBoard(page);
  await loadSecondPage(page);
  await analyze(page, [12]);
  await execute(page).waitFor();
  state.listCalls = 0;
  state.lateList = Promise.withResolvers();
  await page.reload();
  await text(page, '第12镜 · ep1场景12版本1').waitFor();
  state.lateList.resolve();
  await text(page, '01.迟到的剧集').waitFor();
  assert.equal(await rows(page).count(), 12);
  await requirement(page).fill('新指令');
  await submitAnalysis(page).click();
  await execute(page).waitFor();
  assert.deepEqual(state.posts.map(e => e.body.mode), ['analyze', 'analyze']);
});

test('P1-01d 分页期间其他镜头变化，不能静默升级已选镜头的版本', async t => {
  const { page, state } = await scenario(t, { counts: [12, 0, 1] });
  await awaitBoard(page);
  await button(page, '局部改写').click();
  await pick(page, 1);
  state.boards.ep1.shots[11].description = '其他访问刚保存';
  state.boards.ep1.shots[11].revision++;
  state.boards.ep1.set.revision++;
  await loadSecondPage(page);
  await button(page, '改写所选（1）').click();
  await requirement(page).fill('新指令');
  await submitAnalysis(page).click();
  await page.getByRole('dialog').getByText(/刷新核对/).waitFor();
  assert.equal(state.posts.length, 0);
});
test('P1-04f 旧执行查询先查原编号，保存失败保留核对入口与本地草稿', async t => {
  const { page, state, shot } = await scenario(t, { counts: [2, 0, 1] });
  state.unknown = 'execute';
  await analyze(page);
  await execute(page).click();
  await checkTask(page).waitFor();
  const record = (await storage(page)).tasks[0];
  state.patchError = true;
  const input = rows(page).nth(1).getByPlaceholder('点击编辑…').first();
  await input.fill('保留未存草稿');
  await input.press('Tab');
  await wait(() => patches(state).length === 1);
  const at = state.http.length;
  state.unknown = null;
  await checkTask(page).click();
  await wait(() => state.http.slice(at).some(e => e.method === 'GET' && e.path.endsWith('/tasks/' + record.taskId)));
  await checkTask(page).waitFor();
  assert.equal(await input.inputValue(), '保留未存草稿');
  assert.equal((await storage(page)).tasks[0].taskId, record.taskId);
  assert.ok(state.http.slice(at).every(e => e.method === 'GET'));
  assert.equal(state.posts.length, 2);
  await shot(page, 'kept-draft');
});

test('P1-02f 真实编辑保存失败阻止分析，修正后重新保存并分析', async t => {
  const { page, state } = await scenario(t, { setup: s => {
    s.patchError = true;
    s.subjects = [character(2, '小桃')];
    Object.assign(s.boards.ep1.shots[0], { subjectIds: [uid(2)], videoPrompt: '@[' + uid(2) + ']推开窗' });
  } });
  await awaitBoard(page);
  await openCreation(page);
  await page.getByText(/推开窗/).first().click();
  const editor = page.locator('[contenteditable="true"]:focus');
  await editor.press('ControlOrMeta+ArrowRight');
  await page.keyboard.insertText('。');
  await wait(() => patches(state).length === 1);
  const edited = patches(state)[0].body.creationForm.videoPromptOverride;
  assert.ok(edited.includes('。'));
  assert.equal(edited.replace('。', ''), '@[' + uid(2) + ']推开窗');
  await analyze(page);
  await page.getByRole('dialog').getByRole('alert').waitFor();
  assert.equal(state.posts.length, 0);
  await button(page, '取消').click();
  state.patchError = false;
  await openCreation(page);
  await page.getByText(/推开窗/).first().click();
  await editor.filter({ hasText: '推开窗' }).waitFor();
  await editor.press('ControlOrMeta+a');
  await editor.press('Backspace');
  await page.keyboard.insertText('人工改正提示词');
  assert.equal(await editor.innerText(), '人工改正提示词');
  await wait(() => patches(state).some(e => e.body.creationForm?.videoPromptOverride === '人工改正提示词'));
  await analyze(page);
  await execute(page).waitFor();
  assert.equal(state.posts.length, 1);
  assert.equal(state.posts[0].body.baseSetRevision, state.boards.ep1.set.revision);
});

test('P1-04g 已有号查询仍运行时等待轮询间隔，不连续发出两次查询', async t => {
  const { page, state } = await scenario(t);
  state.unknown = 'execute';
  await analyze(page);
  await execute(page).click();
  await checkTask(page).waitFor();
  const count = queryCount(state);
  state.unknown = null;
  state.runningOnce = true;
  await checkTask(page).click();
  await text(page, '改写后1').waitFor();
  assert.equal(queryCount(state) - count, 2);
  assert.ok(state.finishedAt - state.runningAt >= 2900);
  assert.equal(state.posts.length, 2);
});

for (const [i, videoFramePrompt] of ['', '独立首尾帧文案'].entries()) {
  test('P1-02g' + i + ' 全能提示词编辑保留原首尾帧值，包括明确空串', async t => {
    const { page, state } = await scenario(t, { setup: s => {
      s.boards.ep1.shots[0].creationForm = { videoFramePrompt };
    } });
    await awaitBoard(page);
    await rows(page).first().getByTitle('创作', { exact: true }).click();
    await text(page, '动态0').click();
    await page.locator('[contenteditable="true"]').first().fill('我的全能提示词');
    await analyze(page);
    await execute(page).waitFor();
    assert.equal(patches(state).at(-1).body.creationForm.videoPromptOverride, '我的全能提示词');
    assert.equal(patches(state).at(-1).body.creationForm.videoFramePrompt, videoFramePrompt);
  });
}

for (const conflict of [false, true]) {
  test('P1-04h' + Number(conflict) + ' 执行编号仅在写日志，刷新后首查' + (conflict ? '冲突清理' : '仍运行按间隔轮询'), async t => {
    const { page, state } = await scenario(t, { setup: (_, context) => blockStorage(context, true, uid(9001)) });
    await analyze(page);
    await execute(page).click();
    await checkTask(page).waitFor();
    const before = await storage(page);
    assert.equal(before.journal[0].taskId, uid(9001));
    assert.equal(before.tasks[0].submissionUnknown, true);
    if (conflict) state.conflict = 'STORYBOARD_REWORK_FIELD_SCOPE_VIOLATION';
    else state.runningOnce = true;
    const queries = queryCount(state);
    await page.reload();
    if (conflict) await page.getByText(/模型可能已调用/).first().waitFor();
    else {
      await text(page, '改写后1').waitFor();
      assert.ok(state.finishedAt - state.runningAt >= 2900);
    }
    assert.equal(queryCount(state) - queries, conflict ? 1 : 2);
    assert.equal(state.posts.length, 2);
    await wait(async () => !(await storage(page)).tasks.length);
    assert.deepEqual((await storage(page)).journal, []);
  });
}

test('R6a 刷新分析后按全量镜头定位第 15 镜，展示仍为 10 镜', async t => {
  const { state, page } = await scenario(t, { counts: [20, 0, 1] });
  await awaitBoard(page);
  await analyze(page, [8]);
  await execute(page).waitFor();
  const { shots } = state.boards.ep1;
  shots.splice(14, 0, shots.splice(7, 1)[0]);
  await page.reload();
  await text(page, '第15镜 · ep1场景8版本1').waitFor();
  assert.equal(await rows(page).count(), 10);
  assert.equal(state.posts.length, 1);
  await execute(page).click();
  await text(page, '已改写 1 个镜头').waitFor();
  assert.deepEqual(state.posts[1].body.targetShotIds, [uid(1107)]);
  assert.equal(shots[14].description, '改写后8');
  assert.deepEqual((await storage(page)).tasks, []);
});

for (const newer of [false, true]) {
  test('R6b' + Number(newer) + ' 第 8 镜移到第 15 位后恢复执行，' + (newer ? '展示更新版本' : '同修订按全量核验'), async t => {
    const { state, page } = await scenario(t, { counts: [20, 0, 1] });
    await awaitBoard(page);
    await analyze(page, [8]);
    await execute(page).waitFor();
    state.failResult = true;
    await execute(page).click();
    await checkTask(page).waitFor();
    assert.equal((await storage(page)).tasks[0].mode, 'execute');
    const { shots, set } = state.boards.ep1;
    shots.splice(14, 0, shots.splice(7, 1)[0]);
    if (newer) set.revision++;
    state.failRead = false;
    const start = state.http.length;
    await checkTask(page).click();
    await text(page, newer ? '改写已完成，当前分镜版本已更新' : '已改写 1 个镜头').waitFor();
    assert.deepEqual((await storage(page)).tasks, []);
    assert.equal(await rows(page).count(), 10);
    assert.equal(state.http.slice(start).filter(e => e.path.endsWith('/storyboard')).length, 1);
    assert.equal(state.posts.length, 2);
    assert.deepEqual(patches(state), []);
    await loadSecondPage(page);
    await rows(page).nth(14).getByText('改写后8').waitFor();
  });
}

test('R7 弹窗拒绝 8001 码点，8000 码点末尾 emoji 完整进入分析与执行', async t => {
  const { state, page } = await scenario(t);
  await awaitBoard(page);
  await selectShots(page);
  const legal = '光'.repeat(7999) + '🎬';
  await requirement(page).fill('光' + legal);
  assert.equal(await requirement(page).inputValue(), '光' + legal);
  await page.getByRole('alert').filter({ hasText: '8000' }).waitFor();
  assert.ok(await submitAnalysis(page).isDisabled());
  assert.equal(state.posts.length, 0);
  await requirement(page).fill(legal);
  await submitAnalysis(page).click();
  await execute(page).click();
  await text(page, '改写后1').waitFor();
  assert.deepEqual(state.posts.map(e => e.body.instruction), [legal, legal]);
});

const mediaPosts = state => state.http.filter(e => e.method === 'POST' && /\/(image|video)-generations$/.test(e.path));
function assertNoOverrides(state) {
  assertOriginalPrompts(state);
  for (const { body } of patches(state)) {
    if (!body.creationForm) continue;
    assert.ok(!Object.hasOwn(body.creationForm, 'imagePromptOverride'));
    assert.ok(!Object.hasOwn(body.creationForm, 'videoPromptOverride'));
    assert.equal(body.creationForm.videoFramePrompt, null);
  }
}

test('R4a 光影、时长、参考图和面板切换不会新增人工覆盖词', async t => {
  const { state, page } = await scenario(t, { setup: s => {
    s.boards.ep1.shots[0].creationForm.references = [{ assetId: uid(85), mediaType: 'image' }];
  } });
  await awaitBoard(page);
  const lighting = rows(page).first().getByPlaceholder('点击编辑…').first();
  await lighting.fill('自然光');
  await lighting.press('Tab');
  const first = state.boards.ep1.shots[0];
  await wait(() => first.lighting === '自然光');
  await openCreation(page);
  await page.getByText('5s', { exact: true }).last().click();
  await text(page, '8s').click();
  await wait(() => first.durationSeconds === 8);
  const removeImage = async () => {
    await page.locator('img[src$="' + uid(85) + '"]').last().hover();
    await button(page, '移除参考图').click();
  };
  await removeImage();
  await button(page, '创作图片').click();
  await removeImage();
  await closeCreation(page);
  await wait(() => first.creationForm.references.length === 0);
  assertNoOverrides(state);
  noMedia(state);
});

for (const [type, tab, submit, original, override] of [
  ['image', '创作图片', '生成分镜图', '静态0', 'imagePromptOverride'],
  ['video', '创作视频', '生成分镜视频', '动态0', 'videoPromptOverride'],
  ['frame', '创作视频', '生成分镜视频', '首尾帧原词', 'videoFramePrompt'],
]) {
  test('R4b-' + type + ' 450ms 内点击生成，先只保存该模式覆盖词，刷新仍有原词和覆盖态', async t => {
    const frame = type === 'frame';
    const { state, page } = await scenario(t, { setup: s => {
      if (frame) s.boards.ep1.shots[0].creationForm = {
        firstFrameAssetId: uid(70), lastFrameAssetId: uid(71), videoFramePrompt: original, videoPromptOverride: '独立全能词',
      };
    } });
    const openPanel = async () => {
      await awaitBoard(page);
      await openCreation(page);
      if (tab === '创作图片') await button(page, tab).click();
      if (frame) {
        await text(page, '全能参考').click();
        await text(page, '首尾帧').click();
      }
      await wait(() => button(page, submit).isEnabled());
    };
    await openPanel();
    await text(page, original).click();
    const changed = '用户改写-' + type;
    const start = Date.now();
    await page.locator('[contenteditable="true"]:focus').fill(changed);
    await button(page, submit).click();
    assert.ok(Date.now() - start < 450, '点击须发生在防抖保存前');
    await wait(() => mediaPosts(state).length === 1);
    await wait(async () => !(await storage(page)).tasks.length);
    const [post] = mediaPosts(state);
    assert.equal(patches(state).length, 1);
    const [patch] = patches(state);
    assert.ok(state.http.indexOf(patch) < state.http.indexOf(post));
    assert.equal(post.body.promptOverride, changed);
    assert.equal(patch.body.creationForm[override], changed);
    if (frame) {
      assert.equal(post.body.parameters.mode, 'start_end');
      assert.equal(patch.body.creationForm.videoPromptOverride, '独立全能词');
      assert.equal(patch.body.creationForm.firstFrameAssetId, uid(70));
      assert.equal(patch.body.creationForm.lastFrameAssetId, uid(71));
    } else {
      assert.equal(patch.body.creationForm.videoFramePrompt, null);
    }
    assert.ok(!Object.hasOwn(patch.body.creationForm, type === 'image' ? 'videoPromptOverride' : 'imagePromptOverride'));
    assertOriginalPrompts(state);
    await page.reload();
    await openPanel();
    await text(page, changed).waitFor();
    await closeCreation(page);
    assert.equal(patches(state).length, 1);
    if (frame) {
      await page.reload();
      await openPanel();
      await button(page, submit).click();
      await wait(() => mediaPosts(state).length === 2);
      await wait(async () => !(await storage(page)).tasks.length);
      const retry = mediaPosts(state)[1].body;
      assert.equal(retry.parameters.mode, 'start_end');
      assert.equal(retry.promptOverride, changed);
      assert.equal(patches(state).at(-1).body.creationForm.videoFramePrompt, changed);
      assertOriginalPrompts(state);
    }
  });
}

for (const type of ['image', 'video']) {
  test('R5-' + type + ' 未改词直接生成再批量生成，各镜头只保留生成原词', async t => {
    const { state, page } = await scenario(t, { counts: [2, 0, 1] });
    await awaitBoard(page);
    await openCreation(page);
    if (type === 'image') await button(page, '创作图片').click();
    const label = type === 'image' ? '生成分镜图' : '生成分镜视频';
    await button(page, label).click();
    await wait(() => mediaPosts(state).length === 1);
    await wait(async () => !(await storage(page)).tasks.length);
    await closeCreation(page);
    await button(page, '批量生成').click();
    await text(page, '批量' + label).click();
    await button(page, '开始生成').click();
    await text(page, '批量生成完成，成功 2，失败或待确认 0').waitFor();
    const posts = mediaPosts(state);
    const [single, ...batch] = posts;
    assert.equal(single.path, '/api/v1/drama-shots/' + uid(1100) + '/' + type + '-generations');
    assert.deepEqual(batch.map(e => e.path).sort(), [1100, 1101].map(n => '/api/v1/drama-shots/' + uid(n) + '/' + type + '-generations'));
    assert.ok(posts.every(e => !Object.hasOwn(e.body, 'promptOverride')));
    assert.equal(patches(state).length, 1);
    assertNoOverrides(state);
    assert.deepEqual((await storage(page)).tasks, []);
  });
}

async function openFramePanel(page) {
  await awaitBoard(page);
  await openCreation(page);
  await text(page, '全能参考').click();
  await text(page, '首尾帧').click();
}

for (const [id, videoPromptOverride] of [['R5-frame', undefined], ['R5-frame-full', '人工全能词']]) {
  test(id + ' 首尾帧沿用全能词展示，单条和批量生成均不落成帧词', async t => {
    const { state, page } = await scenario(t, { setup: s => {
      s.boards.ep1.shots[0].creationForm = {
        firstFrameAssetId: uid(80), lastFrameAssetId: uid(81), videoPromptOverride, videoFramePrompt: null,
      };
    } });
    await openFramePanel(page);
    await text(page, videoPromptOverride ?? '动态0').waitFor();
    await button(page, '生成分镜视频').click();
    await wait(() => mediaPosts(state).length === 1);
    await wait(async () => !(await storage(page)).tasks.length);
    await closeCreation(page);
    await button(page, '批量生成').click();
    await text(page, '批量生成分镜视频').click();
    await button(page, '开始生成').click();
    await text(page, '批量生成完成，成功 1，失败或待确认 0').waitFor();
    assert.deepEqual(mediaPosts(state).map(e => e.body.parameters.mode), ['start_end', 'start_end']);
    assert.ok(mediaPosts(state).every(e => !Object.hasOwn(e.body, 'promptOverride')));
    assert.equal(patches(state).length, 1);
    if (videoPromptOverride === undefined) assertNoOverrides(state);
    else assertOriginalPrompts(state);
    const { creationForm } = state.boards.ep1.shots[0];
    assert.equal(creationForm.videoFramePrompt, null);
    assert.equal(creationForm.videoPromptOverride, videoPromptOverride);
  });
}

test('R5-frame-blank 手动空白镜仅在编辑帧词后解除保护，刷新后可直接生成', async t => {
  const { state, page } = await scenario(t, { setup: s => {
    Object.assign(s.boards.ep1.shots[0], { isManualBlank: true, creationForm: {
      firstFrameAssetId: uid(80), lastFrameAssetId: uid(81), videoPromptOverride: '手动全能词', videoFramePrompt: null,
    } });
  } });
  await openFramePanel(page);
  const generate = button(page, '生成分镜视频');
  assert.ok(await generate.isDisabled());
  await page.getByText(/^描述画面内容、风格、镜头/).click();
  await page.locator('[contenteditable="true"]:focus').fill('手动帧词');
  await closeCreation(page);
  await wait(() => state.boards.ep1.shots[0].creationForm.videoFramePrompt === '手动帧词');
  await page.reload();
  await openFramePanel(page);
  await text(page, '手动帧词').waitFor();
  await generate.click();
  await wait(() => mediaPosts(state).length === 1);
  assert.equal(mediaPosts(state)[0].body.parameters.mode, 'start_end');
  assert.equal(mediaPosts(state)[0].body.promptOverride, '手动帧词');
  assert.equal(state.boards.ep1.shots[0].creationForm.videoPromptOverride, '手动全能词');
  assertOriginalPrompts(state);
});

test('R5-frame-legacy 旧帧词的裸主体编号只在展示时绑定，打开和关闭不触发保存', async t => {
  const raw = '跟随[' + uid(2) + ']转身';
  const { state, page } = await scenario(t, { setup: s => {
    s.subjects = [character(2, '阿林')];
    s.boards.ep1.shots[0].creationForm = { firstFrameAssetId: uid(80), lastFrameAssetId: uid(81), videoFramePrompt: raw };
  } });
  await openFramePanel(page);
  await text(page, '跟随').click();
  const token = page.locator('[contenteditable="true"]:focus [data-mention-token]');
  assert.equal(await token.getAttribute('data-mention-token'), '@[' + uid(2) + ']');
  await closeCreation(page);
  // 局部分析会等本镜保存队列清空，避免在关闭事件的 PATCH 到达之前就断言。
  await analyze(page);
  await execute(page).waitFor();
  assert.deepEqual(patches(state), []);
  assert.equal(state.posts[0].body.baseSetRevision, 7);
  assert.equal(state.boards.ep1.shots[0].creationForm.videoFramePrompt, raw);
  noMedia(state);
  await button(page, '取消').click();
  await openCreation(page);
  await button(page, '生成分镜视频').click();
  await wait(() => mediaPosts(state).length === 1);
  assert.equal(mediaPosts(state)[0].body.parameters.mode, 'start_end');
  assert.deepEqual(patches(state).map(e => e.body.creationForm.videoFramePrompt), [raw]);
});

test('R6c 回读落后或同修订缺镜保留执行，后续新版已删除该镜则显示最新列表', async t => {
  const { state, page } = await scenario(t, { counts: [2, 0, 1] });
  await awaitBoard(page);
  await analyze(page, [2]);
  await execute(page).waitFor();
  state.failResult = true;
  await execute(page).click();
  await checkTask(page).waitFor();
  state.failRead = false;
  const { set, shots } = state.boards.ep1;
  const settled = state.jobs[1].settledRevision;
  for (const revision of [settled - 1, settled]) {
    set.revision = revision;
    if (revision === settled) shots.pop();
    const before = state.http.length;
    await checkTask(page).click();
    await wait(() => state.http.slice(before).some(e => e.path.endsWith('/storyboard')));
    await page.getByText(/尚未读回实际修改的镜头/).first().waitFor();
    await checkTask(page).waitFor();
    assert.equal((await storage(page)).tasks[0].taskId, state.jobs[1].id);
  }
  set.revision = settled + 1;
  await checkTask(page).click();
  await text(page, '改写已完成，当前分镜版本已更新').waitFor();
  assert.deepEqual((await storage(page)).tasks, []);
  assert.equal(await rows(page).count(), 1);
  assert.equal(state.posts.length, 2);
});

for (const frame of [false, true]) {
  test('R4c-' + (frame ? 'frame' : 'video') + ' 显式重输相同提示词，关闭也应保存为人工覆盖', async t => {
    const { page, state } = await scenario(t);
    await awaitBoard(page);
    await openCreation(page);
    await wait(() => button(page, '生成分镜视频').isEnabled());
    if (frame) {
      await text(page, '全能参考').click();
      await text(page, '首尾帧').click();
    }
    await text(page, '动态0').click();
    const editor = page.locator('[contenteditable="true"]:focus');
    await editor.press('ControlOrMeta+a');
    await page.keyboard.insertText('动态0');
    assert.equal(await editor.innerText(), '动态0');
    await closeCreation(page);
    await wait(() => patches(state).length === 1);
    assert.equal(patches(state)[0].body.creationForm[frame ? 'videoFramePrompt' : 'videoPromptOverride'], '动态0');
    assertOriginalPrompts(state);
    noMedia(state);
  });
}

test('R5-newer 他端更新或清除覆盖词后，本页批量生成不回写本地旧值', async t => {
  const { state, page } = await scenario(t, { setup: s => {
    s.boards.ep1.shots[0].creationForm = { imagePromptOverride: '旧人工画面', videoPromptOverride: '旧人工运镜' };
  } });
  await awaitBoard(page);
  const { set, shots: [first] } = state.boards.ep1;
  first.creationForm = { imagePromptOverride: '他端新画面', videoPromptOverride: null };
  first.revision++;
  set.revision++;
  await button(page, '批量生成').click();
  await text(page, '批量生成分镜图').click();
  await button(page, '开始生成').click();
  await text(page, '批量生成完成，成功 1，失败或待确认 0').waitFor();
  assert.equal(first.creationForm.imagePromptOverride, '他端新画面');
  assert.equal(first.creationForm.videoPromptOverride, null);
  assert.equal(mediaPosts(state)[0].body.baseRevision, 2);
  assert.deepEqual(patches(state), []);
});

test('R2-edit 主动移除第三个主体，保留前两个共用预览图的独立编号', async t => {
  const { page, state } = await scenario(t, { setup: s => {
    s.subjects = [3, 4].map(n => ({ ...character(n, '同图' + n), primaryCandidateId: uid(10 + n),
      candidates: [{ id: uid(10 + n), assetId: uid(33), subjectId: uid(n), source: 'generated' }] }));
    s.subjects.push(character(5, '待移除'));
    s.boards.ep1.shots[0].subjectIds = [uid(3), uid(4), uid(5)];
  } });
  await awaitBoard(page);
  await openCreation(page);
  await page.getByText('待移除', { exact: true }).last().hover();
  await button(page, '移除待移除').click();
  await wait(() => patches(state).length > 0);
  await closeCreation(page);
  assert.deepEqual(patches(state).map(e => e.body.subjectIds), [[uid(3), uid(4)]]);
  assertNoOverrides(state);
});

for (const fail of [false, true]) {
  test('R5-save' + Number(fail) + ' 批量等待人工编辑保存，' + (fail ? '失败阻断生成' : '按新修订受理'), async t => {
    const { state, page } = await scenario(t);
    await awaitBoard(page);
    await openCreation(page);
    const hold = state.holdPatch = Promise.withResolvers();
    state.patchError = fail;
    await text(page, '动态0').click();
    await page.locator('[contenteditable="true"]:focus').fill('待保存运镜');
    await closeCreation(page);
    await wait(() => patches(state).length > 0);
    await button(page, '批量生成').click();
    await text(page, '批量生成分镜视频').click();
    const before = state.http.length;
    await button(page, '开始生成').click();
    await wait(() => state.http.slice(before).some(e => e.path.endsWith('/storyboard')));
    noMedia(state);
    hold.resolve();
    if (fail) {
      await page.getByText(/批量生成完成，成功 0，失败或待确认 1/).first().waitFor();
      noMedia(state);
    } else {
      await text(page, '批量生成完成，成功 1，失败或待确认 0').waitFor();
      assert.equal(mediaPosts(state)[0].body.baseRevision, 2);
    }
    assert.deepEqual(patches(state).map(e => e.body.creationForm.videoPromptOverride), ['待保存运镜']);
    assertOriginalPrompts(state);
  });
}

for (const [type, original, submit, field] of [
  ['video', '动态0', '生成分镜视频', 'videoPromptOverride'],
  ['image', '静态0', '生成分镜图', 'imagePromptOverride'],
]) {
  test('R5-later-' + type + ' 等待行内保存期间继续改词，生成用点击时的词，刷新保留后一次编辑', async t => {
    const { page, state } = await scenario(t);
    await awaitBoard(page);
    const hold = state.holdPatch = Promise.withResolvers();
    try {
      const lighting = rows(page).first().getByPlaceholder('点击编辑…').first();
      await lighting.fill('清晨逆光');
      await lighting.press('Tab');
      await wait(() => patches(state).length === 1);
      await openCreation(page);
      if (type === 'image') await button(page, '创作图片').click();
      await wait(() => button(page, submit).isEnabled());
      await text(page, original).click();
      const editor = page.locator('[contenteditable="true"]:focus');
      await editor.fill('点击时的词');
      await button(page, submit).click();
      await wait(() => button(page, submit).isDisabled());
      await text(page, '点击时的词').click();
      await editor.fill('后一次编辑');
      if (type === 'image') await closeCreation(page);
      noMedia(state);
    } finally {
      hold.resolve();
    }
    await wait(() => mediaPosts(state).length === 1);
    await wait(async () => !(await storage(page)).tasks.length);
    if (type === 'video') await closeCreation(page);
    assert.equal(mediaPosts(state)[0].body.promptOverride, '点击时的词');
    assert.deepEqual(patches(state).slice(1).map(e => e.body.creationForm[field]), ['后一次编辑']);
    assertOriginalPrompts(state);
    await page.reload();
    await awaitBoard(page);
    await openCreation(page);
    if (type === 'image') await button(page, '创作图片').click();
    await text(page, '后一次编辑').waitFor();
  });
}

for (const fail of [false, true]) {
  test('R5-immediate' + Number(fail) + ' 立即生成的保存回执' + (fail ? '失败阻止批量和分析，修正后恢复' : '推进后续局部分析修订'), async t => {
    const { page, state } = await scenario(t);
    await awaitBoard(page);
    await openCreation(page);
    await wait(() => button(page, '生成分镜视频').isEnabled());
    state.patchError = fail;
    await text(page, '动态0').click();
    const start = Date.now();
    await page.locator('[contenteditable="true"]:focus').fill('我的运镜');
    await button(page, '生成分镜视频').click();
    assert.ok(Date.now() - start < 450);
    await wait(() => patches(state).length === 1);
    await wait(async () => !(await storage(page)).tasks.length);
    await closeCreation(page);
    if (fail) {
      noMedia(state);
      await button(page, '批量生成').click();
      await text(page, '批量生成分镜视频').click();
      await button(page, '开始生成').click();
      await page.getByText(/批量生成完成/).first().waitFor();
      noMedia(state);
      await analyze(page);
      await page.getByRole('dialog').getByRole('alert').waitFor();
      assert.equal(state.posts.length, 0);
      await button(page, '取消').click();
      state.patchError = false;
      await openCreation(page);
      await text(page, '我的运镜').click();
      await page.locator('[contenteditable="true"]:focus').fill('修正后运镜');
      await closeCreation(page);
      await wait(() => state.boards.ep1.shots[0].creationForm.videoPromptOverride === '修正后运镜');
    }
    await analyze(page);
    await execute(page).waitFor();
    assert.equal(state.posts[0].body.baseSetRevision, 8);
    assert.equal(mediaPosts(state).length, fail ? 0 : 1);
    assertOriginalPrompts(state);
  });
}
