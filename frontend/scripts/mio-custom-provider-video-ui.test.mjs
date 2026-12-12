import assert from 'node:assert/strict';
import test from 'node:test';
import { flush, hookFixture } from './lib/workbench-hook-harness.mjs';
import { deferred, mockFetch, request } from './lib/mio-contract-harness.mjs';

const { apiGetWorkbenchVideoCapabilities, apiListWorkbenchAudioModels, submitVersionedVideo, workbenchErrorMessage }
  = await import('../src/api/creation.js');
const { apiCreateCanvasExecution } = await import('../src/api/canvas.js');
const { buildCanvasExecution } = await import('../src/components/canvas/CanvasExecutionParams.js');
const { selectWorkbenchModel } = await import('../src/components/creation/useWorkbenchModels.js');
const { distinguishProviderNames } = await import('../src/utils/ProviderModelOptions.js');
const parameters = await import('../src/utils/WorkbenchParameters.js');
const custom = 'custom:model:' + crypto.randomUUID();
const onelink = 'onelink:model:' + crypto.randomUUID();
const body = call => JSON.parse(call.options.body);
const capability = version => ({ available: true, modelRef: custom, capabilitiesVersion: version, modes: [] });
test.beforeEach(() => request.setAuthSession({ userId: crypto.randomUUID(), sessionId: crypto.randomUUID() }));

async function videoHook(t, read = apiGetWorkbenchVideoCapabilities) {
  let memo;
  const hook = await hookFixture('../../src/components/creation/useWorkbenchModels.js', 'useWorkbenchVideoCapabilities', {
    apiGetWorkbenchVideoCapabilities: read, getAuthRequestSignal: request.getAuthRequestSignal, workbenchErrorMessage,
    useMemo(compute, [modelRef]) {
      if (memo?.modelRef !== modelRef) memo = compute();
      return memo;
    },
  });
  t.after(hook.unmount);
  return hook;
}

test('自动和手动读取按最后一次请求归属显示能力、错误和加载中，忽略迟到的同型号回包', async t => {
  const reads = [];
  const hook = await videoHook(t, (ref, { signal }) => {
    const read = deferred();
    reads.push({ ref, signal, ...read });
    return read.promise; // 故意不理会取消信号，制造迟到回包。
  });
  const render = () => hook.render(custom);
  assert.equal(render().loading, true);
  await flush();
  const first = render().reload(custom);
  assert.equal(reads[0].signal.aborted, true);
  reads[0].resolve(capability('旧'));
  await flush();
  assert.equal(render().loading, true);
  assert.equal(render().capability, undefined);
  const cancelled = assert.rejects(first, { name: 'AbortError' });
  const latest = render().reload(custom);
  reads[2].resolve(capability('新'));
  assert.equal((await latest).capabilitiesVersion, '新');
  reads[1].reject(new Error('迟到错误'));
  await cancelled;
  assert.equal(render().capability.capabilitiesVersion, '新');
  assert.equal(render().loading, false);
  assert.equal(render().error, undefined);

  const obsolete = assert.rejects(render().reload(custom), { name: 'AbortError' });
  const unavailable = assert.rejects(render().reload(custom), { code: 'MODEL_DISABLED' });
  reads[4].resolve({ available: false, unavailableReason: 'MODEL_DISABLED' });
  await unavailable;
  reads[3].resolve(capability('旧'));
  await obsolete;
  assert.equal(render().error, '此模型在当前用途已停用');
  assert.equal(render().loading, false);
  assert.equal(render().capability, undefined);
});

test('切换后再选同型号或卸载，旧刷新回调和在途请求都无法写回或触发额外读取', async t => {
  const pending = deferred();
  const last = deferred();
  const calls = mockFetch([capability('第一次'), () => pending.promise, { ...capability('切换'), modelRef: onelink },
    capability('第二次'), () => last.promise]);
  const hook = await videoHook(t);
  const before = hook.render(custom);
  await flush();
  const oldRead = assert.rejects(before.reload(custom), { name: 'AbortError' });
  hook.render(onelink);
  await flush();
  assert.equal(hook.render(onelink).capability.modelRef, onelink);
  assert.equal(hook.render(custom).loading, true);
  await flush();
  await assert.rejects(before.reload(custom), { name: 'AbortError' });
  pending.resolve(Response.json(capability('迟到')));
  await oldRead;
  assert.equal(hook.render(custom).capability.capabilitiesVersion, '第二次');
  const current = hook.render(custom);
  const detached = assert.rejects(current.reload(custom), { name: 'AbortError' });
  hook.unmount();
  assert.equal(calls.at(-1).options.signal.aborted, true);
  last.reject(new Error('已卸载'));
  await detached;
  await assert.rejects(current.reload(custom), { name: 'AbortError' });
  assert.deepEqual(calls.map(call => call.url), [custom, custom, onelink, custom, custom].map(
    id => '/api/v1/compute/video-capabilities/' + encodeURIComponent(id)));
});

