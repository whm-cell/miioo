import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { transformWithOxc } from 'vite';
import { deferred, mockFetch, request } from './lib/mio-contract-harness.mjs';
import { flush, hookFixture } from './lib/workbench-hook-harness.mjs';
import { getProviderModelMessage } from '../src/utils/ProviderModelMessages.js';
import { getLanguageDisplayName, getLanguageFilterOptions, getVoiceFilterOptions } from '../src/components/creation/DubbingVoiceLanguage.js';
const voices = await import('../src/api/voices.js');
const modelRef = 'custom:model:voice-a';
const manual = { voiceRef: 'manual-ref', providerId: 'card-a', source: 'system', name: '手动声线', manual: true, favorite: false, generationAvailable: true };
const synced = { ...manual, voiceRef: 'synced-ref', name: '同步声线', manual: false };
const element = (type, props, ...children) => ({ type, props, children });
const raw = (await readFile(new URL('../src/components/creation/CreationDubbingVoiceModal.jsx', import.meta.url), 'utf8'))
  .replace(/^import[\s\S]*? from ['"][^'"]+['"];\n/gm, '').replace(/export (default )?/g, '');
const { code } = await transformWithOxc(raw, 'Voices.jsx', { jsx: { runtime: 'classic', pragma: 'element', pragmaFrag: 'Fragment' } });
function nodes(node) {
  if (Array.isArray(node)) return node.flatMap(nodes);
  return node && typeof node === 'object' ? [node, ...nodes(node.children)] : [];
}
function text(node) {
  if (Array.isArray(node)) return node.map(text).join('');
  return typeof node === 'string' ? node : node?.children ? text(node.children) : '';
}
function fixture({ model = modelRef, rows = [], jobs = [], create = async () => manual, refresh, remove, cursorHook, appendCreated = true } = {}) {
  const slots = [], effects = [], calls = [], items = [...rows];
  let position = 0, cursor;
  const props = { modelRef: model, providerId: model?.startsWith('custom:') ? manual.providerId : undefined };
  globalThis.fetch = async (url, options) => {
    const call = { url, method: options.method ?? 'GET', body: options.body ? JSON.parse(options.body) : undefined };
    calls.push(call);
    if (url === '/api/v1/providers/custom/voices') {
      const result = await create(call.body);
      if (result instanceof Response) return result;
      if (appendCreated) items.push(result);
      return Response.json(result);
    }
    if (url.endsWith('/refresh')) return refresh ? refresh(call.body) : Response.json({ status: 'connected', count: items.length, source: 'upstream' });
    if (call.method === 'DELETE') return remove ? remove() : new Response(null, { status: 204 });
    return Response.json({ items, nextCursor: null });
  };
  const env = {
    element, Fragment: 'Fragment', ...voices, getProviderModelMessage,
    getAuthSessionGeneration: request.getAuthSessionGeneration,
    useAssetSessionGeneration: () => request.getAuthSessionGeneration(),
    useCustomVoiceStore: select => select({ jobs, submit() {}, remove() {} }),
    useAssetCursor: cursorHook ?? ((read, options) => { cursor = { read, options }; return { items, loading: false }; }),
    useState(initial) {
      const index = position++;
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], next => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }];
    },
    useRef(value) { return slots[position++] ??= { current: value }; },
    useCallback(callback, deps) {
      const index = position++;
      const previous = slots[index];
      if (!previous || !deps.every((value, offset) => Object.is(value, previous.deps[offset]))) slots[index] = { deps, callback };
      return slots[index].callback;
    },
    useEffect(run, deps) {
      const index = position++;
      const previous = slots[index];
      if (previous && deps.every((value, offset) => Object.is(value, previous.deps[offset]))) return;
      effects.push(() => { previous?.cleanup?.(); slots[index] = { deps, cleanup: run() }; });
    },
    createPortal: node => node, document: { body: {} }, stopVoicePreview() {}, newVoiceIcon: 'icon',
    getLanguageDisplayName, getLanguageFilterOptions,
    ...Object.fromEntries(['Button', 'TextField', 'Select', 'Checkbox', 'DubbingVoiceCard', 'DubbingVoiceFilters', 'CreationNewVoiceModal', 'ConfirmDialog', 'CreationEmptyIconDubbing', 'ListLoading'].map(name => [name, name])),
  };
  const { AccountDubbingVoiceModal, DubbingVoiceModal } = new Function(...Object.keys(env), code + '\nreturn { AccountDubbingVoiceModal, DubbingVoiceModal };')(...Object.values(env));
  const h = {
    calls, items, props,
    render() {
      position = 0;
      const tree = AccountDubbingVoiceModal(props);
      while (effects.length) effects.shift()();
      return tree;
    },
    wrapper: value => DubbingVoiceModal({ open: true, ...value }),
    cursor: () => cursor,
    unmount() { slots.forEach(slot => slot?.cleanup?.()); },
    find(type, match = () => true) {
      const found = nodes(h.render()).find(node => node.type === type && match(node));
      assert.ok(found, `missing ${type}`);
      return found.props;
    },
    button: label => h.find('Button', node => text(node) === label),
    field: label => h.find('TextField', node => node.props['aria-label'] === label),
    tab(label) { h.find('button', node => node.props.role === 'tab' && text(node) === label).onClick(); },
  };
  return h;
}

