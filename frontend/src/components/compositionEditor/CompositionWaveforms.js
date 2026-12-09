/** 页面会话内的波形调度：不写工程Store，不影响保存与撤销。 */
export function createWaveformSession({ read, ensure, publish, isCurrent = () => true, interval = 2000, deadline = 300000, concurrency = 4 }) {
  const jobs = new Map();
  let stopped = false;
  let running = 0;
  const alive = (job) => !stopped && isCurrent() && jobs.get(job.id) === job && !job.controller.signal.aborted;
  const beforeDeadline = (job) => Date.now() < job.expires;
  const emit = (job, value, error) => { if (alive(job)) publish(job.id, value, error); };

  function finish(job) {
    if (job.state === 'running') running--;
    job.state = 'done';
    clearTimeout(job.timer);
    clearTimeout(job.timeout);
  }

  function complete(job, value, error) {
    finish(job);
    emit(job, value, error);
    pump();
  }

  function cancel(job) {
    finish(job);
    job.controller.abort();
  }

  function pump() {
    if (stopped || !isCurrent()) return;
    for (const job of jobs.values()) {
      if (running >= concurrency) break;
      if (job.state !== 'queued' || !beforeDeadline(job)) continue;
      job.state = 'running';
      running++;
      void run(job);
    }
  }

  async function run(job) {
    if (job.retry) {
      try {
        await ensure(job.id, job.controller.signal);
        job.retry = false;
      } catch {
        if (alive(job) && beforeDeadline(job)) complete(job, { status: 'failed' });
        return;
      }
    }
    if (!alive(job) || !beforeDeadline(job)) return;
    let result;
    try {
      result = await read(job.id, job.controller.signal);
    } catch (error) {
      if (!alive(job) || !beforeDeadline(job)) return;
      if (error?.status !== 429) {
        complete(job, { status: 'failed' }, error);
        return;
      }
      running--;
      job.state = 'waiting';
      job.timer = setTimeout(() => {
        if (!alive(job)) return;
        job.state = 'queued';
        pump();
      }, interval);
      pump();
      return;
    }
    if (!alive(job) || !beforeDeadline(job)) return;
    if (result.status !== 'pending') {
      complete(job, result);
      return;
    }
    emit(job, result);
    job.timer = setTimeout(() => { if (alive(job)) void run(job); }, interval);
  }

  function add(id, retry = false) {
    if (stopped || !isCurrent()) return;
    const previous = jobs.get(id);
    if (previous && (!retry || previous.state !== 'done')) return;
    const job = { id, retry, controller: new AbortController(), state: 'queued', expires: Date.now() + deadline };
    jobs.set(id, job);
    job.timeout = setTimeout(() => {
      emit(job, { status: 'timeout' });
      cancel(job);
      pump();
    }, deadline);
    emit(job, { status: 'pending' });
  }

  return {
    sync(ids) {
      const wanted = new Set(ids);
      for (const [id, job] of jobs) if (!wanted.has(id)) {
        cancel(job);
        jobs.delete(id);
      }
      for (const id of wanted) add(id);
      pump();
    },
    retry(id) {
      add(id, true);
      pump();
    },
    stop() {
      stopped = true;
      for (const job of jobs.values()) cancel(job);
      jobs.clear();
    },
  };
}
