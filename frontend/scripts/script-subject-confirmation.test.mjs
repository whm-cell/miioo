import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { hookFixture, flush } from './lib/workbench-hook-harness.mjs';
import * as outlineState from '../src/utils/scriptOutlineState.js';
import { rememberScriptView, restoreScriptView } from '../src/utils/ScriptViewPreference.js';

function storage() {
  const data = new Map();
  return {
    getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)),
    removeItem: key => data.delete(key), key: index => [...data.keys()][index], get length() { return data.size; },
  };
}

// 在独立 Node 测试进程中装载真实接口、请求层和写入日志，只替换浏览器存储和 HTTP 对端。
globalThis.window = Object.assign(new EventTarget(), { localStorage: storage(), sessionStorage: storage(), setTimeout, clearTimeout });
for (const key of ['localStorage', 'sessionStorage']) Object.defineProperty(globalThis, key, { value: window[key], configurable: true });
const server = await createTestViteServer({
  configFile: false, server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true },
});
after(() => server.close());
const api = await server.ssrLoadModule('/src/api/subject.js');
const auth = await server.ssrLoadModule('/src/api/request.js');

function project(t) {
  const id = crypto.randomUUID();
  auth.setAuthSession({ userId: id, sessionId: id });
  const data = {
    scriptDesign: { storySynopsis: '远航' },
    subjects: [{ kind: 'character', name: '船长', displayRole: '主角', description: '领航' }],
    items: [{ itemId: 'a', title: '起航', summary: '离港', text: '出发。' }],
  };
  const structure = { revision: 7, publishedRevision: 7, data, publishedData: structuredClone(data) };
  const workspace = { revision: 7, stage: 'published', text: '正文', structure };
  const episodes = [{ id: 'formal', episodeNumber: 1, status: 'extracted' }];
  const root = '/api/v1/drama-projects/' + id;
  const calls = [];
  const fixture = { id, workspace, episodes, calls, writes: () => calls.filter(call => call.body) };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = url.startsWith(root) ? url.slice(root.length) : url;
    const body = options.body && JSON.parse(options.body);
    calls.push({ path, body, method: options.method });
    if (path === '/script' || path === '/api/v1/drama-projects/other/script') return Response.json(workspace);
    if (path === '/episodes') return Response.json({ items: episodes });
    if (path === '/api/v1/providers/onelink/models?category=chat') {
      return Response.json({ items: [{ modelRef: 'chat', runnable: true }], defaults: { chat: { effective: true, modelRef: 'chat' } } });
    }
    if (path === '/script/structure' && !body) return Response.json(structure);
    if (path === '/script/reopen') {
      workspace.stage = 'dialogue';
      structure.revision = ++workspace.revision;
      // 解锁回执没有结构行，后续 GET 才携带新的结构修订号。
      return Response.json({ stage: workspace.stage, revision: workspace.revision, text: workspace.text });
    }
    if (path === '/script/structure/publish') {
      if (workspace.stage !== 'structured') return Response.json({ code: 'STRUCTURE_REQUIRED' }, { status: 409 });
      workspace.stage = 'published';
      structure.publishedRevision = structure.revision = ++workspace.revision;
      structure.publishedData = structuredClone(data);
      return Response.json(workspace);
    }
    if (fixture.loseResponse) {
      fixture.loseResponse = false;
      throw new TypeError('模拟断网');
    }
    if (path === '/script/structure' && options.method === 'PATCH') {
      if (fixture.rejectPatch) return Response.json({ code: 'INVALID_INPUT', message: '请修正分集正文' }, { status: 400 });
      workspace.stage = 'structured';
      structure.revision = ++workspace.revision;
      const operation = body.operations[0];
      if (operation.op === 'add') data.items.splice(operation.index, 0, operation.item);
      else Object.assign(data.items[0], operation.changes);
      return Response.json({ ...workspace, structure: data });
    }
    if (['/script/structure/resplit', '/script/structure/items/a/regenerate', '/script/extract-subjects'].includes(path)) {
      return Response.json({ id: 'task', state: 'succeeded' });
    }
    throw Error('意外请求 ' + path);
  });
  return fixture;
}

