import test from 'node:test';
import assert from 'node:assert/strict';
import { toVideoMediaUrl } from '../src/utils/VideoMediaUrl.js';

test('视频抽帧保留历史媒体地址、查询参数与片段', () => {
  const url = 'https://www.chengxvblog.top/media/origin/raw/video.mp4?token=test%2Bvalue#t=1';
  assert.equal(toVideoMediaUrl(url), url);
});

test('不改写第三方、其他路径、本地地址和异常输入', () => {
  for (const url of [
    undefined, null, '', 'blob:http://localhost:5173/test', 'data:video/mp4;base64,AAAA',
    '/media/origin/test.mp4',
    'https://example.com/media/origin/test.mp4',
    'https://www.chengxvblog.top.evil.test/media/origin/test.mp4',
    'https://www.chengxvblog.top/uploads/test.mp4',
    'https://www.chengxvblog.top:8443/media/origin/test.mp4',
    'https://user:pass@www.chengxvblog.top/media/origin/test.mp4',
    'invalid-url',
  ]) assert.equal(toVideoMediaUrl(url), url);
});

test('剪辑音频使用原始地址', () => {
  const audio = 'https://www.chengxvblog.top/media/origin/bucket/raw/creation/audio/test.mp3';
  assert.equal(toVideoMediaUrl(audio), audio);
});
