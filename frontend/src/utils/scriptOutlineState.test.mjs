import assert from 'node:assert/strict';
import test from 'node:test';
import { deriveScriptOutlineActionState, hasExtractedEpisodeStatus, hasUnpublishedStructureChanges } from './scriptOutlineState.js';

const publishedData = {
  scriptDesign: { storySynopsis: '远航', worldSetting: '海上' },
  subjects: [{ kind: 'character', name: '船长', displayRole: '主角', description: '领航' }],
  items: [
    { itemId: 'a', title: '起航', summary: '离港', text: '出发。' },
    { itemId: 'b', title: '返程', summary: '靠岸', text: '回家。' },
  ],
};
const structure = { revision: 9, publishedRevision: 3, data: structuredClone(publishedData), publishedData };
const changed = { ...structure, data: { ...publishedData, items: publishedData.items.slice(1) } };

test('修订递增、对象键序和展示字段变化均不代表业务内容变化', () => {
  const data = {
    scriptDesign: { worldSetting: '海上', storySynopsis: '远航' },
    subjects: [{ displayRole: '主角', description: '领航', name: '船长', kind: 'character' }],
    episodes: publishedData.items.map(({ itemId, title, summary, text }) =>
      ({ id: itemId, title, synopsis: summary, content: text, status: 'pending' })),
  };
  assert.equal(hasUnpublishedStructureChanges({ ...structure, data }), false);
  assert.equal(hasUnpublishedStructureChanges(structure), false);
  assert.equal(hasUnpublishedStructureChanges({ ...changed, publishedData: null }), false);
  assert.equal(hasUnpublishedStructureChanges(null), false);
});

test('同一修订号也逐项比较设定、名册、分集顺序、身份及正文，包括清空字段', () => {
  for (const edit of [
    data => { data.scriptDesign.worldSetting = '陆地'; },
    data => { data.subjects[0].displayRole = '配角'; },
    data => { data.subjects.push({ kind: 'scene', name: '港口' }); },
    data => data.items.reverse(),
    data => data.items.pop(),
    ...['itemId', 'title', 'summary', 'text'].map(field => data => { data.items[1][field] = ''; }),
  ]) {
    const data = structuredClone(publishedData);
    edit(data);
    assert.equal(hasUnpublishedStructureChanges({ ...structure, revision: 3, data }), true);
  }
});

test('只认可正式分集的四种已提取状态', () => {
  for (const status of ['extracted', 'storyboarded', 'editing', 'edited']) {
    assert.equal(hasExtractedEpisodeStatus([{ status: 'scripted' }, { status }]), true);
  }
  for (const episodes of [null, [], [{ status: 'draft' }, { status: 'scripted' }, { status: 'pending' }, {}]]) {
    assert.equal(hasExtractedEpisodeStatus(episodes), false);
  }
});

test('分镜导入、抽取中、已改动优先级独立于编辑开关及历史失败', () => {
  const input = { structure: changed, hasExtractedSubjects: true, isEditingOutline: true, hasPendingExtractionFailure: true };
  assert.deepEqual(deriveScriptOutlineActionState({ ...input, outlineType: 'storyboard', isExtracting: true }), { kind: 'storyboard' });
  assert.deepEqual(deriveScriptOutlineActionState({ ...input, stage: 'structured', isExtracting: true }),
    { kind: 'extracting', hideEpisodeActions: true });
  assert.deepEqual(deriveScriptOutlineActionState({ ...input, stage: 'structured' }), { kind: 'modified', hideEpisodeActions: false });
  assert.deepEqual(deriveScriptOutlineActionState({ ...input, stage: 'dialogue' }), { kind: 'dialogue_modified', hideEpisodeActions: false });
});

test('未改动的已提取项目可编辑或回锁，失败允许重试，首次提取不提前锁定', () => {
  const input = { structure, stage: 'dialogue', hasExtractedSubjects: true };
  assert.deepEqual(deriveScriptOutlineActionState(input), { kind: 'locked', hideEpisodeActions: true });
  assert.deepEqual(deriveScriptOutlineActionState({ ...input, isEditingOutline: true }),
    { kind: 'editing_clean', hideEpisodeActions: false });
  assert.deepEqual(deriveScriptOutlineActionState({ ...input, hasPendingExtractionFailure: true }),
    { kind: 'initial', hideEpisodeActions: false, isRetry: true });
  assert.deepEqual(deriveScriptOutlineActionState({ stage: 'published', structure, hasExtractedSubjects: false }),
    { kind: 'initial', hideEpisodeActions: false, isRetry: false });
  assert.equal(deriveScriptOutlineActionState({ ...input, structure: { data: publishedData } }).kind, 'locked');
});
