import * as mediaFormats from '../src/utils/MediaInputFormats.js';
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { act, createElement, Fragment } from 'react';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { mountMedia } from './lib/media-dom.mjs';
import { deferred, mockFetch } from './lib/mio-contract-harness.mjs';
import { flush, hookFixture } from './lib/workbench-hook-harness.mjs';

const { apiGetSubjectImages } = await import('../src/api/subject.js');
const { apiListDramaShotCandidatesBatch, apiResolveDramaStoryboardChanges } = await import('../src/api/dramaStoryboard.js');
const { mapCandidateImages } = await import('../src/components/subject/SubjectImageMappers.js');
const { normalizeImageUrl } = await import('../src/utils/imageUrl.js');

const id = () => crypto.randomUUID();
const completedAt = '2026-12-14T22:32:13.123Z';
const createdAt = '2026-12-16T05:00:00.000Z';
const localTime = value => new Date(value).toLocaleString('zh-CN', { hour12: false });
const reference = (role = 'reference_image', name) => ({ assetId: id(), role, ...(name && { name }) });
const generation = (references = []) => ({
  modelRef: 'internal:model:secret', modelName: '镜头模型', ratio: '16:9', resolution: '2K', completedAt, references,
});
const candidate = snapshot => ({
  id: id(), assetId: id(), mediaType: 'image', source: 'generated', displayPrompt: '@阿木 走过桥',
  taskId: id(), outputIndex: 4259, createdAt, generation: snapshot,
});
const asset = ({ assetId }, name = assetId) => ({
  assetId, available: true, expiresIn: 600, originalUrl: '/' + name + '.png', thumbnailUrl: '/' + name + '.webp',
});
const resolved = (...assets) => ({ assets, materials: [] });
const signed = calls => calls.filter(call => call.url === '/api/v1/assets/resolve').map(({ options }) => {
  assert.equal(options.method, 'POST');
  return JSON.parse(options.body);
});
const expected = (dramaProjectId, items) => ({ dramaProjectId, assetIds: items.map(item => item.assetId), materialIds: [] });

test('主体、分镜批量和增量列表只签候选自身，保留完成时间与快照，缺失字段归一为 null', async () => {
  const items = [candidate(generation([reference('character', '阿木'), reference()])), candidate(null),
    { id: id(), assetId: id(), source: 'edited', mediaType: 'image' }];
  const list = { revision: 1, items };
  const shot = { id: id(), revision: 1, audioClips: [], dialogues: [], subjectIds: [], creationForm: { references: [] } };
  const metadata = { set: { id: id() }, shots: [shot] };
  for (const load of [
    async project => (await apiGetSubjectImages(project, id())).items,
    async project => (await apiListDramaShotCandidatesBatch(project, [shot.id]))[shot.id],
    async project => (await apiResolveDramaStoryboardChanges(project, id(), metadata, {
      targets: new Set([shot.id]), limit: 1,
    })).candidates[shot.id],
  ]) {
    const project = id();
    const calls = mockFetch([call => Response.json(call.url === '/api/v1/drama-shots/candidates/batch'
      ? { shots: { [shot.id]: list } } : list), resolved(...items.map(item => asset(item)))]);
    const rows = await load(project);
    assert.equal(calls.length, 2);
    assert.deepEqual(signed(calls), [expected(project, items)]);
    assert.deepEqual(rows[0].generation, items[0].generation);
    assert.equal(rows[0].createdAt, createdAt);
    assert.equal(rows[1].generation, null);
    if (rows[0].media_type) {
      assert.equal(rows[0].prompt, items[0].displayPrompt);
      assert.equal(rows[2].generation, null);
      assert.equal(rows[2].createdAt, null);
    }
  }
});