const patch = {
  expected_revision: 7,
  operations: [{ type: 'replace_field', target: 'episode_plots', item_id: 'a', field: 'content', value: '新正文' }],
};

test('返回对话但内容未改，保留完整快照，用当前工作区版本和正式分集抽取', async t => {
  const p = project(t);
  await api.apiReopenScriptDialogue(p.id, { expected_draft_revision: 7 });
  const structure = api.normalizeScriptStructure(await api.apiGetScriptStructure(p.id));
  assert.equal(structure.publishedRevision, 7);
  assert.equal(structure.revision, 8);
  assert.deepEqual(structure.publishedData, p.workspace.structure.publishedData);
  assert.equal(outlineState.hasUnpublishedStructureChanges(structure), false);
  const response = await api.apiPublishScriptStructure(p.id, { expected_revision: 8 });
  assert.equal(response.stage, 'dialogue');
  assert.equal(response.publishSkipped, true);
  await api.apiExtractSubjectsByEpisodes(p.id);
  assert.deepEqual(p.writes().map(call => call.path), ['/script/reopen', '/script/extract-subjects']);
  assert.equal(p.writes()[1].body.sourceRevision, 8);
  assert.deepEqual(p.writes()[1].body.episodeIds, ['formal']);
});

for (const [path, write] of [
  ['/script/structure', id => api.apiPatchScriptStructure(id, patch)],
  ['/script/structure/resplit', id => api.apiResplitScriptStructure(id, { episode_count: 2 })],
  ['/script/structure/items/a/regenerate', id => api.apiRegenerateScriptEpisode(id, 'a')],
]) {
  test(path + ' 仅首次写入前解锁，丢失响应后原样重放冻结请求', async t => {
    const p = project(t);
    p.loseResponse = true;
    await assert.rejects(write(p.id), /模拟断网/);
    p.workspace.stage = 'published';
    p.workspace.revision = 12;
    await write(p.id);
    const writes = p.writes();
    assert.deepEqual(writes.map(call => call.path), ['/script/reopen', path, path]);
    assert.equal(writes[0].body.baseRevision, 7);
    assert.equal(writes[1].body.baseRevision, 8);
    assert.ok(writes[1].body.requestId);
    assert.deepEqual(writes[1].body, writes[2].body);
    assert.equal(p.calls.filter(call => call.path === '/script').length, 1);
  });
}

test('旧结构版本不解锁，已在对话阶段保存直接使用当前工作区版本', async t => {
  const p = project(t);
  await assert.rejects(api.apiPatchScriptStructure(p.id, { ...patch, expected_revision: 5 }), { status: 409 });
  assert.equal(p.writes().length, 0);
  p.workspace.stage = 'dialogue';
  p.workspace.revision = 9;
  await api.apiPatchScriptStructure(p.id, patch);
  assert.deepEqual(p.writes().map(call => call.path), ['/script/structure']);
  assert.equal(p.writes()[0].body.baseRevision, 9);
});

const element = (type, props, ...children) => ({ type, props: { ...props, children } });
const components = names => Object.fromEntries(names.split(' ').map(name => [name, name]));
function nodes(root) {
  if (!root?.props) return [];
  return [root, ...root.props.children.flatMap(nodes)];
}

