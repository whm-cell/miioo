import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { subjectReaders } from './lib/subject-list-fixture.mjs';
import { classifySubjectExtractionTask } from '../src/utils/SubjectExtractionTask.js';

const source = readFileSync(new URL('../src/pages/Home.jsx', import.meta.url), 'utf8');
const helpers = source.slice(source.indexOf('function getSubjectExtractionTaskKey'), source.indexOf('function readUnlockedSteps'));
const start = source.indexOf('  const handleExtractSubjects = useCallback(async () => {');
const end = source.indexOf('\n  }, [activeProjectIdForExtraction', start);
const body = source.slice(start + '  const handleExtractSubjects = useCallback(async () => {'.length, end);
function harness(saved, overrides = () => ({})) {
  const data = new Map();
  const state = { calls: [], errors: {}, loading: {}, messages: {}, toasts: [], forceExtract: true, invalidated: [], logs: [] };
  let session = 1;
  const localStorage = { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) };
  const store = new Function('localStorage', 'SUBJECT_EXTRACTION_TASK_KEY_PREFIX', `${helpers}; return { readPendingSubjectExtraction, writePendingSubjectExtraction, clearPendingSubjectExtraction };`)(localStorage, 'task:');
  if (saved) store.writePendingSubjectExtraction('p', 'u', saved);
  const setter = key => fn => { state[key] = fn(state[key]); };
  const deps = {
    localStorage, classifySubjectExtractionTask,
    ...store, activeProjectIdForExtraction: 'p', activeProjectNameForExtraction: '项目', extractionOwnerId: 'u',
    getAuthSessionGeneration: () => session, getToken: () => true,
    extractionMountedRef: { current: true }, extractingSubjectsRef: { current: {} },
    currentProjectIdRef: { current: 'other' }, projectDetailOwner: { current: { id: 'p', session: 1 } },
    setSubjectExtractionByProject: setter('loading'), setSubjectExtractionStatusByProject: setter('messages'), setExtractErrorByProject: setter('errors'),
    showToast: (...args) => state.toasts.push(args), console: { error: (...args) => state.logs.push(args) },
    setForceExtract: value => { state.forceExtract = value; },
    setScriptEpisodes: value => { state.episodes = value; },
    setConfirmedEditingEpisodes: value => { state.confirmed = value; },
    setEpisodesReadProjectId: id => { state.episodesProjectId = id; },
    apiGetEpisodes: async () => [{ id: 'official', status: 'extracted' }],
    invalidate: key => state.invalidated.push(key),
    K: { subjectsPrefix: id => 'subjects:' + id, projectOverview: id => 'overview:' + id, episodes: id => 'episodes:' + id },
    apiGetScriptStructure: async () => ({ revision: 1 }),
    apiGetStorageUsage: async () => ({}),
    apiPublishScriptStructure: async () => { state.calls.push('publish'); return { task_id: 'pub', status: 'completed' }; },
    apiExtractSubjectsByEpisodes: async () => { state.calls.push('extract'); return { task_id: 'sub', status: 'completed' }; },
    apiGetScriptTask: async (_project, id) => { state.calls.push(id); return { task_id: id, status: 'completed' }; },
    setTimeout: fn => queueMicrotask(fn),
  };
  Object.assign(deps, overrides(state, () => { session++; }));
  Object.assign(deps, subjectReaders(deps));
  return {
    state, store, data,
    run: () => new Function(...Object.keys(deps), `return (async () => {${body}})()`)(...Object.values(deps)),
    saved: () => store.readPendingSubjectExtraction('p', 'u'),
  };
}
test('已知任务查询失败保留编号，重试只查原任务', async () => {
  let fail = true;
  const h = harness({ phase: 'subject', taskId: 'sub' }, () => ({ apiGetScriptTask: async () => {
    if (fail) throw Error('断网');
    return { status: 'completed' };
  } }));
  await h.run();
  assert.equal(h.saved().taskId, 'sub');
  assert.equal(h.saved().status, 'paused');
  fail = false; await h.run();
  assert.equal(h.saved().phase, 'results');
  assert.deepEqual(h.state.calls, []);
});
test('结果阶段刷新失败后重试只读列表，不查询或重新提交抽取任务', async () => {
  let fail = true;
  const h = harness({ phase: 'results', taskId: 'sub', status: 'paused' }, state => resultDependencies(state, () => {
    if (fail) throw Error('列表读取断网');
    return [{ id: 'a', kind: 'character' }];
  }));
  await h.run();
  assert.equal(h.state.reads, 1);
  assert.equal(h.saved().phase, 'results');
  assert.equal(h.saved().status, 'paused');
  assert.equal(h.saved().error, '列表读取断网');
  fail = false;
  await h.run();
  assert.equal(h.state.reads, 2);
  assert.equal(h.saved(), null);
  assert.deepEqual(h.state.calls, []);
});
test('抽取完全成功却未读到主体时明确报错并暂停，人工重试只再读一次列表', async () => {
  let published = false;
  const h = harness(null, state => ({
    ...resultDependencies(state, () => published ? [{ id: 'new', kind: 'character' }] : []),
    setTimeout() { throw Error('空列表不得自动补读'); },
  }));
  h.state.chars = [{ id: 'edited' }];
  await h.run();
  assert.equal(h.state.reads, 1);
  assert.equal(h.saved().phase, 'results');
  assert.equal(h.saved().status, 'paused');
  assert.equal(h.saved().taskId, 'sub');
  assert.match(h.saved().error, /暂未读取到主体数据.*重试/);
  assert.equal(h.state.errors.p, h.saved().error);
  assert.deepEqual(h.state.toasts.at(-1), [h.saved().error, 'error']);
  assert.deepEqual(h.state.chars, [{ id: 'edited' }]);
  assert.deepEqual(h.state.read, { loading: false, error: true });
  assert.deepEqual(h.state.loading, {});
  assert.equal(h.state.forceExtract, false);
  published = true;
  await h.run();
  assert.equal(h.state.reads, 2);
  assert.deepEqual(h.state.calls, ['publish', 'extract']);
  assert.deepEqual(h.state.chars.map(item => item.id), ['new']);
  assert.deepEqual(h.state.errors, {});
  assert.equal(h.saved(), null);
});
test('提交返回丢失时保留待确认记录，反复重试不再提交', async () => {
  const h = harness(null, state => ({ apiExtractSubjectsByEpisodes: async () => { state.calls.push('extract'); throw Error('断网'); } }));
  await h.run();
  assert.equal(h.saved().phase, 'subject');
  assert.equal(h.saved().status, 'unknown');
  await h.run();
  assert.deepEqual(h.state.calls, ['publish', 'extract']);
  assert.match(h.saved().error, /待确认/);
});
test('恢复发布任务时，抽取响应缺少编号不能借用发布编号', async () => {
  const h = harness({ phase: 'publish', taskId: 'pub', sourceRevision: 1 }, () => ({ apiExtractSubjectsByEpisodes: async () => ({}) }));
  await h.run();
  assert.equal(h.saved().status, 'unknown');
  assert.equal(h.saved().taskId, undefined);
});
test('发布请求期间会话失效，不继续抽取或覆盖持久记录', async () => {
  const h = harness(null, (state, expire) => ({ apiPublishScriptStructure: async () => {
    state.calls.push('publish'); expire(); return { task_id: 'pub', status: 'completed' };
  } }));
  await h.run();
  assert.deepEqual(h.state.calls, ['publish']);
  assert.equal(h.saved().status, 'submitting');
  assert.deepEqual(h.state.errors, {});
});
test('轮询连续三次失败暂停并保留原任务', async () => {
  let queries = 0;
  const h = harness({ phase: 'subject', taskId: 'sub' }, () => ({ apiGetScriptTask: async () => {
    queries++; if (queries > 1) throw Error('断网'); return { status: 'running' };
  } }));
  await h.run();
  assert.equal(queries, 4);
  assert.equal(h.saved().status, 'paused');
  assert.equal(h.saved().taskId, 'sub');
  assert.deepEqual(h.state.loading, {});
});
test('账号隔离且旧版归属不明记录不会自动恢复', () => {
  const h = harness({ phase: 'subject', taskId: 'sub' });
  assert.equal(h.store.readPendingSubjectExtraction('p', 'other'), null);
  h.data.set('task:legacy', JSON.stringify({ taskId: 'old' }));
  assert.equal(h.store.readPendingSubjectExtraction('legacy', 'u').status, 'unknown');
  assert.equal(h.store.readPendingSubjectExtraction('legacy', null), null);
});
test('损坏的持久记录阻止重新提交', async () => {
  const h = harness();
  h.data.set('task:u:p', '{');
  await h.run();
  assert.equal(h.saved().status, 'unknown');
  assert.deepEqual(h.state.calls, []);
});
test('发布提交响应丢失时不再自动发布', async () => {
  const h = harness(null, state => ({ apiPublishScriptStructure: async () => {
    state.calls.push('publish'); throw Error('断网');
  } }));
  await h.run(); await h.run();
  assert.deepEqual(h.state.calls, ['publish']);
  assert.equal(h.saved().phase, 'publish');
  assert.equal(h.saved().status, 'unknown');
});
test('轮询短暂断网后继续同一任务', async () => {
  let count = 0;
  const h = harness({ phase: 'subject', taskId: 'sub' }, () => ({ apiGetScriptTask: async () => {
    count++;
    if (count === 2) throw Error('断网');
    return { status: count === 1 ? 'running' : 'completed' };
  } }));
  await h.run();
  assert.equal(count, 3);
  assert.equal(h.saved().phase, 'results');
  assert.deepEqual(h.state.calls, []);
});
test('明确失败保留记录，下次允许重新提交', async () => {
  const h = harness({ phase: 'subject', taskId: 'old' }, () => ({ apiGetScriptTask: async () => ({ status: 'failed' }) }));
  await h.run();
  assert.equal(h.saved().status, 'failed');
  assert.equal(h.saved().taskId, 'old');
  await h.run();
  assert.deepEqual(h.state.calls, ['publish', 'extract']);
});
test('结构读取期间会话失效，不提交发布', async () => {
  const h = harness(null, (_state, expire) => ({ apiGetScriptStructure: async () => {
    expire(); return { revision: 1 };
  } }));
  await h.run();
  assert.deepEqual(h.state.calls, []);
  assert.equal(h.saved(), null);
});
test('持久化不可用时不发出提交请求', async () => {
  const h = harness(null, () => ({ writePendingSubjectExtraction: () => { throw Error('存储已满'); } }));
  await h.run();
  assert.deepEqual(h.state.calls, []);
  assert.deepEqual(h.state.loading, {});
});
test('不完整记录阻止自动重新提交', async () => {
  const h = harness();
  h.data.set('task:u:p', JSON.stringify({ ownerId: 'u', projectId: 'p' }));
  await h.run();
  assert.equal(h.saved().status, 'unknown');
  assert.deepEqual(h.state.calls, []);
});