test.beforeEach(() => request.setAuthSession({ userId: 'voice-owner', sessionId: 'voice-session' }));

test('音色列表与刷新透传modelRef，手动创建仅发送三个字段且删除仍走统一端点', async () => {
  const controller = new AbortController();
  const calls = mockFetch([{ items: [] }, {}, {}, manual, () => new Response(null, { status: 204 })]);
  await voices.apiListAudioVoices({ modelRef, source: 'system', search: '声线', favorite: false, limit: 30, cursor: 'opaque', signal: controller.signal });
  await voices.apiRefreshVoices({ modelRef, signal: controller.signal });
  await voices.apiRefreshVoices();
  assert.deepEqual(await voices.apiCreateCustomVoice({ modelRef, upstreamId: 'Voice-Cased', name: '手动声线', driver: 'discard', manual: false }, { signal: controller.signal }), manual);
  await voices.apiDeleteCustomVoice(manual.voiceRef);
  const query = new URL(calls[0].url, 'https://fixture').searchParams;
  assert.deepEqual(Object.fromEntries(query), { modelRef, source: 'system', search: '声线', favorite: 'false', limit: '30', cursor: 'opaque' });
  assert.deepEqual(calls.slice(1, 4).map(call => JSON.parse(call.options.body)), [{ modelRef }, {}, { modelRef, upstreamId: 'Voice-Cased', name: '手动声线' }]);
  assert.equal(calls[3].url, '/api/v1/providers/custom/voices');
  assert.equal(calls[3].options.credentials, 'include');
  assert.equal(calls[3].options.signal.aborted, false);
  assert.equal(calls[4].options.method, 'DELETE');
  assert.equal(calls[4].url, '/api/v1/audio/voices/manual-ref');
});

test('modelRef进入查询键与读取，切卡重建状态；custom隐藏克隆入口和OneLink本地pending', async t => {
  const h = fixture({ jobs: [{ id: 'pending-local', name: 'OneLink pending' }] });
  t.after(h.unmount);
  h.render();
  const firstKey = h.cursor().options.queryKey;
  await h.cursor().read({ cursor: 'before', signal: new AbortController().signal });
  assert.equal(new URL(h.calls[0].url, 'https://fixture').searchParams.get('modelRef'), modelRef);
  h.props.modelRef = 'custom:model:voice-b';
  h.render();
  assert.notEqual(h.cursor().options.queryKey, firstKey);
  await h.cursor().read({});
  assert.equal(new URL(h.calls[1].url, 'https://fixture').searchParams.get('modelRef'), h.props.modelRef);
  assert.notEqual(h.wrapper({ modelRef }).props.key, h.wrapper({ modelRef: h.props.modelRef }).props.key);
  h.tab('我的音色');
  assert.equal(nodes(h.render()).filter(node => node.type === 'DubbingVoiceCard').length, 0);
  assert.doesNotMatch(text(h.render()), /新建音色|创建音色|手动添加音色/);
  assert.equal(nodes(h.render()).some(node => node.type === 'CreationNewVoiceModal'), false);
});