async function scriptPage(t, p, extra = {}) {
  const fixture = await hookFixture('../../src/pages/ScriptPage.jsx', 'ScriptPage', {
    element, ...components('Fragment ScriptEmptyState ScriptMessageArea InputCard ScriptOutlineWorkspace ScriptOutlineLoading ScriptModifyConfirmModal Button'),
    ...api, ...outlineState, rememberScriptView, restoreScriptView,
    getAuthSessionGeneration: auth.getAuthSessionGeneration, resumeScriptDialogue: () => null,
    showGlobalToast: message => assert.fail(message), ...extra,
  });
  t.after(fixture.unmount);
  const props = {
    projectId: p.id, episodes: p.episodes,
    phase: 'view', hasStarted: true, scriptContent: '正文',
    onPhaseChange() {}, onHasStartedChange() {}, onScriptContentChange() {},
    onGoToSubject: t.mock.fn(),
  };
  const render = updates => nodes(fixture.render(Object.assign(props, updates)));
  const find = name => render().find(node => node.type === name)?.props;
  const button = label => render().find(node => node.type === 'Button' && node.props.children.includes(label))?.props;
  const modify = async () => {
    button('修改剧本').onClick();
    assert.equal(find('ScriptModifyConfirmModal').open, true);
    await find('ScriptModifyConfirmModal').onConfirm();
    assert.equal(find('ScriptModifyConfirmModal').open, false);
  };
  render();
  await flush();
  return { render, button, find, modify, props };
}

test('确认修改、未改取消均零请求，锁定时隐藏分集操作', async t => {
  const p = project(t);
  const page = await scriptPage(t, p);
  assert.ok(page.button('下载剧本'));
  assert.equal(page.find('ScriptOutlineWorkspace').hideEpisodeActions, true);
  p.calls.length = 0;
  await page.modify();
  assert.equal(page.find('ScriptOutlineWorkspace').hideEpisodeActions, false);
  assert.equal(page.button('重新提取主体').variant, 'accent');
  assert.equal(page.button('取消修改').variant, 'secondary');
  page.button('取消修改').onClick();
  assert.ok(page.button('修改剧本'));
  assert.equal(page.find('ScriptOutlineWorkspace').hideEpisodeActions, true);
  assert.deepEqual(p.calls, []);
});

test('未改直接重抽跳过发布，提取中禁用操作，结束只补读一次并重新锁定', async t => {
  const p = project(t);
  const page = await scriptPage(t, p);
  await page.modify();
  page.button('重新提取主体').onClick();
  assert.equal(page.props.onGoToSubject.mock.callCount(), 1);
  const result = await api.apiPublishScriptStructure(p.id, { expected_revision: 7 });
  assert.equal(result.stage, 'published');
  await api.apiExtractSubjectsByEpisodes(p.id);
  assert.deepEqual(p.writes().map(call => call.path), ['/script/extract-subjects']);
  page.render({ isExtractingSubjects: true });
  assert.equal(page.button('主体提取中…').disabled, true);
  assert.equal(page.find('ScriptOutlineWorkspace').hideEpisodeActions, true);
  p.calls.length = 0;
  page.render({ isExtractingSubjects: false });
  await flush();
  assert.ok(page.button('下载剧本'));
  assert.ok(page.button('修改剧本'));
  assert.deepEqual(p.calls.map(call => call.path), ['/script']);
});

test('保存分集懒解锁，刷新后仍显示已修改，直接重抽并发布新结构', async t => {
  const p = project(t);
  const page = await scriptPage(t, p);
  await page.modify();
  assert.equal(p.writes().length, 0);
  await page.find('ScriptOutlineWorkspace').onPatchStructure(patch);
  assert.deepEqual(p.writes().map(call => call.path), ['/script/reopen', '/script/structure']);
  for (const current of [page, await scriptPage(t, p)]) {
    assert.ok(current.render().some(node => node.props.children.includes('剧本已修改')));
    assert.ok(current.button('重新提取主体'));
    assert.equal(current.button('取消修改'), undefined);
    assert.equal(current.find('ScriptOutlineWorkspace').data.episodes[0].content, '新正文');
  }
  page.button('重新提取主体').onClick();
  assert.equal(page.find('ScriptModifyConfirmModal').open, false);
  assert.equal(page.props.onGoToSubject.mock.callCount(), 1);
  const result = await api.apiPublishScriptStructure(p.id, { expected_revision: 9 });
  assert.equal(result.stage, 'published');
  assert.equal(p.writes().at(-1).path, '/script/structure/publish');
  page.render({ isExtractingSubjects: true });
  page.render({ isExtractingSubjects: false });
  await flush();
  assert.ok(page.button('修改剧本'));
  assert.equal(page.find('ScriptOutlineWorkspace').data.publishedRevision, 10);
});