function resultDependencies(state, read = () => [{ id: 'existing', kind: 'character' }]) {
  return {
    currentProjectIdRef: { current: 'p' },
    setSharedChars: value => { state.chars = value; }, setSharedScenes() {}, setSharedProps() {},
    setSubjectRead: value => { state.read = value; },
    apiGetSubjects: async (...args) => {
      assert.deepEqual(args, ['p']);
      state.reads = (state.reads || 0) + 1;
      return read();
    },
  };
}
const partialTask = { task_id: 'sub', status: 'partial', result: {
  success: false, failed_episode_numbers: [1], episode_results: [{ episode_number: 1, status: 'failed', retryable: true, attempts: 4 }],
} };
for (const empty of [false, true]) {
  test(`最终部分完成只读一次列表并退出，不自动重抽（空列表：${empty}）`, async () => {
    let queries = 0;
    const h = harness({ phase: 'subject', taskId: 'sub' }, state => ({
      ...resultDependencies(state, () => empty ? [] : [{ id: 'existing', kind: 'character' }]),
      apiGetScriptTask: async () => { queries++; return partialTask; },
      setTimeout() { throw Error('部分完成不得继续等待'); },
    }));
    await h.run();
    assert.equal(queries, 1); assert.equal(h.state.reads, 1);
    assert.equal(h.saved(), null); assert.deepEqual(h.state.loading, {});
    assert.deepEqual(h.state.calls, []);
    assert.match(h.state.toasts.at(-1)[0], /第 1 集抽取失败/);
    assert.equal(h.state.toasts.at(-1)[1], 'warning');
    assert.equal(h.state.chars.length, empty ? 0 : 1);
  });
}
test('部分完成列表读取失败保留结果阶段，重试不再查询任务或重新抽取', async () => {
  let queries = 0; let fail = true;
  const h = harness({ phase: 'subject', taskId: 'sub' }, state => ({
    ...resultDependencies(state, () => { if (fail) throw Error('断网'); return []; }),
    apiGetScriptTask: async () => { queries++; return partialTask; },
  }));
  await h.run();
  assert.equal(h.state.reads, 1);
  assert.equal(h.saved().phase, 'results'); assert.match(h.saved().outcomeNotice, /第 1 集/);
  fail = false; await h.run();
  assert.equal(h.state.reads, 2);
  assert.equal(queries, 1); assert.equal(h.saved(), null); assert.deepEqual(h.state.calls, []);
  assert.equal(h.state.toasts.at(-1)[1], 'warning');
});
test('运行中的阶段文案或旧结果不能提前结束任务', async () => {
  let queries = 0; let waits = 0;
  const h = harness({ phase: 'subject', taskId: 'sub' }, state => ({
    ...resultDependencies(state),
    apiGetScriptTask: async () => ++queries === 1
      ? { ...partialTask, status: 'running', current_stage: 'partial', status_message: '部分完成' } : partialTask,
    setTimeout: fn => { waits++; queueMicrotask(fn); },
  }));
  await h.run(); assert.equal(waits, 1); assert.equal(queries, 2); assert.equal(h.saved(), null);
});
for (const status of ['unknown', 'unrecognized', 'conflicted']) {
  test(`状态 ${status} 停止等待但不自动重新提交`, async () => {
    const h = harness({ phase: 'subject', taskId: 'sub' }, () => ({
      apiGetScriptTask: async () => ({ task_id: 'sub', status }),
      setTimeout() { throw Error('不得继续轮询'); },
    }));
    await h.run(); assert.deepEqual(h.state.loading, {}); assert.deepEqual(h.state.calls, []);
    assert.equal(h.saved().taskId, 'sub');
    assert.equal(h.saved().status, status === 'conflicted' ? 'failed' : 'paused');
  });
}
test('不匹配的任务编号不能被当成完成结果', async () => {
  const h = harness({ phase: 'subject', taskId: 'sub' }, () => ({ apiGetScriptTask: async () => ({ ...partialTask, task_id: 'other' }) }));
  await h.run(); assert.equal(h.saved().phase, 'subject'); assert.equal(h.saved().status, 'paused');
  assert.deepEqual(h.state.calls, []);
});
test('纯判断只依据任务状态，发布阶段不能沿用主体部分完成规则', () => {
  assert.equal(classifySubjectExtractionTask(partialTask).kind, 'paused');
  assert.equal(classifySubjectExtractionTask({ status: 'running', result: partialTask.result }, { allowPartial: true }).kind, 'running');
  assert.equal(classifySubjectExtractionTask({ ...partialTask, result: { episode_results: [{ status: 'running' }] } }, { allowPartial: true }).kind, 'paused');
  assert.equal(classifySubjectExtractionTask({ current_stage: 'partial', status_message: '已完成', progress: 100 }, { allowPartial: true }).kind, 'paused');
});