test('手动创建单行表单去重提交，成功选择新voiceRef并本地重读，不追加上游刷新', async t => {
  const gate = deferred();
  const h = fixture({ rows: [synced], create: () => gate.promise });
  t.after(h.unmount);
  h.button('＋ 手动添加音色').onClick();
  assert.equal(nodes(h.render()).filter(node => node.type === 'TextField').length, 2);
  h.field('音色 ID').onChange({ target: { value: 'Voice-Cased' } });
  h.field('名称').onChange({ target: { value: '手动声线' } });
  const revision = h.cursor().options.revision;
  const add = h.button('添加').onClick;
  const saving = add();
  await add();
  assert.equal(h.button('添加').disabled, true);
  assert.equal(h.calls.length, 1);
  gate.resolve(manual);
  await saving;
  const card = h.find('DubbingVoiceCard', node => node.props.voice.id === manual.voiceRef);
  assert.equal(card.voice.manual, true);
  assert.equal(card.selected, true);
  assert.ok(h.cursor().options.revision > revision);
  assert.deepEqual(h.calls, [{ method: 'POST', url: '/api/v1/providers/custom/voices', body: { modelRef, upstreamId: 'Voice-Cased', name: '手动声线' } }]);
  assert.equal(h.find('DubbingVoiceCard', node => node.props.voice.id === synced.voiceRef).onDelete, undefined);
  card.onDelete(card.voice);
  assert.equal(h.calls.length, 1);
  await h.find('ConfirmDialog').onConfirm();
  assert.deepEqual(h.calls[1], { method: 'DELETE', url: '/api/v1/audio/voices/manual-ref', body: undefined });
  assert.equal(nodes(h.render()).some(node => node.props?.voice?.id === manual.voiceRef), false);
});

test('手动失败保留两个草稿字段；刷新错误显示简明中文且不清空旧列表', async t => {
  const h = fixture({ rows: [synced],
    create: async () => Response.json({ error: { code: 'MODEL_USAGE_UNSUPPORTED', message: 'opaque', requestId: 'fixture' } }, { status: 409 }),
    refresh: async () => Response.json({ error: { code: 'VOICE_UPSTREAM_REJECTED', message: 'opaque', requestId: 'fixture' } }, { status: 503 }),
  });
  t.after(h.unmount);
  h.button('＋ 手动添加音色').onClick();
  h.field('音色 ID').onChange({ target: { value: 'keep-ID' } });
  h.field('名称').onChange({ target: { value: '保留名称' } });
  await h.button('添加').onClick();
  assert.equal(h.field('音色 ID').value, 'keep-ID');
  assert.equal(h.field('名称').value, '保留名称');
  assert.match(text(h.render()), /模型不支持当前用途/);
  await h.button('刷新音色').onClick();
  assert.deepEqual(h.calls.at(-1).body, { modelRef });
  assert.match(text(h.render()), /音色请求被服务商拒绝/);
  assert.ok(h.find('DubbingVoiceCard', node => node.props.voice.id === synced.voiceRef));
});

test('OneLink仍保留空态和页脚克隆入口；自定义第三方来源仍可选用于TTS', t => {
  const h = fixture({ model: 'onelink:model:legacy' });
  t.after(h.unmount);
  h.tab('我的音色');
  assert.match(text(h.render()), /＋ 新建音色/);
  h.button('＋ 创建音色').onClick();
  assert.ok(h.find('CreationNewVoiceModal'));
  const custom = fixture({ rows: [{ ...synced, source: 'voice_generation' }] });
  t.after(custom.unmount);
  custom.tab('我的音色');
  const card = custom.find('DubbingVoiceCard');
  assert.equal(card.voice.unavailable, false);
  assert.equal(card.onDelete, undefined);
  card.onSelect(card.voice);
  assert.equal(custom.find('DubbingVoiceCard').selected, true);
});

