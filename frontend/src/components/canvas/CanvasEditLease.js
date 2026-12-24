// A controller belongs to a single mounted page. Only its current editor may issue writes.
export function createCanvasEditLease(canvasId, request, onChange, signedIn) {
  let state = { kind: 'acquiring' };
  let disposed = false;
  let heartbeat;
  const current = () => !disposed && signedIn();

  function change(next) {
    clearInterval(heartbeat);
    state = next;
    onChange(next);
  }

  function release(token) {
    if (!signedIn()) return;
    void request(canvasId, { action: 'release', token }, { keepalive: true })
      .catch(error => console.warn('画布编辑权释放未确认', error.code || error.name));
  }

  function start(token, entry) {
    const editor = {
      token, entry,
      current: () => current() && state.editor === editor,
      lost(message = '编辑权已失效，已停止保存') {
        if (editor.current()) change({ kind: 'lost', message });
      },
    };
    change({ kind: 'editing', editor });
    let renewing = false;
    heartbeat = setInterval(async () => {
      if (renewing || !editor.current()) return;
      renewing = true;
      try {
        const result = await request(canvasId, { action: 'renew', token });
        if (!result.granted) editor.lost();
      } catch (error) {
        editor.lost(error.code === 'CANVAS_EDIT_LOST' ? undefined : '未能续期，已停止保存');
      } finally {
        renewing = false;
      }
    }, 20_000);
  }

  async function enter(takeover = false) {
    if (!current() || (takeover && state.kind !== 'readonly' && state.kind !== 'lost')) return;
    const holder = state.holderId;
    change({ kind: 'acquiring' });
    const token = crypto.randomUUID();
    try {
      const acquire = () => request(canvasId, { action: 'acquire', token });
      const take = expectedHolderId => request(canvasId, { action: 'takeover', token, expectedHolderId });
      let result = holder ? await take(holder) : await acquire();
      // A lost write does not disclose the new holder. Recheck before a confirmed takeover.
      if (current() && takeover && !holder && result.granted === false && result.holderId) {
        result = await take(result.holderId);
      }
      if (!current()) {
        if (result.granted) release(token);
        return;
      }
      if (result.granted === true) start(token, takeover ? 'takeover' : 'acquire');
      else if (result.granted === false && result.holderId) change({ kind: 'readonly', holderId: result.holderId,
        message: takeover ? '持有人已变更，请重新确认' : '其他页面正在编辑' });
      else throw new Error('无法确认画布编辑权');
    } catch (error) {
      if (current()) change({ kind: 'lost', message: error.message || '未取得编辑权' });
    }
  }

  return {
    enter,
    dispose() {
      if (disposed) return;
      disposed = true;
      clearInterval(heartbeat);
      if (state.kind === 'editing') release(state.editor.token);
    },
  };
}