for (const [phase, status] of [['publish', 409], ['subject', 400], ['subject', 409]]) {
  test(`${phase} 明确拒单 ${status} 保留真实错误，消费点击后可再次提交`, async () => {
    let reject = true;
    const h = harness(null, state => ({
      ...resultDependencies(state),
      [phase === 'publish' ? 'apiPublishScriptStructure' : 'apiExtractSubjectsByEpisodes']: async () => {
        state.calls.push(phase === 'publish' ? 'publish' : 'extract');
        if (reject) throw Object.assign(new Error('当前输入有冲突'), { status });
        return phase === 'publish' ? { stage: 'published' } : { task_id: 'accepted', status: 'succeeded' };
      },
    }));
    await h.run();
    assert.equal(h.saved().status, 'failed');
    assert.equal(h.saved().error, '当前输入有冲突');
    assert.equal(h.state.errors.p, '当前输入有冲突');
    assert.equal(h.state.forceExtract, false);
    assert.deepEqual(h.state.calls, phase === 'publish' ? ['publish'] : ['publish', 'extract']);
    reject = false;
    h.state.calls.length = 0;
    await h.run();
    assert.deepEqual(h.state.calls, ['publish', 'extract']);
    assert.equal(h.saved(), null);
    assert.deepEqual(h.state.errors, {});
  });
}