test('主体映射使用候选展示词、快照模型、比例、分辨率、生成模式和原图完成时间', () => {
  const snapshot = { ...generation([reference()]), generationMode: 'three_view' };
  const [image, empty, old] = mapCandidateImages([
    { ...candidate(snapshot), created_at: createdAt },
    { ...candidate({ ...generation(), modelName: '', ratio: null, resolution: null }), model: '错误回退' },
    { ...candidate(null), created_at: '旧时间', model: '错误回退', resolution: '错误分辨率' },
  ]);
  assert.equal(image.generation, snapshot);
  assert.equal(image.createdAt, completedAt);
  assert.deepEqual([image.prompt, image.model, image.ratio, image.resolution, image.generationMode, image.created_at],
    ['@阿木 走过桥', '镜头模型', '16:9', '2K', 'three_view', completedAt]);
  for (const item of [empty, old]) {
    assert.deepEqual([item.model, item.ratio, item.resolution, item.generationMode], [undefined, undefined, undefined, undefined]);
  }
  assert.equal(old.generation, null);
  assert.equal(old.created_at, '旧时间');
  for (const [source, detailSource] of [['project_upload', 'local-upload'], ['local-upload', 'local-upload'],
    ['library_selected', 'asset-library'], ['asset-library', 'asset-library']]) {
    const [row] = mapCandidateImages([{ source, createdAt }]);
    assert.equal(row.detailSource, detailSource);
    assert.equal(row.created_at, createdAt);
  }
});

test('Hook 无项目或参考图时不调用媒体 API，保序忽略缺图，切换前同步隐藏旧态并取消迟到请求', async () => {
  const requests = [];
  const hook = await hookFixture('../../src/hooks/useDramaSnapshotReferences.js', 'useDramaSnapshotReferences', {
    getDramaMedia(project, ids, options) {
      const response = deferred();
      requests.push({ project, ids, ...options, ...response });
      return response.promise;
    },
  });
  const project = id();
  const refs = [reference('character', '阿木'), reference(), reference('reference_image', '灯光')];
  for (const input of [undefined, null, {}, []]) assert.deepEqual(hook.render(project, input), []);
  assert.deepEqual(hook.render(null, refs), []);
  assert.equal(requests.length, 0);
  assert.deepEqual(hook.render(project, refs), []);
  const [first] = requests;
  assert.equal(first.project, project);
  assert.equal(first.reuse, true);
  assert.deepEqual(first.ids, refs.map(ref => ref.assetId));
  const a = asset(refs[0], 'a'), b = { ...asset(refs[2], 'b'), thumbnailUrl: null };
  first.resolve(new Map([[b.assetId, b], [a.assetId, a]]));
  await flush();
  assert.deepEqual(hook.render(project, refs), [
    { ...refs[0], url: '/a.webp', thumbnailUrl: '/a.webp', originalUrl: '/a.png' },
    { ...refs[2], url: '/b.png', thumbnailUrl: null, originalUrl: '/b.png' },
  ]);
  const other = [reference()];
  assert.deepEqual(hook.render(project, other), []);
  assert.equal(first.signal.aborted, true);
  assert.deepEqual(hook.render(project, refs), []);
  assert.equal(requests[1].signal.aborted, true);
  requests[2].resolve(new Map([[a.assetId, a]]));
  await flush();
  requests[1].resolve(new Map([[other[0].assetId, asset(other[0])]]));
  await flush();
  assert.equal(hook.render(project, refs)[0].name, '阿木');
  const nextProject = id();
  assert.deepEqual(hook.render(nextProject, refs), []);
  requests[3].reject(new Error('签发失败'));
  await flush();
  assert.deepEqual(hook.render(nextProject, refs), []);
  hook.render(project, other);
  hook.unmount();
  assert.equal(requests[4].signal.aborted, true);
  requests[4].resolve(new Map());
});

let server;
after(() => server?.close());

// 挂载实际弹窗与 Hook，保留请求层、会话缓存和 React 切图流程，仅模拟浏览器宿主和 HTTP 响应。
async function detailView(t, path) {
  server ??= await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
  const { default: Component } = await server.ssrLoadModule('/src/components/' + path + '.jsx');
  const dom = mountMedia(t);
  Object.assign(window, { setTimeout, clearTimeout });
  t.mock.method(globalThis, 'BroadcastChannel', class {});
  return { ...dom, show: props => dom.render(createElement(Component, props)) };
}

function assertPublicText(text, item) {
  assert.doesNotMatch(text, /modelRef|modelName|taskId|outputIndex|assetId|generationMode|completedAt|references|internal:model|4259|草稿/);
  for (const value of [item.taskId, item.assetId, ...item.generation.references.map(ref => ref.assetId)]) {
    assert.ok(!text.includes(value));
  }
}

