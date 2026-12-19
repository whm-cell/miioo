// Run from frontend with an installed Playwright on NODE_PATH. No dev server, proxies or external assets.
import { after, before } from 'node:test';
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
const evidence = mkdtempSync(join(tmpdir(), 'pw-acceptance-subject-'));
const entry = resolve('subject-generation-click.jsx');
const source = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import './src/index.css';
import SubjectPage from './src/pages/SubjectPage.jsx';
import BatchGenerateModal from './src/components/BatchGenerateModal.jsx';
import { useAvailableModels } from './src/hooks/useAvailableModels.js';
import { normalizeSubjectImageModels } from './src/components/subject/SubjectModelAdapter.js';
import GlobalToast from './src/components/feedback/GlobalToast.jsx';
import { apiGetSubjects } from './src/api/subject.js';
import { refreshAccessToken, getAuthSessionUserId } from './src/api/request.js';
import { normalizeSubjects } from './src/utils/subjectAdapter.js';

await refreshAccessToken();
const load = async () => normalizeSubjects(await apiGetSubjects('p', { type: 'character' }));
const subjects = await load();
function ParameterDialog() {
  const { models } = useAvailableModels('image');
  const [submitted, setSubmitted] = useState(null);
  return <>
    <BatchGenerateModal open parametersOnly availableModels={normalizeSubjectImageModels(models)}
      initialParams={{ model: 'mapped', ratio: '1:1', resolution: '1K' }} onConfirm={setSubmitted} />
    <output>{JSON.stringify(submitted)}</output>
  </>;
}
function Workspace() {
  const [chars, setChars] = useState(subjects);
  if (location.search === '?parametersOnly') return <ParameterDialog />;
  return <>
    <SubjectPage ownerId={getAuthSessionUserId()} projectId="p" projectName="角色练习"
      chars={chars} onCharsChange={setChars} scenes={[]} props={[]}
      onRefreshSubjects={async () => setChars(await load())} />
    <GlobalToast />
  </>;
}
createRoot(document.getElementById('root')).render(<React.StrictMode><Workspace /></React.StrictMode>);
`;
export function model(id = 'paint', sizes = ['2K'], ratios = ['16:9']) {
  return { modelRef: 'ref-' + id, modelId: id, name: id, image: { enabled: true, runnable: true,
    parameters: { allowedSizes: sizes, allowedAspectRatios: ratios } } };
}
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
let server, browser, base, active;
const report = [];
before(async () => {
  console.log('Evidence', evidence);
  const { output } = await build({
    configFile: false, envFile: false, logLevel: 'error', cacheDir: join(evidence, 'cache'),
    plugins: [react(), tailwind(), { name: 'subject-page-test', resolveId: id => id === entry ? entry : null,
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
    if (path === '/') return send('text/html', html);
    if (path === '/away') return send('text/html', '<meta charset="utf-8"><a href="/">回到主体页</a>');
    if (files.has(path)) {
      const file = files.get(path);
      return send(path.endsWith('.css') ? 'text/css' : 'application/javascript', file.code ?? file.source);
    }
    if (path.startsWith('/images/')) return send('image/png', pixel);
    if (!path.startsWith('/api/')) { res.writeHead(404).end(); return; }
    const state = active;
    try {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const event = { method: req.method, path: req.url, body: raw ? JSON.parse(raw) : undefined };
      state.http.push(event);
      const result = await state.reply(path, event);
      if (result === 'disconnect') {
        // Drop the response body after headers. A bare reset on a pooled socket may be retried by Chrome.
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
  console.log(base);
  browser = await chromium.launch({ channel: 'chrome', headless: true });
});
after(async () => {
  await browser?.close();
  server?.closeAllConnections();
  server?.close();
  writeFileSync(join(evidence, 'report.html'), '<!doctype html><meta charset="utf-8"><h1>Subject generation</h1>' +
    report.map(({ title, id, shots }) => '<p><a href="' + id + '.json">' + title + '</a> ' +
      shots.map(name => '<a href="' + name + '">' + name + '</a>').join(' ') + '</p>').join(''));
});
export async function waitFor(condition, timeout = 12000) {
  const until = Date.now() + timeout;
  while (!condition()) {
    assert.ok(Date.now() < until, 'Timed out waiting for ' + condition);
    await new Promise(resolve => setTimeout(resolve, 30));
  }
}
export const button = (page, name) => page.getByRole('button', { name, exact: true });
export const batch = async page => {
  await button(page, '批量生成角色').click();
  await button(page, '开始生成').click();
};
export const panel = async (page, index = 0) => {
  await page.getByText('角色' + index, { exact: true }).click();
  await button(page, '生成图片').waitFor();
};
export const single = async (page, index) => {
  await panel(page, index);
  await button(page, '生成图片').click();
};
export const pending = page => page.evaluate(() => JSON.parse(localStorage.getItem('miioo:pending_tasks') || '[]'));
export const journal = page => page.evaluate(() => Object.entries(sessionStorage).filter(([key]) =>
  key.startsWith('mio:project-write:')).map(([, value]) => JSON.parse(value)));
export const placeholder = page => page.evaluate(() => JSON.parse(localStorage.getItem('miioo:pending_subject_gens') || '[]'));

export async function scenario(t, count = 1) {
  const context = await browser.newContext({ viewport: { width: 1420, height: 900 }, serviceWorkers: 'block' });
  await context.route('**/*', route => route.request().url().startsWith(base + '/') ? route.continue() : route.abort());
  const id = t.name.split(' ')[0];
  const state = active = {
    id, title: t.name, base, shots: [], ui: [], http: [], errors: [], posts: [], jobs: [], primaries: [],
    models: [model()], projectRevision: 3, outcomes: [], executions: [], browserRequests: [],
    subjects: Array.from({ length: count }, (_, i) => ({
      id: 's' + i, name: '角色' + i, projectId: 'p', revision: 1, displayPrompt: '画一个角色',
      kind: 'character', generationMode: 'three_view', createdAt: new Date(1700000000000 + i).toISOString(),
      candidates: [], primaryCandidateId: null,
    })),
    async reply(path, event) {
      const { body, method } = event;
      if (path === '/api/auth/get-session') return { user: { id: 'user' }, session: { id: 'browser' } };
      if (path === '/api/v1/me') return { userId: 'user', sessionId: 'browser' };
      if (path === '/api/v1/providers/onelink/models') return { items: this.models,
        defaults: [{ usage: 'image', effective: true, modelRef: this.models[0]?.modelRef }] };
      if (path === '/api/v1/audio/voices') return { items: [] };
      if (path === '/api/v1/drama-projects/p') return { id: 'p', revision: this.projectRevision };
      const row = ({ candidates, ...fields }) => fields;
      if (path === '/api/v1/drama-projects/p/subjects') return { items: this.subjects.map(row) };
      if (path === '/api/v1/assets/resolve') {
        assert.equal(method, 'POST');
        assert.equal(body.dramaProjectId, 'p');
        return { assets: body.assetIds.map(assetId => ({ assetId, available: true, originalUrl: '/images/' + assetId + '.png' })) };
      }
      const subject = this.subjects.find(s => path.split('/')[4] === s.id);
      if (subject && path === '/api/v1/drama-subjects/' + subject.id) {
        if (method === 'PATCH') {
          assert.equal(body.baseRevision, subject.revision);
          subject.revision++;
          if (body.displayPrompt) subject.displayPrompt = body.displayPrompt;
          if (body.generationMode) subject.generationMode = body.generationMode;
        }
        return row(subject);
      }
      if (subject && path.endsWith('/candidates')) {
        assert.equal(method, 'GET');
        return { revision: subject.revision, primaryCandidateId: subject.primaryCandidateId, items: subject.candidates };
      }
      if (subject && path.endsWith('/primary')) {
        assert.ok(['PUT', 'DELETE'].includes(method));
        assert.equal(body.baseRevision, subject.revision);
        if (method === 'PUT') assert.ok(subject.candidates.some(c => c.id === body.candidateId));
        if (this.failPrimary) {
          event.status = 409;
          return { error: { code: 'REVISION_CONFLICT', message: '请重新选择定稿' } };
        }
        subject.revision++;
        subject.primaryCandidateId = body.candidateId ?? null;
        this.primaries.push([subject.id, subject.primaryCandidateId]);
        return row(subject);
      }
      if (path === '/api/v1/drama-projects/p/subject-generations' ||
          (subject && path === '/api/v1/drama-subjects/' + subject.id + '/generations')) {
        assert.equal(method, 'POST');
        const ids = subject ? [subject.id] : body.subjectIds;
        assert.ok(ids.length && ids.length <= 54 && new Set(ids).size === ids.length);
        assert.ok(body.requestId && body.modelRef && body.baseRevision);
        assert.deepEqual(Object.keys(body).sort(), ['baseRevision', 'generationMode', 'modelRef', 'parameters', 'requestId',
          ...(subject ? [] : ['onlyWithoutPrimary', 'subjectIds'])].sort());
        this.posts.push({ path, body, ids });
        const outcome = this.outcomes.shift();
        if (outcome === 'refused' || outcome === 'ambiguous') {
          event.status = 429;
          return { error: { code: outcome === 'refused' ? 'RATE_LIMITED' : 'UPSTREAM_RATE_LIMITED', message: '请求过于频繁' } };
        }
        let job = this.jobs.find(j => j.body.requestId === body.requestId);
        if (job) assert.deepEqual(job.body, body);
        else {
          job = { id: 'task' + (this.jobs.length + 1), ids, body, state: outcome === 'running' ? 'running'
            : outcome === 'unknown' ? 'unknown' : 'succeeded' };
          this.jobs.push(job);
          this.executions.push(...ids);
        }
        if (outcome === 'lost') return 'disconnect';
        return { id: job.id, projectId: 'p', state: 'pending' };
      }
      if (path.startsWith('/api/v1/drama-projects/p/tasks/')) {
        assert.equal(method, 'GET');
        const job = this.jobs.find(j => path.endsWith('/' + j.id));
        assert.ok(job, 'unexpected task ' + path);
        job.reads = (job.reads || 0) + 1;
        if (job.state === 'succeeded' && !job.output) {
          job.output = job.ids.map(subjectId => {
            const candidate = { id: 'c-' + job.id + '-' + subjectId, assetId: 'asset-' + job.id + '-' + subjectId,
              subjectId, taskId: job.id, source: 'generated' };
            const target = this.subjects.find(s => s.id === subjectId);
            target.candidates.push(candidate);
            target.revision++;
            return { subjectId, status: 'succeeded', candidateIds: [candidate.id] };
          });
        }
        return { id: job.id, projectId: 'p', state: job.state, output: job.output || [] };
      }
      assert.fail(method + ' ' + path);
    },
  };
  context.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/')) state.browserRequests.push([request.method(), url.pathname + url.search]);
  });
  const open = async () => {
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => state.errors.push(error.stack));
    await page.goto(base);
    await button(page, '批量生成角色').waitFor();
    return page;
  };
  const shot = async (page, name) => {
    const file = id + '-' + name + '.png';
    state.shots.push(file);
    state.ui.push({ name, text: (await page.locator('body').innerText()).slice(-650),
      buttons: await page.getByRole('button').evaluateAll(els => els.filter(el => el.textContent.trim()).map(el => [el.textContent.trim(), el.disabled])) });
    await page.screenshot({ path: join(evidence, file) });
  };
  t.after(async () => {
    for (const page of context.pages()) {
      if (!page.isClosed()) await shot(page, 'end-' + state.shots.length).catch(error => state.errors.push(error.message));
    }
    await context.close();
    report.push(state);
    writeFileSync(join(evidence, id + '.json'), JSON.stringify(state, null, 2));
    assert.deepEqual(state.errors, []);
    assert.equal(state.posts.length, state.browserRequests.filter(([m, url]) => m === 'POST' && /\/(subject-)?generations$/.test(url)).length);
  });
  return { page: await open(), open, state, shot, context };
}