test('主体聚合按每条音色区分手动、同步、OneLink 与本地克隆，不按标签授予删除资格', t => {
  const official = { voiceRef: 'official', name: '系统音色', source: 'system', generationAvailable: true };
  const clone = { ...official, voiceRef: 'clone', source: 'voice_cloning' };
  const generated = { ...official, voiceRef: 'generated', source: 'voice_generation' };
  const h = fixture({ model: null, rows: [manual, official], jobs: [{ id: 'pending', name: '本地克隆' }] });
  t.after(h.unmount);
  const card = id => h.find('DubbingVoiceCard', node => node.props.voice.id === id);
  assert.equal(typeof card(manual.voiceRef).onDelete, 'function');
  assert.equal(card(official.voiceRef).onDelete, undefined);
  h.items.splice(0, h.items.length, { ...synced, source: 'voice_cloning' }, clone, generated);
  h.tab('我的音色');
  assert.equal(card(synced.voiceRef).onDelete, undefined);
  for (const id of [clone.voiceRef, generated.voiceRef, 'pending']) assert.equal(typeof card(id).onDelete, 'function');
});

test('删除失败在确认弹窗显示原错误并保留选择，成功回执才通知父级移除音色', async t => {
  const deleted = [];
  const gate = deferred();
  const h = fixture({ rows: [manual], remove: () => h.calls.length === 1
    ? Response.json({ error: { code: 'VOICE_UNAVAILABLE', message: '删除音色暂时失败', requestId: 'fixture' } }, { status: 503 })
    : gate.promise });
  t.after(h.unmount);
  h.props.currentVoice = manual.voiceRef;
  h.props.onDeleted = id => deleted.push(id);
  const card = h.find('DubbingVoiceCard');
  card.onDelete(card.voice);
  await h.find('ConfirmDialog').onConfirm();
  assert.match(text(nodes(h.render()).find(node => node.type === 'ConfirmDialog')), /删除音色暂时失败/);
  assert.equal(h.find('DubbingVoiceCard').selected, true);
  const retry = h.find('ConfirmDialog').onConfirm();
  assert.equal(h.find('ConfirmDialog').busy, true);
  assert.deepEqual(deleted, []);
  gate.resolve(new Response(null, { status: 204 }));
  await retry;
  assert.deepEqual(deleted, [manual.voiceRef]);
  assert.equal(nodes(h.render()).some(node => node.type === 'DubbingVoiceCard' || node.type === 'ConfirmDialog'), false);
});

test('删除后刷新成功但分页重读失败，旧列表和迟到的收藏回执均不能恢复已删音色', async t => {
  const cursor = await hookFixture('../../src/components/assets/useAssetCursor.js', 'useAssetCursor', request);
  const h = fixture({ rows: [manual, synced], cursorHook: cursor.render });
  t.after(() => { h.unmount(); cursor.unmount(); });
  h.render();
  await new Promise(resolve => setTimeout(resolve, 0));
  h.render();
  await flush();
  const card = h.find('DubbingVoiceCard', node => node.props.voice.id === manual.voiceRef);
  const favorite = deferred(), list = deferred();
  const calls = mockFetch([() => favorite.promise, () => new Response(null, { status: 204 }), { status: 'connected' },
    () => list.promise, () => Response.json({ error: { message: '重读失败' } }, { status: 503 })]);
  const pending = card.onFavoriteToggle(card.voice);
  card.onDelete(card.voice);
  await h.find('ConfirmDialog').onConfirm();
  await h.button('刷新音色').onClick();
  const ids = () => nodes(h.render()).filter(node => node.type === 'DubbingVoiceCard').map(node => node.props.voice.id);
  assert.deepEqual(ids(), [synced.voiceRef]);
  await flush();
  list.resolve(Response.json({ error: { message: '重读失败' } }, { status: 503 }));
  await flush();
  assert.match(text(h.render()), /重读失败/);
  assert.deepEqual(ids(), [synced.voiceRef]);
  favorite.resolve(Response.json({ ...manual, favorite: true }));
  await pending;
  assert.deepEqual(ids(), [synced.voiceRef]);
  await flush();
  assert.deepEqual(ids(), [synced.voiceRef]);
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['PATCH', 'DELETE', 'POST', 'GET', 'GET']);
});