test('主体列表不签历史图，打开详情才签，切换不混入其他参考图，重开复用同项目签名', async t => {
  const dom = await detailView(t, 'subject/SubjectImageList');
  const projectId = id();
  const ref = reference('reference_image', '旧光影');
  const item = candidate({ ...generation([ref]), generationMode: 'three_view' });
  const single = candidate({ ...generation(), modelName: '', ratio: null, resolution: null, generationMode: 'single' });
  const generatedImages = mapCandidateImages([{ ...item, image_url: '/first.png' }, { ...single, image_url: '/second.png' }]);
  generatedImages[0].refImages = generatedImages[1].refImages = [{ url: '/draft.png', title: '草稿' }];
  const props = { projectId, generatedImages };
  const calls = mockFetch([resolved(asset(ref, 'light'))]);
  const backgrounds = () => dom.all('div').filter(node => node.style.backgroundImage);
  const view = () => dom.show({ ...props, mediaDetailOpen: true });
  await dom.show(props);
  assert.equal(calls.length, 0);
  await view();
  assert.deepEqual(signed(calls), [expected(projectId, [ref])]);
  assert.match(dom.root.textContent, /提示词@阿木 走过桥参考图生成参数模型镜头模型画面比例16:9分辨率2K生成模式三视图/);
  assert.ok(dom.root.textContent.includes(localTime(completedAt)));
  assertPublicText(dom.root.textContent, item);
  assert.equal(backgrounds().find(node => node.getAttribute('title') === '旧光影').style.backgroundImage, 'url(/light.webp)');
  assert.ok(!backgrounds().some(node => node.style.backgroundImage.includes('draft')));
  await dom.fire(backgrounds().find(node => node.style.backgroundImage === 'url(/second.png)'), 'click');
  assert.match(dom.root.textContent, /生成模式单图/);
  assert.doesNotMatch(dom.root.textContent, /参考图|模型|画面比例|分辨率|三视图/);
  await dom.show(props);
  await view();
  assert.equal(calls.length, 1);
  assert.ok(backgrounds().some(node => node.getAttribute('title') === '旧光影'));
});

test('分镜快照按角色归类，名称不改变用途，宫格保留原始顺序', async () => {
  const refs = [reference('reference_image', '主体'), reference('character', '首帧'), reference('scene', '桥'), reference('prop', '伞')];
  const groups = await hookFixture('../../src/components/storyboard/StoryboardMediaDetailModal.jsx', 'collectReferenceGroups', {});
  const images = refs.map(ref => ({ ...ref, url: '/image/' + ref.assetId }));
  const result = groups.render(candidate(generation(refs)), {}, [], images);
  assert.deepEqual(result.subjects, images.slice(1));
  assert.deepEqual(result.references, images.slice(0, 1));
  assert.deepEqual(result.images, images);
});

