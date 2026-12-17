import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const mapperSource = await readFile(new URL('../src/components/subject/SubjectImageMappers.js', import.meta.url), 'utf8');

const { mapCandidateImages, sortSubjectImages } = new Function('normalizeImageUrl',
  mapperSource.replace(/^import .*;$/gm, '').replaceAll('export ', '') + '; return { mapCandidateImages, sortSubjectImages };'
)(value => value);

test('库导入、旧复制来源都不会借用主体提示词', () => {
  for (const input of [{ source: 'asset-library' }, { source: 'library_selected' }, { source_asset_id: 'source' }]) {
    const [image] = mapCandidateImages([{ ...input, prompt: '表单', displayPrompt: '主体默认值', input_prompt: '旧值' }]);
    assert.equal(image.prompt, undefined);
    assert.equal(image.input_prompt, undefined);
  }
});

test('主体候选只采用当次快照，编辑来源独立，生成完成时间不改变候选排序', () => {
  const generation = {
    modelName: '模型一', modelRef: 'internal', ratio: '3:2', resolution: '2K', generationMode: 'three_view',
    completedAt: '2026-01-01T00:00:00Z', references: [{ assetId: 'reference', role: 'reference_image' }],
  };
  const [created, edited] = mapCandidateImages([
    { id: 'c', generation, displayPrompt: '当时输入', prompt: '旧值', input_prompt: '旧值', createdAt: '2026-01-04T00:00:00Z' },
    { id: 'e', source: 'edited', generation: null, createdAt: '2026-01-02T00:00:00Z', model: '不可信', ratio: '1:1' },
  ]);
  assert.deepEqual(created.generation, generation);
  assert.deepEqual([created.prompt, created.input_prompt], ['当时输入', '当时输入']);
  assert.deepEqual([created.model, created.ratio, created.resolution], ['模型一', '3:2', '2K']);
  assert.equal(created.created_at, '2026-01-04T00:00:00Z');
  assert.equal(edited.detailSource, 'edited');
  assert.deepEqual([edited.model, edited.ratio], [undefined, undefined]);
  assert.deepEqual(sortSubjectImages([edited, created]), [created, edited]);
});

test('主体资产回填不透传画布或创作资产提示词', () => {
  const mapSubjectAssetsBlock = mapperSource.slice(
    mapperSource.indexOf('export function mapSubjectAssets'),
    mapperSource.indexOf('export function mapReferenceImages'),
  );
  assert.match(mapSubjectAssetsBlock, /prompt: null/);
  assert.match(mapSubjectAssetsBlock, /inputPrompt: null/);
  assert.doesNotMatch(mapSubjectAssetsBlock, /prompt: asset.prompt/);
});

test('主体详情只展示资产提示词，不回退当前主体表单', async () => {
  const source = await readFile(new URL('../src/components/subject/SubjectImageList.jsx', import.meta.url), 'utf8');
  assert.ok(source.includes('useSubjectImagePrompt(detailImages[detailIndex], mediaDetailOpen)'));
  assert.doesNotMatch(source, /promptText|selectedModel|selectedRatio|selectedResolution/);
  assert.ok(!source.includes('hidePromptForImportedSource'));
});

test('无图占位禁用详情与下载，删除后重开和切图取同一页面索引', async () => {
  const source = await readFile(new URL('../src/components/subject/SubjectImageList.jsx', import.meta.url), 'utf8');
  const condition = source.match(/const ready = (.*);/)[1];
  const ready = new Function('imageUrl', 'uploading', 'pending', 'return Boolean(' + condition + ')');
  assert.equal(ready(null, false, false), false);
  assert.equal(ready('/image', false, true), false);
  assert.equal(ready('/image', false, false), true);
  assert.match(source, /hovered && ready &&/);
  assert.match(source, /onActiveIndexChange=\{onOpenDetail\}/);
  assert.doesNotMatch(source, /selectedDetailIndex/);
});
