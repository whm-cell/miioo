import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { publishModelConfig, subscribeModelConfig } from '../src/api/ModelConfigEvents.js';
const tick = () => new Promise(resolve => setImmediate(resolve));
const entity = { id: 'b', provider_id: 'q', category: 'image', name: '新模型', model_id: 'new', is_enabled: true, is_default: true };

test('创作页配置通知采用新默认，乱序、账号切换及卸载隔离；失败清除不可确认列表', async () => {
  const page = readFileSync(new URL('../src/pages/CreationPage.jsx', import.meta.url), 'utf8');
  const body = page.slice(page.indexOf('  // Load model list from backend'), page.indexOf('  // Load params when model changes'));
  let cleanup, generation = 1, model = 'old', options = [];
  const calls = [], messages = [];
  const bindings = { useEffect: fn => { cleanup = fn(); }, genType: 'image', getAuthSessionGeneration: () => generation,
    subscribeModelConfig, apiListModels: args => new Promise((resolve, reject) => calls.push({ args, resolve, reject })),
    adaptModels: models => ({ modelOptions: models.map(m => ({ value: m.model_id })), capabilitiesMap: {} }),
    capabilitiesMapRef: { current: {} }, setCapabilitiesMap() {}, setModelOptions: value => { options = value; },
    setModel: value => { model = value; }, showGlobalToast: (...args) => messages.push(args) };
  new Function(...Object.keys(bindings), body)(...Object.values(bindings));
  publishModelConfig(1);
  calls[1].resolve([entity]); await tick(); assert.equal(model, 'new');
  assert.equal(calls[1].args.availableOnly, true);
  calls[0].resolve([{ ...entity, model_id: 'old' }]); await tick(); assert.equal(model, 'new');
  publishModelConfig(1); calls[2].reject(new Error()); await tick();
  assert.equal(model, ''); assert.deepEqual(options, []); assert.equal(messages.length, 1);
  publishModelConfig(1); generation = 2; calls[3].resolve([entity]); await tick(); assert.equal(model, '');
  cleanup(); publishModelConfig(2); assert.equal(calls.length, 4);
});
