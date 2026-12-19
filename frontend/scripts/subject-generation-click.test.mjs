import test from 'node:test';
import assert from 'node:assert/strict';
import { scenario, panel, button, batch, single, waitFor, pending, placeholder, journal, model } from './lib/subject-generation-click.mjs';

const sizes = state => state.posts.map(p => p.ids.length);
async function visibleQuery(page) {
  const query = button(page, '查询原任务');
  await query.waitFor();
  const visible = await query.evaluate(element => {
    const link = element.getBoundingClientRect();
    const container = element.parentElement.getBoundingClientRect();
    return link.left >= container.left && link.right <= container.right && link.width > 0;
  });
  assert.equal(visible, true, '查询原任务必须在实际可见范围内');
  return query;
}
const fee = '受理结果未知，继续原请求可能首次产生生成费用';
const assertCovers = (state, count) => {
  assert.equal(state.primaries.length, count);
  assert.equal(state.subjects.filter(subject => subject.primaryCandidateId).length, count);
  for (const s of state.subjects.slice(0, count)) {
    assert.equal(s.candidates.length, 1);
    assert.equal(s.primaryCandidateId, s.candidates[0].id);
  }
};
test('C01-C03 拒单后刷新和离开零重发，主动只生成剩余主体', async t => {
  const { page, state, shot } = await scenario(t, 110);
  state.outcomes.push('success', 'refused');
  await batch(page);
  await page.getByText(/成功 54，失败 0，后续未提交 56.*请求过于频繁/).waitFor({ timeout: 25000 });
  await shot(page, 'refused');
  assert.deepEqual(sizes(state), [54, 54]);
  assertCovers(state, 54);
  assert.deepEqual(await journal(page), []);
  assert.deepEqual(await pending(page), []);
  await page.reload();
  await button(page, '批量生成角色').waitFor();
  await page.goto(state.base + '/away');
  await page.getByText('回到主体页').click();
  await button(page, '批量生成角色').waitFor();
  await shot(page, 'revisit');
  assert.deepEqual(sizes(state), [54, 54]);
  assert.equal(state.executions.length, 54);
  await batch(page);
  await waitFor(() => state.primaries.length === 110, 25000);
  assert.deepEqual(sizes(state), [54, 54, 54, 2]);
  assert.deepEqual(state.posts[1].ids, state.posts[2].ids);
  assert.equal(new Set(state.posts.map(p => p.body.requestId)).size, 4);
  assert.ok(state.posts.every(p => p.body.onlyWithoutPrimary));
  assert.deepEqual(state.executions, state.subjects.map(s => s.id));
  assertCovers(state, 110);
});

test('C10-refuse 单主体明确拒单撤销占位并允许新意图', async t => {
  const { page, state, shot } = await scenario(t);
  state.outcomes.push('refused');
  await single(page);
  await page.getByText('请求过于频繁').waitFor();
  await shot(page, 'refused');
  assert.deepEqual(await placeholder(page), []);
  assert.deepEqual(await journal(page), []);
  assert.equal(await button(page, '生成图片').isEnabled(), true);
  await button(page, '生成图片').click();
  await page.getByText('图片生成成功').waitFor();
  assert.equal(state.posts.length, 2);
  assert.notEqual(state.posts[0].body.requestId, state.posts[1].body.requestId);
  assertCovers(state, 1);
});

async function captureHandoff(context, page) {
  const cdp = await context.newCDPSession(page);
  const logged = new Map();
  await cdp.send('DOMStorage.enable');
  cdp.on('DOMStorage.domStorageItemUpdated', ({ key, newValue, storageId }) => {
    if (storageId.isLocalStorage || !key.startsWith('mio:project-write:')) return;
    const { taskId } = JSON.parse(newValue);
    if (taskId) logged.set(taskId, { key, newValue });
  });
  return logged;
}

