import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hookFixture } from './lib/workbench-hook-harness.mjs';

async function audioDetail(t) {
  const audio = new EventTarget();
  const controls = [
    'CreationAudioTrack', 'MediaLoadStatus', 'CopyPromptButton', 'CreationDubbingPromptPreview',
    'CreationDetailScrollArea', 'CreationConversationPromptTags', 'DeletedTimeRow', 'CreationSaveAssetIcon',
    'Download', 'DeleteIcon', 'AddToCanvasButton', 'ConfirmDialog', 'Fragment', 'Tooltip',
    'CreationDetailEditIcon', 'CreationAudioEditIcon',
  ];
  let view;
  const modal = await hookFixture('../../src/components/creation/CreationAudioDetailModal.jsx', 'CreationAudioDetailModal', {
    ...Object.fromEntries(controls.map(name => [name, name])),
    getAuthSessionGeneration: () => 1,
    useModalSize: () => ({ width: 1200, height: 800, scale: 1 }),
    useMediaPlayback: () => ({ status: 'ready' }),
    stopVoicePreview() {},
    element(type, props, ...children) {
      if (type === 'audio') props.ref.current = audio;
      if (type === 'CreationConversationPromptTags') view.tag = props.extraTags.at(-1);
      const slider = children.findIndex(child => child?.props?.['aria-label'] === '音频进度');
      if (slider >= 0) {
        view.elapsed = children[slider - 1].children[0];
        view.progress = children[slider].props;
        view.total = children[slider + 1].children[0];
      }
      return { type, props, children };
    },
  });
  t.after(() => modal.unmount());
  function render() {
    view = {};
    modal.render({ audioUrl: 'fixture', prompt: 'test', showEditActions: false });
    return view;
  }
  render();
  return { audio, render };
}

test('音频详情总时长和标签均显示完整秒，分钟边界保持原格式', async t => {
  const { audio, render } = await audioDetail(t);
  for (const [duration, clock, label] of [
    [0.8, '0:00', '0s'],
    [1.8, '0:01', '1s'],
    [2, '0:02', '2s'],
    [59.9, '0:59', '59s'],
    [60, '1:00', '1m 00s'],
    [119.9, '1:59', '1m 59s'],
  ]) {
    audio.duration = duration;
    audio.dispatchEvent(new Event('loadedmetadata'));
    const { total, tag, progress } = render();
    assert.deepEqual([total, tag], [clock, label], String(duration));
    assert.equal(progress['aria-valuemax'], duration);
  }
  audio.dispatchEvent(new Event('emptied'));
  const { total, tag } = render();
  assert.deepEqual([total, tag], ['0:00', null]);
});

test('音频详情显示取整不影响进度小数或跳到实际结尾', async t => {
  const { audio, render } = await audioDetail(t);
  audio.duration = 1.8;
  audio.dispatchEvent(new Event('loadedmetadata'));
  audio.currentTime = 0.95;
  audio.dispatchEvent(new Event('timeupdate'));
  const { elapsed, progress } = render();
  assert.equal(elapsed, '0:00');
  assert.equal(progress['aria-valuenow'], 0.95);
  progress.onKeyDown({ key: 'End', preventDefault() {} });
  assert.equal(audio.currentTime, 1.8);
  assert.equal(render().progress['aria-valuenow'], 1.8);
});
