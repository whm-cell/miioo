import { registerHooks } from 'node:module';
import { extname } from 'node:path';

const sourceRoot = new URL('../../src/', import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    // Browser entry points use Vite's extensionless relative imports.
    if (context.parentURL?.startsWith(sourceRoot) && specifier.startsWith('.') && !extname(specifier)) {
      return nextResolve(specifier + '.js', context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (!url.startsWith(sourceRoot) || !url.endsWith('.js')) return result;
    const source = Buffer.from(result.source).toString().replaceAll('import.meta.env', '({ VITE_API_BASE_URL: "", VITE_USE_MOCK: "false" })');
    return { ...result, source };
  },
});

export function storage(entries = []) {
  const values = new Map(entries);
  return {
    get length() { return values.size; },
    key: (index) => [...values.keys()][index],
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

globalThis.localStorage = storage([
  ['token', 'retired-example'], ['refresh_token', 'retired-example'],
  ['refresh_token_backup', 'keep'], ['playback_token', 'keep'], ['preference', 'keep'],
]);
globalThis.sessionStorage = storage();
globalThis.window = new EventTarget();
globalThis.fetch = () => { throw new Error('测试未提供模拟响应'); };

export const request = await import('../../src/api/request.js');
export const cache = await import('../../src/utils/cache.js');

export function mockFetch(handlers) {
  const calls = [];
  globalThis.fetch = (url, options) => {
    const call = { url, options };
    calls.push(call);
    const handler = handlers[calls.length - 1];
    if (calls.length > handlers.length) throw new Error(`测试收到额外请求 ${options.method ?? 'GET'} ${url}`);
    if (typeof handler === 'function') return handler(call);
    return Response.json(handler);
  };
  return calls;
}

export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((finish, fail) => { resolve = finish; reject = fail; });
  return { promise, resolve, reject };
}