test('分镜详情仅重签当前候选，名称作悬浮和替代文本，切图后旧参考立即消失，缺图不阻断详情', async t => {
  const dom = await detailView(t, 'storyboard/StoryboardMediaDetailModal');
  const projectId = id();
  const refs = [reference('reference_image', '蓝色光影'), reference('character', '阿木'), reference('scene', '缺图')];
  const other = reference('prop', '纸伞');
  const first = candidate(generation(refs));
  const second = candidate({ ...generation([other]), modelName: '', ratio: null, resolution: null });
  const wait = deferred();
  const calls = mockFetch([
    resolved({ ...asset(refs[1], 'person'), thumbnailUrl: null }, asset(refs[0], 'light'), { assetId: refs[2].assetId, available: false }),
    () => wait.promise,
    resolved({ assetId: refs[2].assetId, available: false }),
  ]);
  const candidates = [first, second].map(item => ({
    ...item, url: '/' + item.id, prompt: item.displayPrompt, media_type: 'image',
    model: '草稿模型', prompt_raw: '草稿词', refImages: [{ url: '/draft.png' }], params: { provider_params: { taskId: item.taskId } },
  }));
  const panel = () => dom.all('aside')[0].textContent;
  const titles = () => dom.all('div').map(node => node.getAttribute('title')).filter(Boolean);
  const select = index => dom.fire(dom.all('div').filter(node => node.getAttribute('aria-label') === '查看图片')[index], 'click');
  await dom.show({ shot: { id: id(), project_id: projectId }, media: candidates[0], candidates });
  assert.deepEqual(signed(calls), [expected(projectId, refs)]);
  assert.deepEqual(titles(), ['蓝色光影', '阿木']);
  assert.deepEqual(dom.all('img').filter(node => node.getAttribute('alt')).map(node => [node.getAttribute('alt'), node.src]),
    [['蓝色光影', '/light.webp'], ['阿木', '/person.png']]);
  assert.match(panel(), /@阿木 走过桥参考图生成参数模型镜头模型画面比例16:9分辨率2K/);
  assert.ok(panel().includes(localTime(completedAt)));
  assert.doesNotMatch(panel(), /生成模式/);
  assertPublicText(panel(), first);

  await select(1);
  assert.deepEqual(titles(), []);
  assert.doesNotMatch(panel(), /参考图|生成参数|模型|分辨率|比例|草稿/);
  assert.deepEqual(signed(calls), [expected(projectId, refs), expected(projectId, [other])]);
  await act(async () => { wait.resolve(Response.json(resolved(asset(other)))); });
  assert.deepEqual(titles(), ['纸伞']);
  await select(0);
  assert.equal(calls.length, 3);
  assert.deepEqual(signed(calls).at(-1), expected(projectId, [refs[2]]));
  assert.deepEqual(titles(), ['蓝色光影', '阿木']);
  assert.match(panel(), /镜头模型/);
});

test('分镜旧图、上传、选库、编辑和视频不展示假参数，空参数不增加分割线', async t => {
  const dom = await detailView(t, 'storyboard/StoryboardMediaDetailModal');
  const calls = mockFetch([]);
  await dom.show({ projectId: id(), shot: {}, media: {
    id: id(), assetId: id(), url: '/final.png', source: 'storyboard-existing',
    model: '草稿模型', params: { provider_params: { taskId: '内部任务' } },
  } });
  assert.doesNotMatch(dom.all('aside')[0].textContent, /草稿|生成参数|taskId|内部任务/);
  for (const [source, label, media_type = 'image'] of [
    ['generated', localTime(createdAt)], ['project_upload', '本地上传'], ['library_selected', '资产库'],
    ['edited', '编辑'], ['generated', localTime(createdAt), 'video'],
  ]) {
    const media = { ...candidate(null), source, media_type, url: '/old', duration: 5, model: '草稿模型', ratio: '4:3',
      refImages: [{ url: '/draft.png' }], metadata: { parameters: { provider_params: { taskId: '内部任务' } } } };
    await dom.show({ key: media.id, projectId: id(), shot: {}, media, visualMedia: false });
    const panel = dom.all('aside')[0];
    assert.ok(panel.textContent.includes(label));
    assert.doesNotMatch(panel.textContent, /草稿|生成参数|参考图|时长|taskId|内部任务|4:3/);
    assert.equal(dom.all('div').filter(node => panel.contains(node) && node.style.height === '1px').length, 1);
  }
  assert.equal(calls.length, 0);
});

test('通用弹窗兼容候选自带旧参考图和无效时间，分镜不展示主体模式，视频模式不重签', async t => {
  const dom = await detailView(t, 'MediaDetailModal');
  const calls = mockFetch([]);
  const projectId = id();
  const image = { id: id(), url: '/image.png', created_at: '时间未知', generation: null,
    refImages: [{ url: '/old-ref.png', title: '旧参考' }], model: '草稿模型' };
  await dom.show({ projectId, images: [image] });
  assert.ok(dom.all('div').some(node => node.getAttribute('title') === '旧参考' && node.style.backgroundImage === 'url(/old-ref.png)'));
  assert.match(dom.root.textContent, /AI 生成时间时间未知/);
  assert.doesNotMatch(dom.root.textContent, /生成参数|草稿/);
  await dom.show({ projectId, images: [image], generatedAt: createdAt });
  assert.ok(dom.root.textContent.includes(localTime(createdAt)));
  const snapshot = { ...generation(), generationMode: 'three_view' };
  await dom.show({ projectId, images: [{ ...image, generation: snapshot }], shotNumber: '镜头 01', generatedAt: createdAt });
  assert.match(dom.root.textContent, /模型镜头模型画面比例16:9分辨率2K/);
  assert.ok(dom.root.textContent.includes(localTime(completedAt)));
  assert.doesNotMatch(dom.root.textContent, /生成模式|三视图|参考图|草稿/);
  await dom.show({ projectId, images: [{ ...image, generation: generation([reference()]) }], mode: 'video' });
  assert.equal(calls.length, 0);
  assert.doesNotMatch(dom.root.textContent, /镜头模型|生成模式/);
});

