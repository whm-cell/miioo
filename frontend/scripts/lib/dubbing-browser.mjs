// 按仓内浏览器测试惯例从 NODE_PATH 加载 Playwright。打包真实组件，浏览器只访问内存中的静态资源和 HTTP 样例。
import assert from 'node:assert/strict';
import { after } from 'node:test';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';

const { chromium } = createRequire(import.meta.url)('playwright');
const range = { min: -36, max: 42 };
const models = [
  { name: '同款配音', modelId: 'speech', modelRef: 'one', parameters: {
    formats: ['wav', 'mp3'], defaultFormat: 'wav', emotions: ['happy', 'sad'], supportsSegmentedSynthesis: true,
    textMarkers: { pause: true, interjections: ['laughs', 'snorts'], segmentedEmotion: false },
    voiceModify: { formats: ['mp3'], pitch: range, timbre: range, intensity: range, soundEffects: ['robotic'] },
  } },
  { name: '同款配音', modelId: 'speech', modelRef: 'two', parameters: {
    formats: ['wav'], emotions: ['angry'], textMarkers: { pause: false, interjections: ['coughs'] },
  } },
  { name: '未声明', modelId: 'speech', modelRef: 'empty' },
  { name: '自定义', modelId: 'speech', modelRef: 'custom:voice', providerId: 'card', parameters: { formats: ['mp3'] } },
];
export const voice = { voiceRef: '11111111-2222-4333-8444-555555555555', name: '新闻女声', source: 'system',
  modelRefs: ['one', 'two', 'empty'], generationAvailable: true, available: true, tags: [], descriptions: [] };

const entry = resolve('dubbing-interaction.jsx');
const source = `
  import { useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import './src/index.css';
  import './src/components/canvas/canvas-nodes.css';
  import HomeVideoComposer from './src/components/home/HomeVideoComposer';
  import CreationScopedComposer from './src/components/creation/CreationScopedComposer';
  import CanvasCreationPanel from './src/components/canvas/CanvasCreationPanel';
  import { useCanvasMediaControls } from './src/components/canvas/UseCanvasMediaControls';
  import { planCanvasAudioGeneration } from './src/components/canvas/CanvasAudioGeneration';
  import { executionInput } from './src/api/CanvasMediaExecution';
  import { apiSubmitCanvasExecution } from './src/api/canvas';
  import { readCreationDraftFromMemory, saveCreationDraft, clearCreationDrafts, acceptCreationDraftScope } from './src/components/creation/CreationDraftStorage';
  import { buildConversationReeditPrefill } from './src/components/creation/useCreationConversationMedia';
  import { conversationSubmission } from './src/components/creation/CreationConversationSubmission';
  import { creationConversationTransport as transport } from './src/api/CreationConversationHttp';
  import { useMultiAngleResults } from './src/components/image-edit/useMultiAngleResults';
  import { buildMultiAnglePrompt } from './src/utils/MultiAngle';
  import { apiGenerateCreation } from './src/api/creation';
  import { showGlobalToast, useToastStore } from './src/stores/toastStore';

  const root = createRoot(document.querySelector('#root'));
  const scope = { ownerId: 'user', sessionKey: 'session' };
  window.draft = () => readCreationDraftFromMemory('dubbing', scope);
  window.clearDrafts = clearCreationDrafts;
  window.acceptDraft = () => acceptCreationDraftScope({ ownerId: scope.ownerId, fromKey: scope.sessionKey,
    toKey: scope.sessionKey, mediaType: 'dubbing', submittedRevision: window.draft().draftRevision });
  window.notice = () => useToastStore.getState().toast?.message;
  async function send(payload, sessionKey = scope.sessionKey) {
    const request = conversationSubmission(payload, { requestId: crypto.randomUUID(), sessionKey, submissions: {} });
    const input = await transport.prepareSubmission(request);
    window.receipt = await transport.submit({ ...request, input });
  }
  function Canvas({ initial }) {
    const [model, setModel] = useState(initial.model);
    const [expanded, setExpanded] = useState(false);
    const [draft, setDraft] = useState(initial);
    const [prompt, setPrompt] = useState(initial.prompt);
    const controls = useCanvasMediaControls('audio', model, setModel);
    const generate = async ({ nodeId, prompt, model, params }) => {
      const plan = planCanvasAudioGeneration([{ id: nodeId, type: 'audio', data: {} }], nodeId, prompt, model, params);
      window.receipt = await apiSubmitCanvasExecution('art', executionInput(plan, 'audio', 5, 2));
    };
    return <CanvasCreationPanel nodeType="audio" nodeId="audio" mediaControls={controls}
      audioDraft={draft} onAudioDraftChange={setDraft} prompt={prompt} onPromptChange={setPrompt}
      onGenerate={generate} expanded={expanded} onExpandedChange={setExpanded} />;
  }
  function Angle() {
    const { generate } = useMultiAngleResults('asset:image', { project_id: 'project' });
    return <button onClick={() => generate({ genType: 'image', prompt: buildMultiAnglePrompt(45, 15), count: 1 })
      .then(() => { window.receipt = true; })}>生成多机位</button>;
  }
  window.legacy = apiGenerateCreation;
  window.mount = async (kind, initial = {}) => {
    if (kind === 'angle') return root.render(<Angle />);
    if (kind === 'home') return root.render(<HomeVideoComposer ownerId={scope.ownerId} isLoggedIn apiConfigured
      onSubmit={({ payload, sessionKey }) => send(payload, sessionKey)} />);
    if (kind === 'canvas') return root.render(<Canvas initial={initial} />);
    if (kind === 'draft') await saveCreationDraft('dubbing', initial, scope);
    const prefill = kind === 'reedit' && buildConversationReeditPrefill({ type: 'audio', ...window.receipt.turn.input });
    root.render(<CreationScopedComposer key={kind} {...scope} genType="dubbing" submissionMode
      showToast={showGlobalToast} onGenerate={send} dubbingParamsExpanded
      prefillVersion={prefill ? 1 : 0} prefillData={prefill || null} />);
  };
`;

