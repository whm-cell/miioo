import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { transformWithOxc } from 'vite';
import { useToastStore } from '../src/stores/toastStore.js';
import { dubbingSubmission } from '../src/utils/dubbingSubmission.js';

const file = new URL('../src/components/creation/CreationSubmissionStatus.jsx', import.meta.url);
const source = (await readFile(file, 'utf8')).replace(/^import .*;\n/gm, '').replace('export default function', 'function');
const { code } = await transformWithOxc(source, 'CreationSubmissionStatus.jsx', { jsx: { runtime: 'classic' } });

function submit(input) {
  let cleanup;
  const hooks = { useRef: current => ({ current }), useState: initial => [initial, () => {}],
    useEffect: effect => { cleanup = effect(); }, useToastStore };
  const Status = new Function(...Object.keys(hooks), code + '\nreturn CreationSubmissionStatus;')(...Object.values(hooks));
  Status({ submission: { state: 'submitting', requestId: 'submission', input } });
  const shown = useToastStore.getState().toast;
  cleanup?.();
  return shown;
}

test('两段和五段工作台计费提示都跨过提交和受理，不被通用提交提示覆盖或清空', () => {
  try {
    for (const count of [2, 5]) {
      const lines = Array.from({ length: count }, (_, i) => i % 2 ? '{sad}乙{/sad}' : '{happy}甲{/happy}');
      const speech = dubbingSubmission(lines.join(''), ['happy', 'sad'], [], true);
      assert.equal(speech.segments.length, count);
      useToastStore.getState().showToast('info', speech.billingHint);
      const hint = useToastStore.getState().toast;
      submit({ genType: 'dubbing', segments: speech.segments });
      assert.equal(useToastStore.getState().toast, hint);
      assert.equal(hint.message, '当前台词预计计费 ' + count + ' 笔');
    }
  } finally { useToastStore.getState().hideToast(); }
});

test('未分段的配音和其他生成仍显示通用提交提示，受理时正常清理', () => {
  for (const genType of ['dubbing', 'image', 'video']) {
    assert.equal(submit({ genType }).message, '正在提交，等待受理确认…');
    assert.equal(useToastStore.getState().toast, null);
  }
});
