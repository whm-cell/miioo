import {
  assertAuthSessionGeneration, getAuthSessionGeneration, getCurrentAuthSignal, requestJson,
} from './request.js';
import { createSerialPolling } from '../utils/serialPolling.js';

function requestExample(path, options) {
  return requestJson('/api/v1/home-examples' + path, options).catch(error => {
    if (error.code === 'HOME_EXAMPLE_NOT_CONFIGURED') error.message = '该示例已下架，请刷新首页';
    else if (error.code === 'PROJECT_NOT_FOUND') error.message = '找不到示例领用任务，请重新领用';
    else if (error.status === 401) error.message = '请登录后再领用示例';
    else if (error.isNetworkError) error.message = '暂时无法连接示例服务，请稍后重试';
    throw error;
  });
}

export function apiGetHomeExamples({ signal } = {}) {
  return requestExample('', { signal, sessionScoped: false, anonymous: true });
}

function pollDramaClaim(jobId, signal, check) {
  return new Promise((resolve, reject) => {
    const polling = createSerialPolling({
      interval: 1000,
      pauseWhenHidden: false,
      task() {
        check();
        return requestExample('/claims/' + encodeURIComponent(jobId), { signal });
      },
      onResult(job) {
        check();
        if (job?.jobId !== jobId || job.slot !== 'drama') throw new Error('示例领用任务不匹配');
        if (job.status === 'pending' || job.status === 'running') return;
        stop();
        resolve(job);
      },
      onError(error) {
        stop();
        reject(error);
      },
    });
    function stop() {
      polling.stop();
      signal.removeEventListener('abort', onAbort);
    }
    function onAbort() {
      stop();
      reject(signal.reason);
    }
    signal.addEventListener('abort', onAbort, { once: true });
    polling.start();
  });
}

export async function apiClaimHomeExample(slot, { signal } = {}) {
  const generation = getAuthSessionGeneration();
  const scopedSignal = getCurrentAuthSignal(signal);
  const check = () => {
    scopedSignal.throwIfAborted();
    assertAuthSessionGeneration(generation);
  };
  let result = await requestExample('/' + encodeURIComponent(slot) + '/claim', {
    method: 'POST', body: {}, signal: scopedSignal,
  });
  check();
  if (result?.slot !== slot) throw new Error('示例项目类型不匹配');
  if (slot === 'drama' && result.status === 'pending') {
    if (typeof result.jobId !== 'string' || !result.jobId.trim()) throw new Error('缺少示例领用任务编号');
    result = await pollDramaClaim(result.jobId, scopedSignal, check);
    check();
    if (result.status === 'failed') {
      throw Object.assign(new Error('漫剧示例领用失败，请重试'), { code: result.errorCode });
    }
    if (result.status !== 'succeeded') throw new Error('示例领用任务状态异常');
  } else if (result.status !== 'ready') {
    throw new Error('示例领用状态异常');
  }
  if (typeof result.projectId !== 'string' || !result.projectId.trim()) throw new Error('缺少示例项目编号');
  return result.projectId;
}