let browser;
const files = new Map();
after(async () => browser?.close());

async function start() {
  const { output } = await build({
    configFile: false, envFile: false, logLevel: 'error', define: { 'import.meta.env.VITE_API_BASE_URL': '""' },
    plugins: [react(), tailwind(), { name: 'dubbing-interaction',
      resolveId: id => id === entry ? id : null, load: id => id === entry ? source : null }],
    build: { write: false, target: 'esnext', minify: false, rollupOptions: { input: entry } },
  });
  for (const file of output) files.set('/' + file.fileName, file);
  files.set('/', { source: '<!doctype html><meta charset="utf-8"><div id="root" style="margin:240px auto;width:920px"></div>'
    + output.filter(file => file.fileName.endsWith('.css')).map(file => '<link rel="stylesheet" href="/' + file.fileName + '">').join('')
    + '<script type="module" src="/' + output.find(file => file.isEntry).fileName + '"></script>' });
  browser = await chromium.launch({ channel: 'chrome', headless: true });
}

export async function dubbingBrowser(t, kind, initial) {
  if (!browser) await start();
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  page.setDefaultTimeout(5000);
  const posts = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (url.origin !== 'https://dubbing.invalid') {
      errors.push('非隔离地址 ' + url.origin);
      return route.abort();
    }
    const file = files.get(path);
    if (file) return route.fulfill({ contentType: path === '/' ? 'text/html' : path.endsWith('.css') ? 'text/css' : 'application/javascript',
      body: file.code ?? file.source });
    if (request.method() === 'POST') {
      const body = request.postDataJSON();
      posts.push({ path, body });
      if (path === '/api/creation/images/generate') return route.fulfill({ json: { task_id: 'image-task' } });
      if (path === '/api/v1/creation/turns') return route.fulfill({ json: {
        requestId: body.requestId, session: { id: 'session', title: '配音', lastAcceptedAt: '2026-12-19T00:00:00Z' },
        turn: { id: 'turn', sessionId: 'session', requestId: body.requestId, sequence: 1,
          state: 'processing', mediaType: 'audio', input: body.input.segments
            ? { ...body.input, text: body.input.segments.map(part => part.text).join('') } : body.input, cards: [] },
      } });
      if (path === '/api/v1/canvases/art/executions') return route.fulfill({ json: {
        canvasId: 'art', executionId: 'execution', nodeId: 'audio', operation: body.operation, status: 'queued',
      } });
    }
    if (path === '/api/v1/audio/models' && url.searchParams.get('operation') === 'tts') return route.fulfill({ json: { items: models } });
    if (path === '/api/v1/providers/onelink/models') return route.fulfill({ json: { items: [], defaults: [] } });
    if (path === '/api/v1/audio/voices') return route.fulfill({ json: { items: [voice], nextCursor: null, total: 1 } });
    if (path === '/api/v1/audio/voices/' + voice.voiceRef) return route.fulfill({ json: voice });
    if (path.startsWith('/api/')) errors.push('未预期的请求 ' + request.method() + ' ' + path);
    return route.abort();
  });
  await page.goto('https://dubbing.invalid/');
  await page.evaluate(([kind, initial]) => window.mount(kind, initial), [kind, initial]);
  const button = name => page.getByRole('button', { name, exact: true });
  const editor = page.locator('.composer-surface__editor');
  const send = button('发送创作请求');
  const pickVoice = async () => {
    const dialog = page.getByRole('dialog', { name: '选择音色' });
    await dialog.getByText(voice.name, { exact: true }).click();
    await dialog.getByRole('button', { name: '确认' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.getByText(voice.name, { exact: true }).waitFor();
    assert.deepEqual(posts, []);
  };
  return { page, posts, editor, send, button, pickVoice };
}