test('切卡卸载后手动添加迟到回执不选择旧音色或重读新卡', async () => {
  const gate = deferred();
  const h = fixture({ create: () => gate.promise });
  h.button('＋ 手动添加音色').onClick();
  h.field('音色 ID').onChange({ target: { value: 'old-card' } });
  h.field('名称').onChange({ target: { value: '旧卡草稿' } });
  const revision = h.cursor().options.revision;
  const saving = h.button('添加').onClick();
  h.unmount();
  gate.resolve(manual);
  await saving;
  h.render();
  assert.equal(h.cursor().options.revision, revision);
  assert.equal(h.field('音色 ID').value, 'old-card');
  assert.equal(h.field('名称').value, '旧卡草稿');
  assert.equal(h.calls.length, 1);
  assert.equal(nodes(h.render()).some(node => node.type === 'DubbingVoiceCard' && node.props.selected), false);
});


test('手动upsert返回第一页外的旧音色时仍可见选中可确认，重读去重并遵守筛选', async t => {
  const older = { ...manual, voiceRef: 'older-ref', createdAt: '2020-01-01T00:00:00.000Z' };
  const firstPage = Array.from({ length: 30 }, (_, index) => ({ ...synced, voiceRef: 'page-' + index }));
  const h = fixture({ rows: firstPage, create: async () => older, appendCreated: false });
  t.after(h.unmount);
  h.button('＋ 手动添加音色').onClick();
  h.field('音色 ID').onChange({ target: { value: 'existing-upstream' } });
  h.field('名称').onChange({ target: { value: older.name } });
  await h.button('添加').onClick();
  assert.equal(h.items.length, 30);
  assert.equal(h.items.some(voice => voice.voiceRef === older.voiceRef), false);
  const card = h.find('DubbingVoiceCard', node => node.props.voice.id === older.voiceRef);
  assert.equal(card.selected, true);
  assert.equal(card.voice.createdAt, older.createdAt);
  assert.equal(h.button('确认').disabled, false);
  const confirmed = [];
  h.props.onConfirm = (...args) => confirmed.push(args);
  await h.button('确认').onClick();
  assert.equal(confirmed[0][0], older.voiceRef);
  assert.equal(confirmed[0][4].createdAt, older.createdAt);
  h.items[0] = older;
  assert.equal(nodes(h.render()).filter(node => node.props?.voice?.id === older.voiceRef).length, 1);
  h.items[0] = firstPage[0];
  h.find('Checkbox', node => node.props['aria-label'] === '仅显示星标').onChange();
  assert.equal(nodes(h.render()).some(node => node.props?.voice?.id === older.voiceRef), false);
  h.find('Checkbox', node => node.props['aria-label'] === '仅显示星标').onChange();
  h.find('DubbingVoiceFilters').onChange('language', 'English');
  assert.equal(nodes(h.render()).some(node => node.props?.voice?.id === older.voiceRef), false);
  h.find('DubbingVoiceFilters').onChange('language', '不限');
  assert.ok(h.find('DubbingVoiceCard', node => node.props.voice.id === older.voiceRef));
  h.find('input', node => node.props['aria-label'] === '搜索音色库').onChange({ target: { value: 'unmatched' } });
  h.render();
  await new Promise(resolve => setTimeout(resolve, 220));
  assert.equal(nodes(h.render()).some(node => node.props?.voice?.id === older.voiceRef), false);
  const nextCard = fixture({ model: 'custom:model:other-card' });
  t.after(nextCard.unmount);
  assert.equal(nodes(nextCard.render()).some(node => node.props?.voice?.id === older.voiceRef), false);
  assert.equal(nextCard.button('确认').disabled, true);
  assert.equal(h.calls.some(call => call.url.endsWith('/refresh')), false);
});