test('工作台能力过期只发一次视频 POST，过期后的刷新被替代时不反馈旧版本', async t => {
  const stale = deferred();
  const calls = mockFetch([capability('初始'), () => Response.json({ error: {
    code: 'VIDEO_CAPABILITIES_STALE', message: '旧版本',
  } }, { status: 409 }), () => stale.promise, capability('最新')]);
  const hook = await videoHook(t);
  const { reload } = hook.render(custom);
  await flush();
  const submit = assert.rejects(submitVersionedVideo({
    requestId: crypto.randomUUID(), modelRef: custom, expectedCapabilitiesVersion: '初始',
    parameters: { mode: 'text_to_video', prompt: '运镜' },
  }, { reload }), { name: 'AbortError' });
  await flush();
  await reload(custom);
  stale.resolve(Response.json(capability('落后')));
  await submit;
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['GET', 'POST', 'GET', 'GET']);
  assert.equal(hook.render(custom).capability.capabilitiesVersion, '最新');
});

const markup = {
  element: (type, props, ...children) => ({ type, props, children }), Fragment: 'fragment',
  Dropdown: 'dropdown', DropdownItem: 'item', ModelIcon: 'icon', FONT: 'test',
};

test('工作台与画布共用选择器，仅同名项显示服务商，按 modelRef 高亮和回传', async t => {
  const models = [
    { name: '同名', modelId: 'shared', modelRef: custom, providerName: '自定义卡', providerId: crypto.randomUUID() },
    { name: '同名', modelId: 'shared', modelRef: onelink, providerName: 'OneLinkAI' },
    { name: '独有', modelId: 'other', modelRef: 'custom:model:' + crypto.randomUUID(), providerName: '自定义卡' },
  ];
  const calls = mockFetch([{ items: models, defaultModelRef: onelink }]);
  const { items, defaultModelRef } = await apiListWorkbenchAudioModels('tts');
  assert.equal(calls[0].url, '/api/v1/audio/models?operation=tts');
  const selector = await hookFixture('../../src/components/creation/CreationModelSelector.jsx', 'ModelSelector', {
    ...markup, distinguishProviderNames,
  });
  const directory = { models: items, defaultModel: items.find(item => item.modelRef === defaultModelRef) };
  const canvas = await hookFixture('../../src/components/canvas/UseCanvasMediaControls.js', 'useCanvasMediaControls', {
    ...parameters, useMemo: compute => compute(), useCreationParamsState: () => ({}),
    useWorkbenchModelDirectory: () => directory, useWorkbenchVideoCapabilities: () => ({}),
  });
  t.after(selector.unmount);
  t.after(canvas.unmount);
  for (const choose of [
    ref => selectWorkbenchModel(directory, 'dubbing', ref),
    ref => canvas.render('audio', ref, undefined, true),
  ]) {
    let picked;
    const render = () => {
      const selected = choose(picked);
      return selector.render({ value: selected.modelRef ?? selected.requestModel, options: selected.options,
        onChange: ref => { picked = ref; } });
    };
    const tree = render();
    assert.equal(tree.props.trigger.props.title, '同名（OneLinkAI）');
    const options = tree.children[0].children[0].map(option => option.props);
    assert.deepEqual(options.map(option => [option.label, option.selected]), [
      ['同名（自定义卡）', false], ['同名（OneLinkAI）', true], ['独有', false],
    ]);
    options[0].onClick();
    assert.equal(picked, custom);
    assert.equal(render().props.trigger.props.title, '同名（自定义卡）');
  }
  assert.equal(canvas.render('audio', 'shared', undefined, true).requestModel, onelink);
});

test('画布参考主体按连线顺序保留唯一名称，重名避开已用序号，请求保留原始提示词', async () => {
  const long = '甲'.repeat(42) + 'AB';
  const labels = ['人物', ' 人物 ', '人物 2', long, long];
  const nodes = labels.map((label, i) => ({ type: 'image', id: 'image-' + i,
    data: { label, canvasNodeState: { currentResult: { assetId: crypto.randomUUID() } } } }));
  const target = { id: 'video', type: 'video', data: { videoSourceIds: nodes.map(node => node.id) } };
  const prompt = '  保持人物与原画一致  ';
  const execution = buildCanvasExecution(target, [...nodes].reverse(), {
    model: custom, prompt, params: { refMode: 'reference_subjects', duration: 6, ratio: '16:9' },
    capabilities: { capabilitiesVersion: 'v1', modes: [{ mode: 'reference_subjects', supported: true,
      parameters: { durations: [4, 6], referenceDurations: [6, 8] } }] },
  });
  const calls = mockFetch([{ executionId: crypto.randomUUID() }]);
  await apiCreateCanvasExecution(crypto.randomUUID(), { ...execution, baseRevision: 1, expectedOutputVersion: 1, nodeId: target.id });
  assert.equal(calls.length, 1);
  assert.equal(body(calls[0]).modelRef, custom);
  assert.deepEqual(body(calls[0]).parameters, {
    mode: 'reference_subjects', prompt, durationSeconds: 6,
    subjects: ['人物', '人物 3', '人物 2', long, '甲'.repeat(42) + ' 2'].map((name, index) => ({
      name, images: [nodes[index].data.canvasNodeState.currentResult],
    })),
  });
  assert.deepEqual(nodes.map(item => item.data.label), labels);
});
