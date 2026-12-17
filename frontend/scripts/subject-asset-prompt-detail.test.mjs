import test from 'node:test';
import assert from 'node:assert/strict';
import { readSubjectImagePrompt, getSubjectImagePromptAssetId } from '../src/components/subject/SubjectImagePrompt.js';

test('读取真实资产提示词，不拼接名称描述', () => {
  assert.equal(readSubjectImagePrompt({ name: '主体', description: '描述', prompt: '猫咪吃饭' }), '猫咪吃饭');
  assert.equal(readSubjectImagePrompt({ name: '主体', description: '描述' }), '');
  assert.equal(readSubjectImagePrompt({ input_prompt: '', prompt: '旧提示词' }), '');
  assert.equal(readSubjectImagePrompt({ metadata_json: JSON.stringify({ input_prompt: '原始输入' }) }), '原始输入');
  assert.equal(readSubjectImagePrompt({ metadata_json: '损坏数据' }), '');
});
test('导入图片区分源资产和副本，普通生成图不误用候选编号', () => {
  assert.equal(getSubjectImagePromptAssetId({ id: 'candidate', assetId: 'copy', sourceAssetId: 'original' }), 'original');
  assert.equal(getSubjectImagePromptAssetId({ id: 'candidate', assetId: 'asset', detailSource: 'asset-library' }), 'asset');
  assert.equal(getSubjectImagePromptAssetId({ id: 'candidate', detailSource: 'ai-generated' }), null);
});

test('库导入不拿文件信息或当前主体输入充当提示词，切回生成或编辑图立即展示自身输入', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../src/components/subject/UseSubjectImagePrompt.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /apiGetAssetDetail/);
  const prompt = new Function('getSubjectImagePromptAssetId', 'readSubjectImagePrompt',
    source.slice(source.indexOf('export default function')).replace('export default ', '') + ';return useSubjectImagePrompt;'
  )(getSubjectImagePromptAssetId, readSubjectImagePrompt);
  const imported = { detailSource: 'asset-library', prompt: '当前主体', assetId: 'copy' };
  assert.equal(prompt(imported, true), '');
  assert.equal(prompt({ ...imported, assetId: null }, true), '');
  assert.equal(prompt({ sourceAssetId: 'original', input_prompt: '借用' }, true), '');
  assert.equal(prompt({ detailSource: 'edited', sourceAssetId: 'original', prompt: '编辑' }, true), '编辑');
  assert.equal(prompt({ detailSource: 'ai-generated', prompt: '生成' }, true), '生成');
  assert.equal(prompt({ prompt: '已关闭' }, false), '');
});