test('筛选选项来自完整首屏元数据，跨页继续传原值并在筛选变化后丢弃旧游标', async t => {
  const model = 'onelink:model:tts';
  const voice = { source: 'system', voiceRef: 'shared', modelRefs: [model], generationAvailable: true, language: '中文' };
  const h = fixture({ model, rows: [voice] });
  t.after(h.unmount);
  const filterOptions = { languages: ['中文', 'zh-CN', 'English'], accents: ['广东'], genders: ['女'], ages: ['青年'] };
  const calls = mockFetch([{ items: [voice], filterOptions, nextCursor: 'opaque' }, { items: [] }, { items: [] }]);
  h.render();
  const key = h.cursor().options.queryKey;
  await h.cursor().read({});
  const filters = h.find('DubbingVoiceFilters');
  assert.deepEqual(filters.options.languages, getLanguageFilterOptions(filterOptions.languages));
  assert.deepEqual(filters.options.ageGroups, ['青年']);
  for (const [key, value] of Object.entries({ language: 'zh-CN', accent: '广东', gender: '女', ageGroup: '青年' })) filters.onChange(key, value);
  h.render();
  assert.notEqual(h.cursor().options.queryKey, key);
  await h.cursor().read({});
  await h.cursor().read({ cursor: 'next' });
  const query = i => Object.fromEntries(new URL(calls[i].url, 'https://fixture').searchParams);
  assert.deepEqual(query(0), { source: 'system', modelRef: model, limit: '100' });
  assert.deepEqual(query(1), { ...query(0), language: 'zh-CN', accent: '广东', gender: '女', age: '青年' });
  assert.deepEqual(query(2), { ...query(1), cursor: 'next' });
  const options = getLanguageFilterOptions(filterOptions.languages);
  assert.equal(new Set(options.map(item => item.label)).size, 3);
  assert.deepEqual(new Set(options.map(item => item.value)), new Set(filterOptions.languages));
});

test('未指定型号仍按同一引用选择，缺试听能确认，确认前下架不转交旧卡片', async t => {
  const voice = { source: 'system', name: '新闻女声', voiceRef: 'shared', generationAvailable: true,
    modelRefs: ['甲', '乙'], previewAssetId: null, previewUrl: null };
  const h = fixture({ model: null, rows: [voice, { ...voice, voiceRef: 'off', modelRefs: [] }] });
  t.after(h.unmount);
  const selected = [];
  h.props.onConfirm = (...args) => selected.push(args);
  const cards = nodes(h.render()).filter(node => node.type === 'DubbingVoiceCard');
  assert.equal(cards.length, 2);
  assert.equal(cards[1].props.voice.unavailable, true);
  cards[0].props.onSelect(cards[0].props.voice);
  const calls = mockFetch([{ ...voice, name: '最新名称' }, { ...voice, modelRefs: [] }]);
  await h.button('确认').onClick();
  assert.equal(selected[0][1], '最新名称');
  assert.deepEqual(selected[0][4].modelRefs, voice.modelRefs);
  await h.button('确认').onClick();
  assert.match(text(h.render()), /不可用/);
  assert.equal(selected.length, 1);
  assert.deepEqual(calls.map(call => call.url), Array(2).fill('/api/v1/audio/voices/shared'));
});

test('非星标筛选下收藏第二页音色不回到首屏，后续筛选结果不复用收藏时的资格', async t => {
  const cursor = await hookFixture('../../src/components/assets/useAssetCursor.js', 'useAssetCursor', request);
  const model = 'onelink:model:tts';
  const first = Array.from({ length: 30 }, (_, i) => ({ voiceRef: 'first-' + i, generationAvailable: true, modelRefs: [model] }));
  const extra = { voiceRef: 'next', generationAvailable: true, favorite: false, modelRefs: [model] };
  const h = fixture({ model, rows: first, cursorHook: cursor.render });
  t.after(() => { h.unmount(); cursor.unmount(); });
  const calls = mockFetch([{ items: first, nextCursor: 'cursor' }, { items: [extra], nextCursor: null },
    { ...extra, favorite: true }, { items: [{ ...extra, modelRefs: [] }], nextCursor: null }]);
  h.render();
  await flush();
  h.button('加载更多').onClick();
  await flush();
  const card = () => h.find('DubbingVoiceCard', node => node.props.voice.id === 'next');
  card().onSelect(card().voice);
  await card().onFavoriteToggle(card().voice);
  h.render();
  await flush();
  assert.equal(card().selected, true);
  assert.equal(card().favorited, true);
  assert.equal(h.button('确认').disabled, false);
  assert.equal(nodes(h.render()).filter(node => node.type === 'DubbingVoiceCard').length, 31);
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['GET', 'GET', 'PATCH']);
  h.find('DubbingVoiceFilters').onChange('gender', '女');
  h.render();
  await flush();
  assert.equal(card().voice.unavailable, true);
});

