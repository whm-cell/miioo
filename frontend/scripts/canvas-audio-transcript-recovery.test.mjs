import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvasNode } from '../src/components/canvas/canvasNodeUtils.js';
import { applyCanvasNodeState, restoreCanvasNodeStates } from '../src/components/canvas/CanvasServerResults.js';
import { resolveCanvasDocumentAssets } from '../src/components/canvas/CanvasAssetResolver.js';
import { readCanvasDocument, serializeCanvasDocument } from '../src/components/canvas/CanvasDocument.js';
import { getCanvasAudioTranscript } from '../src/components/canvas/CanvasAssets.js';

const uuid = (n) => `76000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const audio = createCanvasNode('audio', { x: 0, y: 0 }, 'voice');

test('配音从当前输出和 resolver 恢复台词，提示词变化不修改旧录音台词', async () => {
  audio.data.prompt = '新提示词';
  const document = serializeCanvasDocument([audio]);
  const currentResult = { resultId: uuid(11), index: 0, assetId: uuid(2), transcript: '原台词' };
  const states = [{ nodeId: audio.id, currentResultId: currentResult.resultId, currentResult, outputVersion: 3, usedInputs: [] }];
  const [restored] = await resolveCanvasDocumentAssets(uuid(1), restoreCanvasNodeStates(readCanvasDocument(document).nodes, states),
    async (payload) => {
      assert.deepEqual(payload.assetIds, [uuid(2)]);
      return { assets: [{ assetId: uuid(2), available: true, originalUrl: 'https://cos.example/audio', transcript: '原台词' }], materials: [] };
    });
  assert.equal(restored.data.transcript, '原台词');
  assert.equal(getCanvasAudioTranscript(restored.data.asset, restored.data.nodeResults), '原台词');
  assert.equal(restored.data.prompt, '新提示词');
  assert.doesNotMatch(JSON.stringify(document), /原台词|https:/);
});

test('切换配音只使用当前结果的台词，缺失时不用旧台词或提示词填充', () => {
  const assetId = uuid(2);
  const prior = { resultId: uuid(11), index: 0, assetId, transcript: '原台词' };
  const first = applyCanvasNodeState(audio, { nodeId: audio.id, currentResultId: prior.resultId,
    currentResult: prior, outputVersion: 1, usedInputs: [] });
  const next = { resultId: uuid(12), index: 0, assetId: uuid(3) };
  const selected = applyCanvasNodeState(first, { nodeId: audio.id, currentResultId: next.resultId,
    currentResult: next, outputVersion: 2, usedInputs: [] });
  assert.equal(selected.data.transcript, '');
});