test('解锁后保存被拒，保留编辑态，修正内容能用解锁后的新版本保存', async t => {
  const p = project(t);
  const page = await scriptPage(t, p);
  await page.modify();
  t.mock.method(console, 'error', () => {});
  p.rejectPatch = true;
  await page.find('ScriptOutlineWorkspace').onPatchStructure(patch);
  const editor = page.find('ScriptOutlineWorkspace');
  assert.ok(editor.episodeActionError);
  assert.equal(editor.data.revision, 8);
  assert.ok(page.button('取消修改'));
  p.rejectPatch = false;
  await editor.onPatchStructure({
    expected_revision: editor.data.revision,
    operations: [{ ...patch.operations[0], value: '修正后的正文' }],
  });
  assert.deepEqual(p.writes().map(call => call.path), ['/script/reopen', '/script/structure', '/script/structure']);
  assert.equal(page.find('ScriptOutlineWorkspace').data.episodes[0].content, '修正后的正文');
  assert.ok(page.render().some(node => node.props.children.includes('剧本已修改')));
});

test('新增分集被拒时撤掉临时项，重试成功后仅保留服务端分集', async t => {
  const p = project(t);
  const page = await scriptPage(t, p);
  await page.modify();
  t.mock.method(console, 'error', () => {});
  const outline = () => page.find('ScriptOutlineWorkspace');
  p.rejectPatch = true;
  const temp = outline().onAddEpisode();
  assert.equal(outline().data.episodes.at(-1).id, temp);
  await flush();
  assert.deepEqual(outline().data.episodes.map(item => item.id), ['a']);
  assert.equal(outline().data.revision, 8);
  p.rejectPatch = false;
  outline().onAddEpisode();
  await flush();
  const id = p.writes().at(-1).body.operations[0].item.itemId;
  assert.deepEqual(outline().data.episodes.map(item => item.id), ['a', id]);
  assert.deepEqual(p.writes().map(call => call.path), ['/script/reopen', '/script/structure', '/script/structure']);
  assert.ok(page.render().some(node => node.props.children.includes('剧本已修改')));
});

test('从对话原样回到编排，重新提取不发送发布请求', async t => {
  const p = project(t);
  const page = await scriptPage(t, p);
  await page.button('返回对话').onClick();
  page.find('ScriptMessageArea').onBackToOutline();
  await page.modify();
  page.button('重新提取主体').onClick();
  assert.equal(page.props.onGoToSubject.mock.callCount(), 1);
  const { revision } = page.find('ScriptOutlineWorkspace').data;
  assert.equal(revision, 8);
  assert.equal((await api.apiPublishScriptStructure(p.id, { expected_revision: revision })).publishSkipped, true);
  await api.apiExtractSubjectsByEpisodes(p.id);
  assert.deepEqual(p.writes().map(call => call.path), ['/script/reopen', '/script/extract-subjects']);
});

test('对话修改单集后回到编排只能返回确认，不发布也不重复解锁', async t => {
  const p = project(t);
  const page = await scriptPage(t, p, {
    prepareScriptChat: async () => {},
    apiChatScriptWorkspaceStream: async (_id, _params, { onChunk }) => {
      p.workspace.structure.data.items[0].text = '改过的正文';
      p.workspace.structure.revision = ++p.workspace.revision;
      onChunk('改过的正文');
    },
  });
  await page.button('返回对话').onClick();
  await page.find('InputCard').onSend('改第一集');
  page.find('ScriptMessageArea').onBackToOutline();
  assert.equal(page.button('重新提取主体'), undefined);
  assert.ok(page.render().some(node => node.props.children.includes('剧本已修改')));
  await page.button('返回对话确认').onClick();
  assert.ok(page.find('ScriptMessageArea'));
  assert.equal(page.props.onGoToSubject.mock.callCount(), 0);
  assert.deepEqual(p.writes().map(call => call.path), ['/script/reopen']);
});