for (const status of [undefined, 408, 429, 500, 504, '409']) {
  test(`抽取提交结果未知（${typeof status === 'string' ? '非整数状态码' : status ?? '断网'}）消费点击，再次操作零请求`, async () => {
    const h = harness(null, state => ({
      ...resultDependencies(state),
      apiGetScriptStructure: async () => { state.calls.push('read'); return { revision: 7 }; },
      apiExtractSubjectsByEpisodes: async () => {
        state.calls.push('extract');
        throw Object.assign(new Error('响应丢失'), { status });
      },
    }));
    await h.run();
    assert.equal(h.state.forceExtract, false);
    assert.equal(h.saved().status, 'unknown');
    assert.deepEqual(h.state.calls, ['read', 'publish', 'extract']);
    h.state.calls.length = 0;
    await h.run();
    assert.deepEqual(h.state.calls, []);
    assert.equal(h.saved().status, 'unknown');
  });
}

test('未改动的对话快照允许跳过发布，成功后同步正式分集和剪辑依据', async () => {
  const h = harness(null, state => ({
    ...resultDependencies(state),
    apiPublishScriptStructure: async () => ({ stage: 'dialogue', publishSkipped: true }),
  }));
  await h.run();
  assert.deepEqual(h.state.calls, ['extract']);
  assert.equal(h.state.forceExtract, false);
  assert.ok(h.state.invalidated.includes('episodes:p'));
  assert.deepEqual(h.state.episodes, [{ id: 'official', status: 'extracted' }]);
  assert.deepEqual(h.state.confirmed, h.state.episodes);
  assert.equal(h.state.episodesProjectId, 'p');
  assert.equal(h.saved(), null);
});

