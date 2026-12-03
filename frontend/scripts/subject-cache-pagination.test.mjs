import assert from 'node:assert/strict';
import test from 'node:test';
import { mockFetch } from './lib/mio-contract-harness.mjs';
const { apiGetSubjectsPage, withSubjectPreviews } = await import('../src/api/subject.js');

const projectId = '33333333-3333-4333-8333-333333333333';
const assetId = '11111111-1111-4111-8111-111111111111';
const subject = { id: '22222222-2222-4222-8222-222222222222', kind: 'character', primaryCandidateId: 'candidate' };
const overview = { media: { subjects: [{ subjectId: subject.id, candidateId: 'candidate', assetId }] } };

test('一个主题类别全量读取，定稿预览从对应概况按资产编号签发', async () => {
  const calls = mockFetch([{ items: [subject] }, { assets: [{ assetId, available: true, thumbnailUrl: 'https://fixture.invalid/image' }], materials: [] }]);
  const page = await apiGetSubjectsPage(projectId, { type: 'character', overview });
  assert.equal(page.hasMore, false);
  assert.equal(page.nextOffset, null);
  assert.equal(page.list[0].imageUrl, 'https://fixture.invalid/image');
  assert.equal(calls[0].url, `/api/v1/drama-projects/${projectId}/subjects?kind=character`);
  assert.equal(calls[1].url, '/api/v1/assets/resolve');
});

test('概况比主体列表早时不会显示旧定稿，签名不可用保留当前原件编号', async () => {
  const calls = mockFetch([{ assets: [{ assetId, available: false }], materials: [] },
    { assets: [{ assetId, available: false }], materials: [] }]);
  const [latest] = await withSubjectPreviews(projectId, [subject], overview);
  const [changed] = await withSubjectPreviews(projectId, [{ ...subject, primaryCandidateId: 'new' }], overview);
  assert.equal(latest.primaryAssetId, assetId);
  assert.equal(latest.imageUrl, null);
  assert.equal(changed.primaryAssetId, null);
  assert.equal(changed.imageUrl, null);
  assert.equal(calls.length, 2);
});