test('主体非空时保留网格、在标签下显示一条真实错误并可重试，空列表保持全屏失败态', async t => {
  const page = await hookFixture('../../src/pages/SubjectPage.jsx', 'SubjectPage', {
    element, useEffect() {}, getSubjectGenerationScope: () => ({}),
    ...components('SubjectWorkspace SubjectEmptyIcons SubjectEditorSlot BatchGenerateModal SubjectExtractionError'),
  });
  const workspace = await hookFixture('../../src/components/subject/SubjectWorkspace.jsx', 'SubjectWorkspace', {
    element, SUBJECT_TABS: [{ key: 'char', label: '角色' }], ...components('SubjectToolbar SubjectTabs SubjectGridViewport Button'),
  });
  const props = { chars: [{ id: 'old' }], extractError: '当前模型不可用', onRetryExtractSubjects: t.mock.fn() };
  const view = page.render(props);
  assert.equal(view.type, 'SubjectWorkspace');
  const tree = workspace.render(view.props);
  const children = tree.props.children;
  const alerts = nodes(tree).filter(node => node.props.role === 'alert');
  assert.equal(alerts.length, 1);
  assert.equal(children.indexOf(alerts[0]), children.findIndex(node => node?.type === 'SubjectTabs') + 1);
  assert.ok(nodes(alerts[0]).some(node => node.props.children.includes(props.extractError)));
  assert.deepEqual(children.find(node => node?.type === 'SubjectGridViewport').props.gridProps.chars, props.chars);
  const buttons = nodes(alerts[0]).filter(node => node.type === 'Button');
  assert.equal(buttons.length, 1);
  assert.deepEqual(buttons[0].props.children, ['重试提取']);
  await buttons[0].props.onClick();
  assert.equal(props.onRetryExtractSubjects.mock.callCount(), 1);
  assert.equal(page.render({ ...props, chars: [] }).type, 'SubjectExtractionError');
});

test('已发布且未改动的工作区不把草稿分集写回正式列表，切换项目丢弃临时编辑状态', async t => {
  const p = project(t);
  const page = await scriptPage(t, p);
  const updated = t.mock.fn();
  page.render({ onEpisodesChange: updated });
  assert.equal(updated.mock.callCount(), 0);
  await page.modify();
  page.render({ projectId: 'other' });
  await flush();
  assert.equal(page.button('取消修改'), undefined);
  assert.ok(page.button('修改剧本'));
});

test('对话已改而未确认时，从其他入口重试也不发发布请求', async t => {
  const p = project(t);
  p.workspace.stage = 'dialogue';
  p.workspace.structure.data.items[0].text = '对话改稿';
  await assert.rejects(api.apiPublishScriptStructure(p.id, { expected_revision: 7 }), /返回对话确认/);
  assert.deepEqual(p.writes(), []);
});

test('分镜导入工作区保留原文件下载和下一步入口，不进入分集编辑', async t => {
  const p = project(t);
  p.workspace.sources = [{ kind: 'xlsx_import', assetId: 'xlsx', filename: '分镜.xlsx' }];
  const page = await scriptPage(t, p);
  const outline = page.find('ScriptOutlineWorkspace');
  assert.equal(outline.outlineType, 'storyboard');
  assert.equal(outline.storyboardFileName, '分镜.xlsx');
  assert.equal(typeof outline.onDownloadStoryboard, 'function');
  assert.equal(page.button('修改剧本'), undefined);
  assert.equal(page.button('重新提取主体'), undefined);
  page.button('下一步：生成主体').onClick();
  assert.equal(page.props.onGoToSubject.mock.callCount(), 1);
  assert.deepEqual(p.writes(), []);
});
