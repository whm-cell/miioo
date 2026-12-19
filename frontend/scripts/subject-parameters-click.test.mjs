import test from 'node:test';
import assert from 'node:assert/strict';
import { scenario, button, panel, model, waitFor, batch, journal, pending } from './lib/subject-generation-click.mjs';

function mapped(id = 'mapped', global = ['1:1', '16:9', '9:16']) {
  const item = model(id, ['1K', '4K', '8K'], global);
  item.image.adaptation = { metadata: { resolution_size_map: {
    '1K': { '1:1': '1024x1024', '16:9': '1280x720' },
    '4K': { '9:16': '2160x3840' },
    '8K': {},
  } } };
  return item;
}
const auto = () => model('auto-only', ['auto'], []);
const label = (page, text) => page.getByText(text, { exact: true });
async function select(page, current, next) {
  await label(page, current).click();
  await label(page, next).click();
  await label(page, next).waitFor();
}
async function readOptions(page, state) {
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem(
    'mio:subject-generation-options:v1:' + JSON.stringify(['user', 'p', 's0']))));
  (state.preferences ||= []).push(saved);
  return saved;
}
async function assertAuto(page) {
  await label(page, 'auto-only').waitFor();
  await label(page, 'auto').waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(), /16:9|9:16|1:1|2K/);
}
async function assertPosted(page, state, submit, expected, params) {
  await button(page, submit).click();
  await waitFor(() => state.primaries.length === 1);
  assert.equal(state.posts.length, 1);
  const [{ body, path, ids }] = state.posts;
  assert.equal(path, submit === '生成图片' ? '/api/v1/drama-subjects/s0/generations' : '/api/v1/drama-projects/p/subject-generations');
  assert.deepEqual(ids, ['s0']);
  assert.equal(body.modelRef, 'ref-' + expected);
  assert.deepEqual(body.parameters, params);
  assert.deepEqual(state.primaries, [['s0', state.subjects[0].candidates[0].id]]);
  assert.equal(state.subjects[0].primaryCandidateId, state.primaries[0][1]);
}

