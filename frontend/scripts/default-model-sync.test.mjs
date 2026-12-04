import assert from 'node:assert/strict';
import test from 'node:test';
import { workbenchDefaultModel } from '../src/utils/WorkbenchParameters.js';

test('工作台当前类别的已启用偏好作为默认模型，聊天默认值不覆盖图片和视频', () => {
  const first = { modelRef: 'first', isDefault: true, preferences: [{ usage: 'chat', enabled: true, isDefault: true }] };
  const old = { modelRef: 'old-image', preferences: [{ usage: 'image', enabled: false, isDefault: true }] };
  const next = { modelRef: 'next-image', preferences: [{ usage: 'image', enabled: true, isDefault: true }] };
  const video = { modelRef: 'video', preferences: [{ usage: 'video', enabled: true, isDefault: true }] };
  assert.equal(workbenchDefaultModel([first, old, next, video], 'image'), next);
  assert.equal(workbenchDefaultModel([first, old, next, video], 'video'), video);
  assert.equal(workbenchDefaultModel([first, video], 'image'), first);
  assert.equal(workbenchDefaultModel([], 'image'), undefined);
});
