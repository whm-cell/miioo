// V1 写入日志、会话切换和缓存清理使用浏览器存储，测试只使用内存。
function storage() {
  const entries = new Map();
  return {
    get length() { return entries.size; },
    key: index => [...entries.keys()][index],
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
  };
}

export function offlineSession(t, setAuthSession, fetch) {
  globalThis.window = new EventTarget();
  globalThis.localStorage = storage();
  globalThis.sessionStorage = storage();
  t.after(() => {
    delete globalThis.window;
    delete globalThis.localStorage;
    delete globalThis.sessionStorage;
  });
  t.mock.method(globalThis, 'fetch', fetch);
  setAuthSession({ userId: t.name, sessionId: t.name });
}