for (const source of ['log', 'pending', 'both']) {
  test('C04-' + source + ' 第二批刷新按同一编号立即恢复，去重轮询', async t => {
    const { page, context, state, shot } = await scenario(t, 110);
    const logged = await captureHandoff(context, page);
    state.outcomes.push('success', 'running');
    await batch(page);
    await waitFor(() => state.jobs[1]?.reads === 1);
    const [record] = await pending(page);
    assert.deepEqual(record.progress, { offset: 54, total: 110, successCount: 54, failCount: 0 });
    assert.deepEqual(record.expectedSubjectIds, state.posts[1].ids);
    assert.deepEqual(Object.keys(record.primaryVersions), record.subjectIds);
    assert.equal(record.onlyUndrafted, true);
    if (source !== 'pending') {
      // Restore the exact intermediate sessionStorage snapshot written before handoff.
      assert.ok(logged.has(record.taskId));
      await page.evaluate(({ key, newValue }) => sessionStorage.setItem(key, newValue), logged.get(record.taskId));
      if (source === 'log') await page.evaluate(() => localStorage.removeItem('miioo:pending_tasks'));
    }
    assert.equal((await journal(page)).length, Number(source !== 'pending'));
    assert.equal((await pending(page)).length, Number(source !== 'log'));
    await page.reload();
    await waitFor(() => state.jobs[1].reads >= 2);
    await button(page, '批量生成角色').click();
    await button(page, '生成中…').waitFor();
    assert.ok(await button(page, '生成中…').isDisabled());
    await shot(page, 'busy');
    assert.equal(state.jobs[1].reads, 2);
    assert.deepEqual(await journal(page), []);
    assert.equal((await pending(page)).length, 1);
    await button(page, '取消').click();
    state.jobs[1].state = 'succeeded';
    await page.getByText('成功 108，失败 0，后续未提交 2').waitFor({ timeout: 20000 });
    assertCovers(state, 108);
    assert.deepEqual(state.jobs.map(job => job.reads), [1, 3]);
    assert.deepEqual(await pending(page), []);
    assert.deepEqual(sizes(state), [54, 54]);
  });
}

test('C05 第二批受理未知，按原进度查询，第三批未提交', async t => {
  const { page, state, shot } = await scenario(t, 110);
  state.outcomes.push('success', 'unknown');
  await batch(page);
  await page.getByText(/成功 54，失败 0，后续未提交 2.*尚未确认/).waitFor();
  await visibleQuery(page);
  await shot(page, 'unknown');
  await page.reload();
  await page.getByText(/尚未确认.*成功 54，失败 0，后续未提交 2/).waitFor();
  assert.deepEqual(state.jobs.map(job => job.reads), [1, 2]);
  assert.deepEqual(sizes(state), [54, 54]);
  assertCovers(state, 54);
  assert.equal((await pending(page))[0].taskId, 'task2');
  await (await visibleQuery(page)).click();
  await waitFor(() => state.jobs[1].reads === 3);
  assert.deepEqual(sizes(state), [54, 54]);
});

test('C08 独立刷新恢复实际定稿108个，余下2个只能主动提交', async t => {
  const { page, state, shot } = await scenario(t, 110);
  state.outcomes.push('success', 'running');
  await batch(page);
  await waitFor(() => state.jobs[1]?.reads === 1);
  state.jobs[1].state = 'succeeded';
  await page.reload();
  await page.getByText('成功 108，失败 0，后续未提交 2').waitFor({ timeout: 20000 });
  assertCovers(state, 108);
  await shot(page, 'recovered');
  assert.deepEqual(sizes(state), [54, 54]);
  await batch(page);
  await waitFor(() => state.primaries.length === 110);
  assertCovers(state, 110);
  assert.deepEqual(sizes(state), [54, 54, 2]);
  assert.deepEqual(state.executions, state.subjects.map(s => s.id));
});

for (const [kind, start] of [['single', single], ['batch', batch]]) {
  for (const outcome of ['lost', 'ambiguous']) {
    test('C10-' + kind + '-' + outcome + ' 受理不明关闭和刷新不重发，确认后冻结原请求', async t => {
      const { page, state, shot } = await scenario(t);
      state.outcomes.push(outcome);
      await start(page);
      await page.getByText(fee).waitFor();
      const original = state.posts[0];
      assert.deepEqual((await journal(page))[0].body, original.body);
      await shot(page, 'uncertain');
      await button(page, '取消').click();
      assert.equal(state.posts.length, 1);
      state.projectRevision++;
      state.subjects[0].revision++;
      state.models = [model('different')];
      await page.reload();
      await page.getByText(fee).waitFor();
      await page.keyboard.press('Escape');
      await page.getByText(fee).waitFor({ state: 'hidden' });
      assert.deepEqual((await journal(page))[0].body, original.body);
      await (kind === 'batch' ? single(page) : batch(page));
      await page.getByText(fee).waitFor();
      assert.equal(state.posts.length, 1);
      await shot(page, 'intercept');
      await button(page, '继续原请求').click();
      await waitFor(() => state.primaries.length === 1);
      assert.deepEqual(state.posts, [original, original]);
      assert.deepEqual(state.executions, ['s0']);
      assertCovers(state, 1);
      assert.deepEqual(await journal(page), []);
    });
  }
}

