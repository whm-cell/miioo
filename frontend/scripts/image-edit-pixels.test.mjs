import assert from 'node:assert/strict';
import test from 'node:test';
import { exportInpaintMask, workbenchGeometry } from '../src/components/image-edit/ImageEditPixels.js';
import { editParameters } from '../src/api/CreationMediaEdit.js';
import { renderImageCropResult } from '../src/utils/imageCrop.js';

function canvasDocument(t, createElement) {
  const previous = globalThis.document;
  t.after(() => {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  });
  globalThis.document = { createElement };
}

test('裁剪、翻转以源图朝向导出 PNG，直传后只把结果资产交给轮次', async t => {
  const scales = [];
  const context = {
    scale(x, y) { scales.push([x, y]); },
    translate() {}, rotate() {}, drawImage() {},
  };
  canvasDocument(t, () => ({
    getContext: () => context,
    toBlob(callback, type) {
      assert.equal(type, 'image/png');
      callback(new Blob(['encoded'], { type }));
    },
  }));
  for (const mode of ['crop', 'flip']) {
    const crop = { x: 0, y: 0, width: mode === 'crop' ? 0.5 : 1, height: 1 };
    const { blob, width, height } = await renderImageCropResult({
      image: {}, imageWidth: 800, imageHeight: 600, crop, rotation: 90, flipX: mode === 'flip', panX: 0, panY: 0,
    });
    assert.deepEqual([width, height], [mode === 'crop' ? 300 : 600, 800]);
    const file = new File([blob], mode + '.png', { type: blob.type });
    const parameters = await editParameters('image.' + mode, { mode, file, outputSize: { width, height } }, async uploaded => {
      assert.equal(uploaded, file);
      return { assetId: mode + '-result' };
    });
    assert.deepEqual(parameters, { resultAssetId: mode + '-result' });
  }
  assert.deepEqual(scales, [[1, 1], [-1, 1]]);
});

test('扩图提交按预览缩放换算源像素，奇数边距各分一半', () => {
  const source = { width: 100, height: 70 };
  const canvas = { width: 135, height: 90 };
  assert.deepEqual(workbenchGeometry(source, canvas, 1), { left: 17, right: 18, top: 10, bottom: 10 });
  assert.deepEqual(workbenchGeometry(source, canvas, 0.9), { left: 25, right: 25, top: 15, bottom: 15 });
  assert.deepEqual(workbenchGeometry(source, canvas, 2), { left: 2, right: 3, top: 0, bottom: 0 });
});

test('扩图三倍临界值不会因四边舍入越界，空选区和超限比例不提交', () => {
  for (const source of [{ width: 999, height: 999 }, { width: 948, height: 1659 }]) {
    const { width, height } = source;
    const canvas = { width: width * Math.sqrt(3), height: height * Math.sqrt(3) };
    const { left, right, top, bottom } = workbenchGeometry(source, canvas, 1);
    assert.ok([left, right, top, bottom].every(edge => Number.isSafeInteger(edge) && edge >= 0));
    assert.equal(width + left + right, Math.floor(canvas.width));
    assert.equal(height + top + bottom, Math.floor(canvas.height));
    assert.ok((width + left + right) * (height + top + bottom) <= 3 * width * height);
    assert.throws(() => workbenchGeometry(source, { width: width + 0.9, height }, 1), /扩大画布/);
    assert.throws(() => workbenchGeometry(source, { width: width * 2, height: height * 2 }, 1), /3倍/);
  }
});

test('工作台蒙版只接受反转后 alpha < 128 的像素，按原图显示尺寸导出 PNG，分镜继续收 DataURL', async t => {
  const pixels = new Uint8ClampedArray([255, 255, 255, 0, 255, 255, 255, 127]);
  const source = {
    width: 1, height: 2,
    getContext: () => ({ getImageData: () => ({ data: pixels }) }),
  };
  assert.equal(await exportInpaintMask(source, true), null);
  const context = {
    fillRect(...args) { assert.deepEqual(args, [0, 0, 1, 2]); },
    drawImage(image, x, y) {
      assert.equal(this.globalCompositeOperation, 'destination-out');
      assert.equal(image, source);
      assert.deepEqual([x, y], [0, 0]);
    },
  };
  const output = {
    getContext: () => context,
    toDataURL: type => 'data:' + type + ';base64,AA==',
    toBlob(callback, type) {
      assert.equal(type, 'image/png');
      callback(new Blob([pixels], { type }));
    },
  };
  canvasDocument(t, () => output);
  assert.equal(await exportInpaintMask(source, false), 'data:image/png;base64,AA==');
  pixels[7] = 128;
  const file = await exportInpaintMask(source, true);
  assert.deepEqual([output.width, output.height], [1, 2]);
  assert.ok(file instanceof File);
  assert.equal(file.type, 'image/png');
  assert.equal(file.name, 'mask.png');
  assert.deepEqual(new Uint8ClampedArray(await file.arrayBuffer()), pixels);
  output.toBlob = callback => callback(null);
  await assert.rejects(exportInpaintMask(source, true), /蒙版生成失败/);
});
