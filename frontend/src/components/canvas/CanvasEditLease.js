const validHolder = id => typeof id === 'string' && /^[0-9a-f]{64}$/.test(id);
export const isCanvasNetworkError = error => error.name !== 'AbortError'
  && (error.isNetworkError || error.status >= 500 || error.name === 'TypeError');

async function sha256Hex(token) {
  if (!crypto.subtle) return;
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

function newToken() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // 非安全上下文仍可用 getRandomValues 签发 UUIDv4，但不能计算交接摘要。
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

// 一个控制器只属于当前页面。每次离开 editing 后，旧 editor 永久失效。
export function createCanvasEditLease(canvasId, request, onChange, signedIn, options = {}) {
  const { getUserId, digest = sha256Hex, isHidden = () => false } = options;
  const key = `mio:canvas-edit-handoff:${canvasId}`;
  let userId;
  let state = { kind: 'acquiring' };
  // 回执丢失时先核实原令牌。只有首次确认后，下一次入场才是原地恢复。
  let pendingEntry = 'acquire';
  let disposed = false;
  let heartbeat;
  let inFlight;
  let lastToken, lastHolderId, lastConfirmedAt, expiresAt;
  const current = () => !disposed && signedIn();

  function consumeHandoff() {
    let handoff;
    try {
      const storage = options.storage ?? globalThis.sessionStorage;
      const value = storage?.getItem(key);
      storage?.removeItem(key);
      if (!value) return;
      handoff = JSON.parse(value);
    } catch {
      // 存储受限或内容损坏时，只能普通申请。
      return;
    }
    if (userId && userId === handoff?.userId && Number.isFinite(handoff.expiresAt)
      && Date.now() < handoff.expiresAt && validHolder(handoff.holderId)) return handoff.holderId;
  }

  function change(next) {
    clearInterval(heartbeat);
    state = next;
    onChange(next);
  }

  function release(token, keepalive = false) {
    void request(canvasId, { action: 'release', token }, { keepalive })
      .catch(error => console.warn('画布编辑权释放未确认', error.code || error.name));
  }

  function pause(reason) {
    change({ kind: 'verifying', reason, message: reason === 'network'
      ? '网络暂时不可用，已暂停保存' : '正在确认编辑权限…' });
  }

  async function confirm() {
    lastConfirmedAt = Date.now();
    expiresAt = lastConfirmedAt + 60_000;
    if (state.kind === 'editing') return;
    lastHolderId ??= await digest(lastToken);
    if (!current()) return;
    const editor = {
      token: lastToken, entry: pendingEntry,
      current: () => current() && state.editor === editor,
      lost(failedToken) {
        if (!editor.current() || (failedToken !== undefined && failedToken !== editor.token)) return;
        lastToken = undefined;
        pause('background');
        return verify();
      },
    };
    pendingEntry = 'reacquire';
    change({ kind: 'editing', editor });
    heartbeat = setInterval(() => verify(true), 20_000);
  }

  async function acquire(expectedHolderId) {
    const token = newToken();
    const body = expectedHolderId ? { action: 'takeover', token, expectedHolderId } : { action: 'acquire', token };
    lastHolderId = undefined;
    let result;
    try {
      result = await request(canvasId, body);
    } catch (error) {
      // 服务端可能已授予租约但回执丢失。下次先用本次令牌续约核实，不能直接重复申请。
      if (isCanvasNetworkError(error)) lastToken = token;
      throw error;
    }
    if (!current()) {
      if (result?.granted === true) release(token);
      return;
    }
    if (result?.granted === false && validHolder(result.holderId)) {
      change({ kind: 'readonly', holderId: result.holderId,
        message: pendingEntry === 'takeover' ? '持有人已变更，请重新确认' : '画布已在别处打开' });
      return;
    }
    if (result?.granted !== true) throw new Error('无法确认画布编辑权');
    lastToken = token;
    return confirm();
  }

  async function check() {
    if (lastToken) {
      const token = lastToken;
      const result = await request(canvasId, { action: 'renew', token });
      if (!current()) return;
      // 在途 renew 不能推翻较晚收到的写请求失权回执。
      if (token === lastToken) {
        if (result?.granted === true) return confirm();
        if (result?.granted !== false) throw new Error('无法确认画布编辑权');
        lastToken = undefined;
      }
    }
    if (state.reason !== 'background') pause('background');
    await acquire();
  }

  function fail(error) {
    if (!current()) return;
    if (isCanvasNetworkError(error)) {
      pause('network');
    } else {
      change({ kind: 'lost', message: error.message || '未取得编辑权' });
    }
  }

  function run(operation) {
    if (inFlight) return inFlight;
    inFlight = operation().catch(fail).finally(() => { inFlight = undefined; });
    return inFlight;
  }

  function verify(heartbeatTick = false) {
    if (!current() || (state.kind !== 'editing' && state.kind !== 'verifying')) return;
    if (inFlight) return inFlight;
    if (state.kind === 'editing' && (Date.now() - lastConfirmedAt < 15_000 || (!heartbeatTick && isHidden()))) return;
    return run(check);
  }

  function enter(takeover = false) {
    if (!current() || inFlight) return inFlight;
    if (!takeover && state.kind === 'acquiring') {
      userId = getUserId?.();
      change({ kind: 'acquiring' });
      return run(() => acquire(consumeHandoff()));
    }
    if (takeover && state.kind === 'readonly') {
      pendingEntry = 'takeover';
      const holder = state.holderId;
      pause('background');
      return run(() => acquire(holder));
    }
  }

  function dispose(keepalive = false) {
    if (disposed) return;
    disposed = true;
    clearInterval(heartbeat);
    if (lastToken) release(lastToken, keepalive);
  }

  return {
    enter, verify, fail,
    retry() {
      if (current() && state.kind === 'lost') pause('background');
      return verify();
    },
    offline() {
      if (current() && state.kind === 'editing') pause('network');
    },
    preparePageHide() {
      if (disposed) return;
      if ((state.kind === 'editing' || state.kind === 'verifying') && userId && validHolder(lastHolderId) && Date.now() < expiresAt) {
        try {
          const storage = options.storage ?? globalThis.sessionStorage;
          storage?.setItem(key, JSON.stringify({ userId, holderId: lastHolderId, expiresAt }));
        } catch {
          // 浏览器禁用存储时仍立即释放。
        }
      }
      dispose(true);
    },
    dispose,
  };
}
