import { imageFilename, imageSignature } from './MediaFormat.js';

const normalizedImage = Symbol('normalizedImage');

async function avifToPng(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(new Blob([file], { type: 'image/avif' }));
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!png?.size) throw new Error('PNG 编码失败');
    return png;
  } catch (cause) {
    throw new Error(`${file.name}：无法解码 AVIF 或转换为 PNG，请更换图片`, { cause });
  } finally {
    bitmap?.close();
  }
}

async function normalize(file) {
  const signature = await imageSignature(file);
  if (!signature) {
    if (!file.type && !/\.(png|jpe?g|webp|gif|avif|bmp|heic|heif|tiff?)$/i.test(file.name)) return file;
    throw new Error(`${file.name}：图片损坏或格式不受支持`);
  }
  if (signature === 'image/avif-sequence') throw new Error(`${file.name}：不支持动态 AVIF，请使用静态图片`);
  const data = signature === 'image/avif' ? await avifToPng(file) : file;
  const type = data === file ? signature : 'image/png';
  const name = imageFilename(file.name, type);
  if (data === file && file.type === type && file.name === name) return file;
  const result = new File([data], name, { type, lastModified: file.lastModified });
  result[normalizedImage] = result;
  return result;
}

export async function normalizeImageUpload(file) {
  if (file.type && !file.type.startsWith('image/')) return file;
  // Concurrent references to the same File share a single read and conversion.
  file[normalizedImage] ??= normalize(file).catch(error => {
    delete file[normalizedImage];
    throw error;
  });
  return file[normalizedImage];
}
