import test from 'node:test';
import assert from 'node:assert/strict';
import { toImageMediaUrl } from '../src/utils/ImageMediaUrl.js';

test('图片编辑保留历史媒体的原始编码路径、签名和片段', () => {
  const url = 'https://www.chengxvblog.top/media/origin/raw/a%20b.png?signature=a%2Bb#image';
  assert.equal(toImageMediaUrl(url), url);
});

test('本地、第三方和异常地址保持不变', () => {
  for (const url of [
    undefined, null, '', 'invalid-url', 'blob:http://localhost:5173/test',
    'data:image/png;base64,AAAA', '/uploads/a.png', '/media/origin/a.png',
    'https://example.com/media/origin/a.png',
    'https://www.chengxvblog.top.evil.test/media/origin/a.png',
    'http://www.chengxvblog.top/media/origin/a.png',
    'https://www.chengxvblog.top:8443/media/origin/a.png',
    'https://user:pass@www.chengxvblog.top/media/origin/a.png',
    'https://www.chengxvblog.top/uploads/a.png',
    'https://www.chengxvblog.top/media/origin/../../private/a.png',
  ]) assert.equal(toImageMediaUrl(url), url);
});