for (const kind of ['single', 'batch']) {
  const isSingle = kind === 'single';
  const submit = isSingle ? '生成图片' : '开始生成';
  const open = isSingle ? panel : page => button(page, '批量生成角色').click();
  const close = async page => {
    await button(page, isSingle ? '关闭编辑角色面板' : '取消').click();
    await button(page, submit).waitFor({ state: 'hidden' });
  };
  test('D01-' + kind + ' 只支持 auto 时省略比例字段', async t => {
    const { page, state, shot } = await scenario(t);
    state.models = [auto()];
    await open(page);
    await assertAuto(page);
    await shot(page, 'auto');
    await assertPosted(page, state, submit, 'auto-only', { size: 'auto' });
  });

  test('D01-stale-map-' + kind + ' 已下架档位残留的比例映射不限制 auto', async t => {
    const { page, state, shot } = await scenario(t);
    const option = auto();
    option.image.adaptation = { metadata: { resolution_size_map: { '2K': { '1:1': '2048x2048' } } } };
    state.models = [option];
    await open(page);
    await assertAuto(page);
    await shot(page, 'legacy-map');
    assert.ok(await button(page, submit).isEnabled());
    await assertPosted(page, state, submit, 'auto-only', { size: 'auto' });
  });

  test('D02-' + kind + ' 从有比例切为空比例并重开，旧偏好失效后按目录回填', async t => {
    const { page, state, shot } = await scenario(t);
    state.models = [model('paint', ['2K'], ['16:9', '1:1']), auto()];
    await open(page);
    await select(page, '16:9', '1:1');
    await close(page);
    if (isSingle) assert.deepEqual(await readOptions(page, state), { model: 'paint', resolution: '2K', ratio: '1:1' });
    await open(page);
    await label(page, isSingle ? '1:1' : '16:9').waitFor();
    await select(page, 'paint', 'auto-only');
    await assertAuto(page);
    await shot(page, 'switched');
    await close(page);
    if (isSingle) assert.deepEqual(await readOptions(page, state), { model: 'auto-only', resolution: 'auto' });
    await open(page);
    if (isSingle) {
      await assertAuto(page);
      await select(page, 'auto-only', 'paint');
      await label(page, '16:9').waitFor();
    } else {
      await label(page, 'paint').waitFor();
    }
    await close(page);
    if (isSingle) assert.deepEqual(await readOptions(page, state), { model: 'paint', resolution: '2K', ratio: '16:9' });
    state.models = [auto()];
    await page.reload();
    await open(page);
    await assertAuto(page);
    await shot(page, 'reloaded');
    if (isSingle) assert.deepEqual(await readOptions(page, state), { model: 'auto-only', resolution: 'auto' });
    await assertPosted(page, state, submit, 'auto-only', { size: 'auto' });
  });

  test('D03-map-' + kind + ' 档位映射优先，空映射回退，切换模型保留合法选项', async t => {
    const { page, state, shot } = await scenario(t);
    state.models = [mapped(), model('other', ['3K', '8K'], ['16:9', '9:16']), model('new-size', ['5K'], ['16:9', '9:16'])];
    await open(page);
    await label(page, '16:9').waitFor();
    await select(page, '16:9', '1:1');
    await select(page, '1K', '4K');
    await label(page, '9:16').waitFor();
    await shot(page, 'mapped');
    await select(page, '4K', '8K');
    await label(page, '9:16').waitFor();
    await select(page, '9:16', '1:1');
    await select(page, '1:1', '9:16');
    await select(page, 'mapped', 'other');
    await label(page, '8K').waitFor();
    await label(page, '9:16').waitFor();
    await select(page, 'other', 'new-size');
    await label(page, '5K').waitFor();
    await label(page, '9:16').waitFor();
    await select(page, 'new-size', 'mapped');
    await label(page, '1K').waitFor();
    await label(page, '16:9').waitFor();
    await select(page, '1K', '8K');
    await select(page, '16:9', '1:1');
    await shot(page, 'fallback');
    await assertPosted(page, state, submit, 'mapped', { size: '8K', aspect_ratio: '1:1' });
    if (isSingle) assert.deepEqual(await readOptions(page, state), { model: 'mapped', resolution: '8K', ratio: '1:1' });
  });

  test('D03-invalid-' + kind + ' 映射模型所选档位没有合法比例时提示并阻止提交', async t => {
    const { page, state, shot } = await scenario(t);
    state.models = [mapped('limited', [])];
    await open(page);
    if (isSingle) {
      await select(page, '16:9', '1:1');
      await close(page);
      await open(page);
    }
    await select(page, '1K', '8K');
    await page.getByRole('alert').getByText(/请选择支持分辨率和画面比例组合/).waitFor();
    assert.ok(await button(page, submit).isDisabled());
    await button(page, submit).click({ force: true });
    await shot(page, 'blocked');
    assert.equal(state.posts.length, 0);
    assert.deepEqual(await journal(page), []);
    assert.deepEqual(await pending(page), []);
    if (isSingle) {
      await close(page);
      assert.deepEqual(await readOptions(page, state), { model: 'limited', resolution: '8K' });
      await open(page);
      await page.getByRole('alert').getByText(/请选择支持分辨率和画面比例组合/).waitFor();
    }
    await select(page, '8K', '4K');
    await label(page, '9:16').waitFor();
    assert.ok(await button(page, submit).isEnabled());
    assert.equal(state.posts.length, 0);
  });

  test('D03-fresh-' + kind + ' 提交前目录缩减时不发送已经失效的组合', async t => {
    const { page, state, shot } = await scenario(t);
    await open(page);
    await label(page, '2K').waitFor();
    await label(page, '16:9').waitFor();
    state.models = [model('paint', ['auto'], [])];
    await button(page, submit).click();
    await waitFor(() => state.posts.length || state.http.filter(event => event.path.includes('/models?')).length >= 2);
    await page.getByText(/模型参数已变化/).waitFor({ timeout: 2000 });
    await shot(page, 'changed');
    assert.equal(state.posts.length, 0);
    assert.deepEqual(await journal(page), []);
    assert.deepEqual(await pending(page), []);
    await page.reload();
    await open(page);
    await label(page, 'auto').waitFor();
    assert.equal(state.posts.length, 0);
    await assertPosted(page, state, submit, 'paint', { size: 'auto' });
  });

  test('D03-optional-size-' + kind + ' 无枚举尺寸时不虚构 size', async t => {
    const { page, state, shot } = await scenario(t);
    state.models = [model(), model('ratio-only', null, ['3:4'])];
    await open(page);
    await select(page, 'paint', 'ratio-only');
    await label(page, '3:4').waitFor();
    assert.equal(await label(page, '2K').count(), 0);
    await shot(page, 'no-size');
    await assertPosted(page, state, submit, 'ratio-only', { aspect_ratio: '3:4' });
    if (isSingle) assert.deepEqual(await readOptions(page, state), { model: 'ratio-only', ratio: '3:4' });
  });
}

test('D03-parametersOnly 缺一项即禁止确认，切回合法组合只回传三项', async t => {
  const { page, state, shot } = await scenario(t);
  state.models = [mapped(), auto(), model('no-size', null, ['1:1'])];
  await page.goto(state.base + '/?parametersOnly');
  await label(page, '1:1').waitFor();
  await select(page, 'mapped', 'auto-only');
  for (const name of ['auto-only', 'no-size']) {
    if (name === 'no-size') await select(page, 'auto-only', 'no-size');
    await page.getByRole('alert').waitFor();
    assert.ok(await button(page, '开始生成').isDisabled());
    await button(page, '开始生成').click({ force: true });
    assert.equal(await page.locator('output').textContent(), 'null');
    await shot(page, name);
  }
  await select(page, 'no-size', 'mapped');
  await select(page, '1K', '4K');
  await button(page, '开始生成').click();
  const receipt = JSON.parse(await page.locator('output').textContent());
  assert.deepEqual(receipt, { model: 'mapped', ratio: '9:16', resolution: '4K' });
  state.confirmed = receipt;
  assert.equal(state.posts.length, 0);
});

test('D03-111 串行分批 [54,54,3]，111 个主体逐一核对定稿与请求参数', async t => {
  const { page, state } = await scenario(t, 111);
  state.models = [auto()];
  await batch(page);
  await waitFor(() => state.primaries.length === 111, 30000);
  assert.deepEqual(state.posts.map(p => p.ids.length), [54, 54, 3]);
  assert.deepEqual(state.executions, state.subjects.map(s => s.id));
  assert.equal(new Set(state.posts.map(p => p.body.requestId)).size, 3);
  for (const post of state.posts) assert.deepEqual(post.body.parameters, { size: 'auto' });
  assert.deepEqual(state.primaries, state.subjects.map(s => [s.id, s.candidates[0].id]));
  for (const s of state.subjects) assert.equal(s.primaryCandidateId, s.candidates[0].id);
});
