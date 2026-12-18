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

// Read the complete ftyp brand list without allocating a buffer of an untrusted box size.
// The four bytes after the major brand are the minor version, not a compatible brand.
async function avifSignature(blob, header) {
  const view = new DataView(header.buffer);
  const size = view.getUint32(0);
  const major = size === 1 ? 16 : 8;
  if (header.length < major + 8) return '';
  const end = size === 1 ? Number(view.getBigUint64(8)) : size || blob.size;
  if (end < major + 8 || end > blob.size || end % 4 !== 0) return '';

  let still = false;
  let bytes = header;
  for (let start = 0; start < end; start += bytes.length) {
    if (start) bytes = new Uint8Array(await blob.slice(start, Math.min(start + 65536, end)).arrayBuffer());
    for (let i = start ? 0 : major; i < bytes.length && start + i < end; i += 4) {
      if (start + i === major + 4) continue;
      const brand = String.fromCharCode(bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]);
      if (brand === 'avis') return 'image/avif-sequence';
      if (brand === 'avif') still = true;
    }
  }
  return still ? 'image/avif' : '';
}

export async function imageSignature(blob) {
  const bytes = new Uint8Array(await blob.slice(0, 32).arrayBuffer());
  const header = String.fromCharCode(...bytes);
  if (header.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (header.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (header.startsWith('RIFF') && header.startsWith('WEBP', 8)) return 'image/webp';
  if (/^GIF8[79]a/.test(header)) return 'image/gif';
  if (header.startsWith('ftyp', 4)) return avifSignature(blob, bytes);
  return '';
}

export function imageFilename(name, type) {
  const extension = CONTENT_TYPE_EXTENSIONS[type];
  return extension && type.startsWith('image/')
    ? name.replace(/\.(?:jpe?g|png|webp|avif|gif|bmp|heic|heif|tiff?)$/i, '') + extension
    : name;
}