test('普通话的中英文别名显示一致，且与中文共存时保留原始筛选值', () => {
  const mandarin = '中文（普通话）';
  for (const value of ['Chinese (Mandarin)', mandarin, '中文-普通话', '中文普通话']) {
    assert.equal(getLanguageDisplayName(value), mandarin);
    assert.deepEqual(getLanguageFilterOptions([value]), [{ value, label: mandarin }]);
  }
  assert.deepEqual(getLanguageFilterOptions(['中文', mandarin]), [
    { value: '中文', label: '中文' },
    { value: mandarin, label: mandarin },
  ]);
});

test('官方目录翻至 592 条，中文筛选按原值查询，清空后重回第一页', async t => {
  const model = '乙';
  const cursor = await hookFixture('../../src/components/assets/useAssetCursor.js', 'useAssetCursor', request);
  const h = fixture({ model, cursorHook: cursor.render });
  t.after(() => { h.unmount(); cursor.unmount(); });
  const render = () => nodes(h.render());
  const find = (type, label) => h.find(type, node => !label || text(node) === label);
  const menu = await hookFixture('../../src/components/creation/DubbingVoiceFilters.jsx', 'DubbingVoiceFilters', {
    ...voices, element, Select: 'Select', getLanguageDisplayName, getVoiceFilterOptions,
  });
  t.after(() => menu.unmount());
  const catalog = { languages: ['Chinese (Mandarin)', 'Chinese (Cantonese)'], accents: [], genders: ['female', 'male'], ages: ['adult', 'young'] };
  const records = Array.from({ length: 592 }, (_, id) => ({
    voiceRef: String(id), name: '音色' + id, generationAvailable: true, modelRefs: ['甲', model],
    source: 'system', previewUrl: '/api/v1/audio/voices/' + id + '/preview',
  }));
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { pathname, searchParams } = new URL(url, 'http://local');
    const query = Object.fromEntries(searchParams);
    calls.push({ pathname, method: options.method ?? 'GET', query });
    const list = query.language ? records.slice(-1) : records;
    const offset = Number(query.cursor ?? 0);
    const end = offset + Number(query.limit);
    return Response.json({ items: list.slice(offset, end), total: list.length, nextCursor: end < list.length ? String(end) : null,
      filterOptions: offset === 0 ? catalog : undefined });
  });
  const hasCount = count => render().some(node => node.children?.includes('已加载 ' + count));
  const fields = () => nodes(menu.render(find('DubbingVoiceFilters'))).filter(node => node.type === 'Select').map(node => node.props);
  render();
  await flush();
  assert.ok(hasCount('100 / 592'));
  for (let index = 0; index < 5; index++) {
    await find('Button', '加载更多').onClick();
    await flush();
  }
  assert.equal(calls.length, 6);
  assert.ok(hasCount('592 / 592'));
  const cards = render().filter(node => node.type === 'DubbingVoiceCard').map(node => node.props.voice);
  assert.deepEqual(cards.map(item => item.id), records.map(item => item.voiceRef));
  assert.equal(cards.at(-1).previewUrl, records.at(-1).previewUrl);
  assert.equal(cards.at(-1).unavailable, false);
  assert.equal(render().some(node => node.children?.includes('加载更多')), false);
  const [language, , gender, age] = fields();
  for (const [field, label] of [[language, '中文（粤语）'], [gender, '女'], [age, '中年']]) {
    field.onChange(field.options.find(item => item.label === label).value);
  }
  render();
  await flush();
  assert.deepEqual(calls.at(-1).query, { ...calls[0].query, language: 'Chinese (Cantonese)', gender: 'female', age: 'adult' });
  assert.ok(hasCount('1 / 1'));
  assert.deepEqual(fields().map(item => item.displayValue), ['中文（粤语）', '不限', '女', '中年']);
  for (const field of fields()) field.onChange(field.options[0]);
  render();
  await flush();
  assert.ok(hasCount('100 / 592'));
  assert.deepEqual(calls.at(-1).query, calls[0].query);
  await find('Button', '刷新音色').onClick();
  render();
  await flush();
  assert.equal(calls.length, 9);
  assert.ok(calls.every(call => call.pathname === '/api/v1/audio/voices' && call.method === 'GET'));
});
