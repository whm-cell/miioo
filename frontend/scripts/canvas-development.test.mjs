import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../src/api/CanvasDevelopment.js', import.meta.url), 'utf8');
const load = async (env) => import('data:text/javascript,' + encodeURIComponent(source.replaceAll('import.meta.env', JSON.stringify(env))));

test('开发和生产默认关闭画布模拟，生产不能显式开启', async () => {
  for (const environment of [{ DEV: true }, { DEV: true, VITE_CANVAS_DEV_MOCK: 'false' },
    { DEV: false, VITE_CANVAS_DEV_MOCK: 'true' }]) {
    assert.equal((await load(environment)).canvasDevelopmentEnabled, false);
  }
  assert.equal((await load({ DEV: true, VITE_CANVAS_DEV_MOCK: 'true' })).canvasDevelopmentEnabled, true);
});

test('真实画布超时不从服务端 API 降级到开发模拟', async () => {
  const api = await readFile(new URL('../src/api/canvas.js', import.meta.url), 'utf8');
  assert.doesNotMatch(api, /CanvasDevelopment|DevelopmentCanvas/);
});