test('分集刷新失败有明确记录，保留已刷新的主体且不重抽', async () => {
  const error = Error('分集请求断网');
  const h = harness(null, state => ({
    ...resultDependencies(state),
    apiGetEpisodes: async () => { throw error; },
  }));
  await h.run();
  assert.ok(h.state.logs.some(args => args.includes(error)));
  assert.deepEqual(h.state.chars, [{ id: 'existing', kind: 'character', desc: '', imageUrl: null }]);
  assert.deepEqual(h.state.read, { loading: false, error: false });
  assert.equal(h.state.confirmed, undefined);
  assert.deepEqual(h.state.calls, ['publish', 'extract']);
  assert.equal(h.saved(), null);
});

test('刷新分集时切换项目，迟到的分集和点击清理不能写入新项目', async () => {
  const currentProjectIdRef = { current: 'p' };
  const h = harness(null, state => ({
    ...resultDependencies(state), currentProjectIdRef,
    apiGetEpisodes: async () => {
      currentProjectIdRef.current = 'other';
      state.forceExtract = true;
      return [{ id: 'old', status: 'extracted' }];
    },
  }));
  await h.run();
  assert.equal(currentProjectIdRef.current, 'other');
  assert.equal(h.state.episodes, undefined);
  assert.equal(h.state.confirmed, undefined);
  assert.equal(h.state.forceExtract, true);
});

test('项目详情已切换、页面仍显示旧项目时，过期的正式分集不能覆盖新项目', async () => {
  const projectDetailOwner = { current: { id: 'p', session: 1 } };
  const h = harness(null, state => ({
    ...resultDependencies(state), projectDetailOwner,
    apiGetEpisodes: async () => {
      projectDetailOwner.current = { id: 'new-project', session: 1 };
      return [{ id: 'old-project-episode', status: 'extracted' }];
    },
  }));
  await h.run();
  assert.equal(h.state.episodes, undefined);
  assert.equal(h.state.confirmed, undefined);
  assert.equal(h.state.chars, undefined);
  assert.equal(h.saved().phase, 'results');
});

test('同步跳过发布后空间不足，不残留无效发布记录，释放空间后可重试', async () => {
  let blocked = true;
  const h = harness(null, state => ({
    ...resultDependencies(state),
    apiPublishScriptStructure: async () => ({ stage: 'dialogue', publishSkipped: true }),
    apiGetStorageUsage: async () => ({ writeBlocked: blocked }),
  }));
  await h.run();
  assert.equal(h.saved().status, 'failed');
  assert.match(h.saved().error, /存储空间不足/);
  assert.deepEqual(h.state.calls, []);
  blocked = false;
  await h.run();
  assert.deepEqual(h.state.calls, ['extract']);
  assert.equal(h.saved(), null);
});

for (const phase of ['subject', 'results']) {
  test(`已受理的 ${phase} 读取返回 403 不认作提交拒单，重试仅恢复读取`, async () => {
    let denied = true;
    const h = harness({ phase, taskId: 'old', status: 'paused' }, state => {
      const deps = resultDependencies(state);
      const request = phase === 'subject' ? 'apiGetScriptTask' : 'apiGetSubjects';
      return {
        ...deps,
        [request]: async (...args) => {
          if (denied) throw Object.assign(new Error('读取被拒'), { status: 403 });
          return phase === 'subject' ? { task_id: 'old', status: 'succeeded' } : deps[request](...args);
        },
      };
    });
    await h.run();
    assert.equal(h.saved().status, 'paused');
    assert.equal(h.saved().taskId, 'old');
    assert.equal(h.saved().phase, phase);
    denied = false;
    await h.run();
    assert.equal(h.saved(), null);
    assert.deepEqual(h.state.calls, []);
  });
}
