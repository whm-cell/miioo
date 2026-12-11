import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { transformWithOxc } from 'vite';
import { getCanvasTextModels, getCanvasTextModelValue } from '../src/components/canvas/CanvasTextModels.js';
import { groupProviderModelOptions } from '../src/utils/ProviderModelOptions.js';

const inputs = [
  { modelRef: 'first', name: '文本一', modelId: 'legacy-id', runnable: true },
  { modelRef: 'preferred', name: '旧本地偏好', runnable: true, preferences: [{ usage: 'chat', isDefault: true, enabled: true }] },
  { modelRef: 'default', name: '目录默认文本', runnable: true },
  { modelRef: 'disabled', runnable: false, preferences: [{ usage: 'chat', isDefault: true, enabled: false }] },
  { modelId: 'unavailable', runnable: true },
];

test('画布文本只选当前聊天目录的默认或有效手选，历史模型 ID 仍可匹配', () => {
  const models = getCanvasTextModels(inputs);
  assert.deepEqual(models.map(m => m.value), ['first', 'preferred', 'default']);
  assert.equal(getCanvasTextModelValue(models, '', 'default'), 'default');
  assert.equal(getCanvasTextModelValue(models, 'legacy-id', 'default'), 'first');
  assert.equal(getCanvasTextModelValue(models, 'removed', 'default'), 'default');
  assert.equal(getCanvasTextModelValue(models, '', 'disabled'), '');
  assert.equal(getCanvasTextModelValue(models, undefined), '');
  assert.equal(getCanvasTextModelValue([], '', 'default'), '');
});

const oneLinkText = { ...inputs[0], providerId: 'onelink-card', providerName: 'OneLinkAI', providerKind: 'onelink' };
const customText = { ...oneLinkText, modelRef: 'custom:model:efc4bd47-3611-41bf-af02-7ea53e3f30c4',
  providerId: 'custom-card', providerName: '自定义文本', providerKind: 'custom' };

test('画布历史裸 ID 只归属 OneLink，手选自定义模型提交自己的引用', () => {
  const models = getCanvasTextModels([customText, oneLinkText]);
  assert.equal(getCanvasTextModelValue(models, oneLinkText.modelId), oneLinkText.modelRef);
  assert.equal(getCanvasTextModelValue(models, customText.modelRef), customText.modelRef);
  assert.equal(getCanvasTextModelValue(models.slice(0, 1), oneLinkText.modelId), '');
});

const element = (type, props, ...children) => ({ type, props, children });
const state = {
  element, Fragment: 'fragment', useState: value => [value, () => {}], useRef: current => ({ current }), useEffect: () => {},
};

async function compile(name, imports) {
  const source = (await readFile(new URL(`../src/components/canvas/${name}.jsx`, import.meta.url), 'utf8'))
    .replace(/^import .*\n/gm, '').replace('export default function ', 'function ');
  const { code } = await transformWithOxc(source, `${name}.jsx`, { jsx: { runtime: 'classic', pragma: 'element', pragmaFrag: 'Fragment' } });
  const scope = { ...state, ...imports };
  return new Function(...Object.keys(scope), `${code}\nreturn ${name};`)(...Object.values(scope));
}

function find(node, type) {
  if (Array.isArray(node)) return node.map(child => find(child, type)).find(Boolean);
  return node?.type === type ? node : node?.children && find(node.children, type);
}

test('文本外壳将权威引用交给创作面板，无默认时按钮和回调均暂停新提交', async () => {
  const [Shell, Panel] = await Promise.all([
    compile('CanvasNodeShell', {
      getCanvasTextModels, useAvailableModels: (usage, active) => {
        assert.equal(usage, 'chat');
        assert.equal(active, true);
        return { models: inputs, defaultModel: inputs[2], loading: false };
      },
      useCanvasMediaControls: () => ({}), useCanvasMediaSize: () => null,
      CanvasCreationPanel: 'panel', CanvasCreationPresence: 'presence', CanvasNodeHeader: 'header', CanvasNodePorts: 'ports',
      CanvasNodeToolbar: 'toolbar', CanvasNodeResultControls: 'results',
    }),
    compile('CanvasCreationPanel', {
      getCanvasTextModelValue, groupProviderModelOptions, ComposerSurface: 'surface', Select: 'select', CreationSendButton: 'send',
    }),
  ]);
  const submitted = [];
  const chosen = [];
  const shell = Shell({ nodeType: 'text', selected: true, data: { nodeId: 'node', creationPanelOpen: true, prompt: '画布草稿',
    onModelChange: (_id, value) => chosen.push(value) }, onGenerate: payload => submitted.push(payload) });
  const props = find(shell, 'panel').props;
  assert.equal(props.modelState.defaultModelRef, 'default');
  const controls = panel => find(panel, 'surface').props.toolbar;
  const platform = controls(Panel(props));
  assert.equal(find(platform, 'select').props.value, 'default');
  assert.equal(find(platform, 'send').props.disabled, false);
  find(platform, 'send').props.onClick();
  assert.equal(submitted[0].model, 'default');

  const noDefault = controls(Panel({ ...props, modelState: { ...props.modelState, defaultModelRef: undefined } }));
  const selection = find(noDefault, 'select').props;
  assert.equal(selection.value, '');
  assert.equal(selection.displayValue, '请选择文本模型');
  assert.equal(find(noDefault, 'send').props.disabled, true);
  find(noDefault, 'send').props.onClick();
  assert.equal(submitted.length, 1);
  selection.onChange('first');
  assert.deepEqual(chosen, ['first']);

  const manual = controls(Panel({ ...props, model: 'first' }));
  find(manual, 'send').props.onClick();
  assert.equal(submitted[1].model, 'first');
  assert.equal(submitted[1].prompt, '画布草稿');

  for (const [state, displayValue] of [[{ options: [], error: 'offline' }, '模型加载失败'], [{ options: [] }, '暂无可用文本模型']]) {
    const next = controls(Panel({ ...props, modelState: state }));
    assert.equal(find(next, 'select').props.displayValue, displayValue);
    assert.equal(find(next, 'send').props.disabled, true);
  }

  const mixed = controls(Panel({ ...props, model: customText.modelRef,
    modelState: { ...props.modelState, options: getCanvasTextModels([oneLinkText, customText]) } }));
  const picker = find(mixed, 'select').props;
  assert.equal(picker.value, customText.modelRef);
  assert.deepEqual(picker.options.map(group => [group.id, group.label, group.options[0].value]), [
    [oneLinkText.providerId, oneLinkText.providerName, oneLinkText.modelRef],
    [customText.providerId, customText.providerName, customText.modelRef],
  ]);
  find(mixed, 'send').props.onClick();
  assert.equal(submitted[2].model, customText.modelRef);
});