test('C06 同页快速连点、单转批与恢复后批转单不重入，终态释放', async t => {
  const { page, state, shot } = await scenario(t, 2);
  state.outcomes.push('running', 'running');
  await panel(page);
  const create = button(page, '生成图片');
  await create.dblclick();
  await waitFor(() => state.jobs[0]?.reads === 1);
  assert.ok(await create.isDisabled());
  await button(page, '关闭编辑角色面板').click();
  await button(page, '批量生成角色').click();
  assert.ok(await button(page, '生成中…').isDisabled());
  await shot(page, 'single-blocks-batch');
  assert.equal(state.posts.length, 1);
  await button(page, '取消').click();
  state.jobs[0].state = 'succeeded';
  await page.getByText('图片生成成功').waitFor();
  await button(page, '批量生成角色').click();
  await button(page, '开始生成').dblclick();
  await waitFor(() => state.jobs[1]?.reads === 1);
  await page.reload();
  await waitFor(() => state.jobs[1].reads === 2);
  await panel(page, 1);
  await page.waitForTimeout(2000);
  assert.ok(await create.isDisabled());
  const rect = await create.boundingBox();
  await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await shot(page, 'batch-blocks-single');
  assert.deepEqual(sizes(state), [1, 1]);
  state.jobs[1].state = 'succeeded';
  await page.getByText('成功 1，失败 0，后续未提交 0').waitFor();
  assert.ok(await create.isEnabled());
  assertCovers(state, 2);
});

test('C07 同上下文第二页拦截已落盘编号，其他主体与已结束任务放行', async t => {
  const { page, state, open, shot } = await scenario(t, 2);
  const other = await open();
  state.outcomes.push('running');
  await single(page);
  await waitFor(() => state.jobs[0]?.reads === 1);
  assert.equal((await pending(other))[0].taskId, 'task1');
  await batch(other);
  await other.getByText(/所选主体已有生成任务/).waitFor();
  await shot(other, 'cross-tab-batch');
  await button(other, '取消').click();
  await single(other);
  await other.getByText(/所选主体已有生成任务/).waitFor();
  assert.deepEqual(sizes(state), [1]);
  await button(other, '关闭编辑角色面板').click();
  await single(other, 1);
  await other.getByText('图片生成成功').waitFor();
  assert.deepEqual(state.executions, ['s0', 's1']);
  state.jobs[0].state = 'succeeded';
  await page.getByText('图片生成成功').waitFor();
  assert.deepEqual(await pending(other), []);
  await button(other, '关闭编辑角色面板').click();
  await single(other);
  await waitFor(() => state.posts.length === 3);
  assert.deepEqual(state.executions, ['s0', 's1', 's0']);
});

for (const field of ['projectId', 'ownerId', 'unowned']) {
  test('C07-' + field + ' 其他项目、其他账号、无归属旧记录不误拦', async t => {
    const { page, open, state, shot } = await scenario(t);
    const other = await open();
    state.outcomes.push('running');
    await batch(page);
    await waitFor(() => state.jobs[0]?.reads === 1);
    await page.goto(state.base + '/away');
    // Keep the real pending row but change only its ownership to represent old data.
    await other.evaluate(field => {
      const key = 'miioo:pending_tasks';
      const [task] = JSON.parse(localStorage.getItem(key));
      if (field === 'unowned') delete task.ownerId;
      else task[field] = 'other';
      localStorage.setItem(key, JSON.stringify([task]));
    }, field);
    await single(other);
    await other.getByText('图片生成成功').waitFor();
    await shot(other, field);
    assert.equal(state.posts.length, 2);
    assert.equal((await pending(other))[0].taskId, 'task1');
    assert.deepEqual(state.jobs.map(job => job.reads), [1, 1]);
  });
}

const upload = { id: 'manual', assetId: 'uploaded', subjectId: 's0', source: 'project_upload' };
for (const change of ['set', 'unset', 'historical']) {
  test('C09-' + change + ' 中断后只追加候选，手动定稿、取消和旧记录均不自动覆盖', async t => {
    const { page, state, shot } = await scenario(t);
    state.outcomes.push('running');
    await batch(page);
    await waitFor(() => state.jobs[0]?.reads === 1);
    const target = state.subjects[0];
    if (change === 'historical') {
      await page.evaluate(() => {
        const key = 'miioo:pending_tasks';
        const [task] = JSON.parse(localStorage.getItem(key));
        delete task.primaryVersions;
        localStorage.setItem(key, JSON.stringify([task]));
      });
    } else {
      target.candidates.push(upload);
      await panel(page);
      const toggle = page.getByText('定稿', { exact: true });
      await toggle.click();
      await waitFor(() => target.primaryCandidateId === upload.id);
      if (change === 'unset') {
        await toggle.click();
        await waitFor(() => !target.primaryCandidateId);
      }
      await shot(page, change);
    }
    const manual = state.primaries.slice();
    state.jobs[0].state = 'succeeded';
    await page.reload();
    await page.getByText('成功 1，失败 0，后续未提交 0').waitFor();
    await panel(page);
    await page.locator('img[src*="asset-task1-s0"]').waitFor();
    assert.equal(state.posts.length, 1);
    assert.deepEqual(state.primaries, manual);
    assert.equal(target.primaryCandidateId, change === 'set' ? 'manual' : null);
    assert.deepEqual(await pending(page), []);
  });
}

