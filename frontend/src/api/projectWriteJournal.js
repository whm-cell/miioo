import { requestJson, getAuthSessionUserId, getAuthSessionGeneration, assertAuthSessionGeneration } from './request.js';

const memory = new Map();
const running = new Map();
export function readProjectWrite(scope) {
  const owner = getAuthSessionUserId();
  if (!owner) return null;
  const key = 'mio:project-write:' + encodeURIComponent(owner) + ':' + scope;
  let record = memory.get(key);
  try { record = JSON.parse(sessionStorage.getItem(key)) || record; } catch { /* 存储不可用保留内存结果 */ }
  return record ? structuredClone(record) : null;
}
// 仅主体生成需要跨挂载交接。内存中的编号可能比 sessionStorage 更新（写盘失败）。
function subjectRecord(key) {
  if (memory.has(key)) return memory.get(key);
  let raw;
  try { raw = sessionStorage.getItem(key); } catch { return null; }
  if (!raw) return null;
  return JSON.parse(raw);
}

export function subjectWriteIds() {
  const prefix = 'mio:project-write:' + encodeURIComponent(getAuthSessionUserId()) + ':subject-generation:';
  const keys = new Set(memory.keys());
  try {
    for (let i = 0; i < sessionStorage.length; i++) keys.add(sessionStorage.key(i));
  } catch { /* 仍可找回本页内存中的任务 */ }
  return [...keys].filter(key => key?.startsWith(prefix)).map(key => key.slice(prefix.length));
}

export function readSubjectWrite(scope, projectId) {
  const owner = getAuthSessionUserId();
  if (!owner) return null;
  const key = 'mio:project-write:' + encodeURIComponent(owner) + ':' + scope;
  const record = subjectRecord(key);
  if (!record?.body && !record?.taskId) return null;
  if (!record.body) throw new Error('原生成任务缺少请求记录');
  if (record.projectId && record.projectId !== projectId) return null;
  const { body, requestId, taskId, recovery } = record;
  const input = JSON.parse(record.fingerprint);
  if ((!record.projectId && scope.startsWith('subject-generation:'))
    || !input?.model || typeof requestId !== 'string' || !requestId.trim() || body.requestId !== requestId
    || !Number.isSafeInteger(body.baseRevision) || body.baseRevision < 1
    || typeof body.modelRef !== 'string' || !body.modelRef.trim()
    || (taskId != null && (typeof taskId !== 'string' || !taskId.trim()))
    || (record.operation && record.operation !== taskId)) {
    throw new Error('无法核验原生成请求，请先核对原任务');
  }
  // 未编号的旧批量日志仍可核对原批主体，但缺少完整冻结记录时不得续发。
  const frozen = record.projectId === projectId && recovery && record.frozenBody === JSON.stringify(body);
  return structuredClone({ scope, projectId, ownerId: owner, requestId, input, taskId, recovery, body, frozen });
}

function removeSubjectWrite(key, requestId) {
  if (subjectRecord(key)?.requestId !== requestId) return;
  memory.delete(key);
  try {
    if (JSON.parse(sessionStorage.getItem(key))?.requestId === requestId) sessionStorage.removeItem(key);
  } catch { memory.set(key, null); }
}

export function finishSubjectWrite({ scope, ownerId, taskId, requestId }) {
  if (!scope || !taskId || ownerId !== getAuthSessionUserId()) return;
  const key = 'mio:project-write:' + encodeURIComponent(ownerId) + ':' + scope;
  if (subjectRecord(key)?.taskId === taskId) removeSubjectWrite(key, requestId);
}

export function runProjectWrite(scope, input, execute, subject) {
  const owner = getAuthSessionUserId();
  if (!owner) return Promise.reject(new Error('请登录后再操作'));
  const key = 'mio:project-write:' + encodeURIComponent(owner) + ':' + scope;
  const generation = getAuthSessionGeneration();
  const activeKey = generation + ':' + key;
  const fingerprint = JSON.stringify(input);
  if (running.has(activeKey)) {
    const active = running.get(activeKey);
    return active.fingerprint === fingerprint ? active.task : Promise.reject(new Error('上一次操作仍在处理中，请稍后重试'));
  }
  let record;
  if (subject) {
    record = subjectRecord(key);
    // 旧版可能在模型或版本预读时就落了临时记录，此时还没有生成请求。
    if (record && !record.body && !record.taskId) record = null;
    if (subject.confirmedRequestId) {
      if (!record?.body || record.requestId !== subject.confirmedRequestId || record.projectId !== subject.projectId
        || record.frozenBody !== JSON.stringify(record.body) || record.taskId) {
        return Promise.reject(new Error('原请求已变化，请重新核对任务'));
      }
    } else if (record?.body && (!record.taskId || record.projectId !== subject.projectId)) {
      return Promise.reject(new Error('上一次生成尚未确认，请先核对原请求'));
    }
  } else {
    record = memory.get(key);
    try { record = JSON.parse(sessionStorage.getItem(key)) || record; } catch { /* 存储不可用时保留内存保护 */ }
  }
  if (record && record.fingerprint !== fingerprint) return Promise.reject(new Error('上一次操作结果尚未确认，请先使用原输入重试'));
  record ||= { fingerprint, requestId: crypto.randomUUID() };
  const save = () => {
    assertAuthSessionGeneration(generation);
    if (subject) {
      record.projectId = subject.projectId;
      if (record.body && !record.frozenBody) record.frozenBody = JSON.stringify(record.body);
    }
    memory.set(key, record);
    try { sessionStorage.setItem(key, JSON.stringify(record)); } catch { /* 同上 */ }
  };
  const remove = () => {
    if (subject) return removeSubjectWrite(key, record.requestId);
    memory.delete(key);
    try { sessionStorage.removeItem(key); } catch { /* 同上 */ }
  };
  if (!subject) save();
  const task = Promise.resolve().then(async () => {
    assertAuthSessionGeneration(generation);
    try {
      const result = await execute(record, save);
      assertAuthSessionGeneration(generation);
      if (!subject?.keep) remove();
      return result;
    } catch (error) {
      if (subject) {
        // 只有本次首次提交的明确拒单能释放意图，续办被限流不能证明首次未受理。
        const refused = (error.status === 429 && error.code === 'RATE_LIMITED')
          || (error.status === 409 && error.code === 'REVISION_CONFLICT')
          || (error.status === 400 && ['INPUT_INVALID', 'IMAGE_INPUT_INVALID'].includes(error.code));
        if (!record.body || (!record.taskId && !subject.confirmedRequestId && refused)) remove();
        else if (!record.taskId) error.submissionUnknown = true;
        throw error;
      }
      // 明确未受理的业务拒绝允许修正；网络、超时和服务错误保留原请求。
      if (generation === getAuthSessionGeneration() && error.status >= 400 && error.status < 500
        && ![408, 429].includes(error.status) && (!record.operation || error.operationTerminal)) remove();
      throw error;
    }
  }).finally(() => running.delete(activeKey));
  running.set(activeKey, { task, fingerprint });
  return task;
}
export function createProjectResource(scope, path, fields, requestId) {
  return runProjectWrite(scope, { ...fields, ...(requestId ? { requestId } : {}) }, async record => {
    const result = await requestJson(path, { method: 'POST', body: { ...fields, requestId: requestId || record.requestId } });
    if (!result?.id || !Number.isSafeInteger(result.revision) || result.revision < 1) throw new Error('创建结果尚未确认，请使用原输入重试');
    return result;
  });
}
