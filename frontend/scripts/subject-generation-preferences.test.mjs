import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../src/utils/SubjectGenerationPreferences.js',import.meta.url),'utf8').replaceAll('export ','');
function setup(storage=new Map()) {
 return new Function('localStorage',source+';return {readSubjectGenerationPreferences,saveSubjectGenerationPreferences};')({getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value)});
}
test('账号项目主体完全隔离，重新加载恢复本人选项，不保存提示词',()=>{
 const disk=new Map(),api=setup(disk);
 api.saveSubjectGenerationPreferences('a','p','s',{model:'m',ratio:'16:9',resolution:'2K',prompt:'不应保存'});
 for(const ids of [['b','p','s'],['a','q','s'],['a','p','t'],[null,'p','s']]) assert.deepEqual(api.readSubjectGenerationPreferences(...ids),{});
 assert.deepEqual(setup(disk).readSubjectGenerationPreferences('a','p','s'),{model:'m',ratio:'16:9',resolution:'2K'});
 assert.equal([...disk.values()].some(value=>value.includes('不应保存')),false);
});
test('损坏存储读取回退，缺账号不得写入',()=>{
 const api=setup(new Map());assert.throws(()=>api.saveSubjectGenerationPreferences(null,'p','s',{model:'m'}));
});

import { after } from 'node:test';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';

const server = await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: 'custom' });
after(() => server.close());
const { subjectImageSelection } = await server.ssrLoadModule('/src/api/SubjectGeneration.js');

test('已下架模型的偏好回填到默认模型，auto 清空旧画面比例，不影响其他主体', () => {
  const disk = new Map();
  const api = setup(disk);
  const previous = { model: 'old', ratio: '1:1', resolution: '2K' };
  for (const id of ['s', 't']) api.saveSubjectGenerationPreferences('a', 'p', id, previous);
  const options = [{ value: 'first', resolutions: ['4K'], ratios: ['1:1'] },
    { value: 'active', is_default: true, resolutions: ['auto'], ratios: [] }];
  const selected = subjectImageSelection(options, setup(disk).readSubjectGenerationPreferences('a', 'p', 's'));
  assert.deepEqual([selected.model, selected.resolution, selected.ratio], ['active', 'auto', '']);
  assert.deepEqual(api.readSubjectGenerationPreferences('a', 'p', 't'), previous);
});

test('切换型号时合法比例独立保留，换回旧型号沿用当前有效值', () => {
  const api = setup();
  api.saveSubjectGenerationPreferences('a', 'p', 's', { model: 'a', resolution: '4K', ratio: '9:16' });
  const models = [{ value: 'a', resolutions: ['1K', '4K'], ratios: ['1:1', '9:16'] },
    { value: 'b', resolutions: ['3K'], ratios: ['16:9', '9:16'] }];
  const original = subjectImageSelection(models, api.readSubjectGenerationPreferences('a', 'p', 's'));
  const changed = subjectImageSelection(models, { ...original, model: 'b' });
  assert.deepEqual([changed.model, changed.resolution, changed.ratio], ['b', '3K', '9:16']);
  const back = subjectImageSelection(models, { ...changed, model: 'a' });
  assert.deepEqual([back.model, back.resolution, back.ratio], ['a', '1K', '9:16']);
});