test('C10-accepted 单主体刷新只查询原编号，不认领同主体上传图', async t => {
  const { page, state, context, shot } = await scenario(t);
  const logged = await captureHandoff(context, page);
  state.outcomes.push('running');
  await single(page);
  await waitFor(() => state.jobs[0]?.reads === 1);
  const [row] = await pending(page);
  assert.equal(row.taskId, 'task1');
  assert.equal((await placeholder(page))[0][1].taskId, row.taskId);
  assert.ok(logged.has(row.taskId));
  state.subjects[0].candidates.push(upload);
  await page.evaluate(({ key, newValue }) => {
    sessionStorage.setItem(key, newValue);
    localStorage.removeItem('miioo:pending_tasks');
    localStorage.removeItem('miioo:pending_subject_gens');
  }, logged.get(row.taskId));
  await page.reload();
  await waitFor(() => state.jobs[0].reads === 2);
  await panel(page);
  await page.locator('img[src*="uploaded"]').waitFor();
  await shot(page, 'not-owned');
  assert.equal(state.primaries.length, 0);
  assert.ok(await button(page, '生成图片').isDisabled());
  state.jobs[0].state = 'succeeded';
  await page.getByText('图片生成成功').waitFor();
  assert.deepEqual(state.primaries, [['s0', 'c-task1-s0']]);
  assert.deepEqual(await pending(page), []);
  assert.deepEqual(await journal(page), []);
  assert.equal(state.posts.length, 1);
});

test('C07-between 发下一批前重读其他标签已受理的单次任务', async t => {
  const { page, state, open, shot } = await scenario(t, 55);
  const other = await open();
  state.outcomes.push('running', 'running');
  await batch(page);
  await waitFor(() => state.jobs[0]?.reads === 1);
  await single(other, 54);
  await waitFor(() => state.jobs[1]?.reads === 1);
  state.jobs[0].state = 'succeeded';
  await page.getByText(/成功 54，失败 0，后续未提交 1.*请先查询原任务/).waitFor();
  await visibleQuery(page);
  await shot(page, 'stopped');
  assert.deepEqual(sizes(state), [54, 1]);
  assert.equal(state.posts[1].path, '/api/v1/drama-subjects/s54/generations');
  assertCovers(state, 54);
  assert.deepEqual(state.executions, state.subjects.map(s => s.id));
});

test('C09-primary-failure 生成成功但定稿被拒，保留候选且不回显主图', async t => {
  const { page, state, shot } = await scenario(t);
  state.failPrimary = true;
  await batch(page);
  await page.getByText(/成功 1，失败 0.*自动定稿失败/).waitFor();
  await shot(page, 'not-primary');
  assert.equal(state.subjects[0].candidates.length, 1);
  assert.equal(state.subjects[0].primaryCandidateId, null);
  assert.equal(state.primaries.length, 0);
  assert.equal(await page.locator('img[src*="asset-task1-s0"]').count(), 0);
  await panel(page);
  await page.locator('img[src*="asset-task1-s0"]').waitFor();
  assert.deepEqual(await pending(page), []);
});

test('C06-filter 切换未定稿过滤实时联动，允许不重叠的批量', async t => {
  const { page, state, shot } = await scenario(t, 2);
  state.outcomes.push('success', 'running');
  await single(page);
  await page.getByText('图片生成成功').waitFor();
  await button(page, '生成图片').click();
  await waitFor(() => state.jobs[1]?.reads === 1);
  await button(page, '关闭编辑角色面板').click();
  await button(page, '批量生成角色').click();
  const filter = page.getByText('仅生成未定稿角色');
  await filter.waitFor();
  await button(page, '开始生成').waitFor();
  await filter.click();
  assert.ok(await button(page, '生成中…').isDisabled());
  await shot(page, 'overlap');
  assert.equal(state.posts.length, 2);
  await filter.click();
  await button(page, '开始生成').click();
  await waitFor(() => state.primaries.length === 2);
  assert.deepEqual(state.posts[2].ids, ['s1']);
  assert.deepEqual(state.executions, ['s0', 's0', 's1']);
});