function find(tree, name) {
  if (!tree?.props) return;
  if (tree.type === name || tree.type.name === name) return tree;
  return [tree.props.children].flat(Infinity).map(child => find(child, name)).find(Boolean);
}

test('生成面板和媒体列的旧入口只传当前候选，显式 null 和无快照的持久化条目都不借用草稿', async t => {
  const projectId = id();
  const draft = { prompt: '草稿词', model: '草稿模型', resolution: '草稿分辨率', ratio: '草稿比例', refImages: [{ url: '/草稿.png' }] };
  const model = { modelRef: draft.model, name: draft.model, image: { runnable: true, parameters: { allowedSizes: [draft.resolution] } } };
  const bindings = { ...mediaFormats, element: createElement, Fragment, normalizeImageUrl, MediaDetailModal: 'MediaDetailModal', ShotViewerModal: 'ShotViewerModal' };
  const panel = await hookFixture('../../src/components/storyboard/GenerateImagePanel.jsx', 'GenerateImagePanel', {
    ...bindings, ...await import('../src/utils/storyboardModelAdapter.js'), ...await import('../src/utils/referenceMediaAdapter.js'),
    useMemo: compute => compute(), useAvailableModels: () => ({ models: [model], defaultModel: model }),
    ...Object.fromEntries(['GenerationModelField', 'GenerationOptionFields', 'GenerationSubmitButton', 'ReferenceImageField',
      'ImgUploadCard', 'AssetPickerModal', 'ImageResultCard', 'ModelReadStatus'].map(name => [name, name])),
  });
  const column = await hookFixture('../../src/components/storyboard/MediaCol.jsx', 'MediaCol', bindings);
  t.after(() => { panel.unmount(); column.unmount(); });
  const generatedImages = [
    { ...candidate(null), url: '/old.png', prompt: null }, { id: id(), assetId: id(), url: '/historical.png' },
    { ...candidate(generation([reference()])), url: '/new.png', prompt: '@阿木 走过桥' },
  ];
  let history = [];
  const form = {
    projectId, generatedImages, formState: draft, projectRatio: '16:9', embedded: true, PanelPromptInput: 'prompt',
    onSetGeneratedImages: update => { history = update(history); }, onGenerate: async () => generatedImages[0],
  };
  await find(panel.render(form), 'GenerationSubmitButton').props.onClick();
  assert.deepEqual(history, [{ settled: false, ...generatedImages[0] }]);
  find(panel.render(form), 'ImageResultCard').props.onView();
  const media = { ...generatedImages[0], source: 'ai-generated' };
  const col = { projectId, shotMeta: draft, genRefImages: draft.refImages, generatedImages, media };
  column.render(col).props.children.find(node => node?.props?.onMouseEnter).props.onMouseEnter();
  find(column.render(col), 'MediaIconBtn').props.onClick({ stopPropagation() {} });
  for (const tree of [panel.render(form), column.render(col), column.render({ ...col, generatedImages: [] })]) {
    const { props } = find(tree, 'MediaDetailModal');
    assert.equal(props.projectId, projectId);
    assert.equal(props.generatedAt, undefined);
    assert.doesNotMatch(JSON.stringify(props.images), /草稿/);
    for (const [index, row] of props.images.entries()) {
      assert.equal(row.generation, generatedImages[index].generation ?? null);
      assert.equal(row.createdAt, generatedImages[index].createdAt ?? null);
      assert.equal(row.prompt, generatedImages[index].prompt);
    }
  }
  const video = { ...col, isVideo: true, media: { ...media, url: '/old.mp4' } };
  find(column.render(video), 'MediaIconBtn').props.onClick({ stopPropagation() {} });
  assert.doesNotMatch(JSON.stringify(find(column.render(video), 'ShotViewerModal').props.shot), /草稿/);
});
