export const CONTENT_TYPE_EXTENSIONS = {
  'application/zip': '.zip',
  'audio/aac': '.aac',
  'audio/flac': '.flac',
  'audio/m4a': '.m4a',
  'audio/mp3': '.mp3',
  'audio/mpeg': '.mp3',
  'audio/ogg': '.ogg',
  'audio/wav': '.wav',
  'audio/webm': '.webm',
  'image/avif': '.avif',
  'image/gif': '.gif',
  'image/heic': '.heic',
  'image/heif': '.heif',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
};

// Only inspect the first file header. AVIF sequence brands take priority over compatible still brands.
export async function imageSignature(blob) {
  const bytes = new Uint8Array(await blob.slice(0, 32).arrayBuffer());
  const header = String.fromCharCode(...bytes);
  if (header.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (header.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (header.startsWith('RIFF') && header.startsWith('WEBP', 8)) return 'image/webp';
  if (/^GIF8[79]a/.test(header)) return 'image/gif';
  if (header.startsWith('ftyp', 4)) {
    const size = new DataView(bytes.buffer).getUint32(0);
    const brands = [header.slice(8, 12)];
    for (let offset = 16; offset + 4 <= Math.min(size, header.length); offset += 4) {
      brands.push(header.slice(offset, offset + 4));
    }
    if (brands.includes('avis')) return 'image/avif-sequence';
    if (brands.includes('avif')) return 'image/avif';
  }
  return '';
}

export function imageFilename(name, type) {
  const extension = CONTENT_TYPE_EXTENSIONS[type];
  return extension && type.startsWith('image/') ? name.replace(/\.[a-z0-9]{1,8}$/i, '') + extension : name;
}
