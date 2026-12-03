import { readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const sourceFiles = readdirSync(join(root, 'src'), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && ['.js', '.jsx'].includes(extname(entry.name)))
  .map((entry) => join(entry.parentPath, entry.name))
  .sort();
const rules = [
  { files: ['.env', '.env.production'].map((file) => join(root, file)), terms: ['VITE_DECRYPTION_KEY', 'miiooai.com'] },
  { files: [join(root, 'vite.config.js')], terms: ['miiooai.com', 'chengxvblog.top'] },
  {
    files: sourceFiles,
    terms: [
      'chengxvblog.top', '/api/admin/', '/api/users/admin/',
      /localStorage\.getItem\(\s*['"`]token['"`]\s*\)/,
      '/api/auth/refresh', '/api/auth/send-code', '/api/auth/verify-code-login',
      '/api/providers/oneclick', '/api/api-config/', '/api/community/qr-config',
      '/api/users/me', /\/api\/assets\/(?:restore|\$\{[^}]+\}\/restore)/,
      'VITE_DECRYPTION_KEY', 'miiooai.com', 'refresh_token', 'OnelinkAuthorize',
      '/api/auth/wechat/qrcode', '/api/auth/wechat/poll/', '/api/auth/wechat/callback/complete',
      '/api/auth/wechat/confirm', '/api/live-materials/',
      '/api/creation/', '/api/voices/', '/api/llm/chat', 'recording_text', 'image_count',
      '/api/user-styles', '/api/project-templates', '/api/assets/batch-delete',
      '/api/canvas-documents', '/api/canvas-asset-library', '/api/canvas-assets', 'migrate-legacy', 'creation_session_id',
    ],
  },
  {
    files: sourceFiles.filter(file => {
      const path = relative(root, file);
      return [join('src', 'api', 'creation.js'), join('src', 'pages', 'CreationPage.jsx'),
        join('src', 'components', 'assets', 'AssetPickerData.js')].includes(path)
        || path.startsWith(join('src', 'components', 'creation') + sep);
    }),
    terms: ['provider_params', 'creation_session_id'],
  },
  {
    files: sourceFiles.filter(file => {
      const path = relative(root, file);
      return path === join('src', 'pages', 'AssetsPage.jsx') || path.startsWith(join('src', 'components', 'assets') + sep);
    }),
    terms: ['/api/assets/batch-delete', 'apiRemoveAssets', 'apiBatchDeleteAssets'],
  },
  {
    files: ['src/components/AssetPickerModal.jsx', 'src/components/creation/CreationAssetPickerModal.jsx'].map(file => join(root, file)),
    terms: ['apiListCreationImages', 'apiListCreationVideos', 'apiListCreationAudios', 'apiGetAssetsPage', 'apiGetProjects', 'CanvasAssetPickerPanel'],
  },
];

const violations = [];
for (const { files, terms } of rules) {
  for (const file of files) {
    const path = relative(root, file);
    const lines = readFileSync(file, 'utf8').split('\n');
    for (const [index, line] of lines.entries()) {
      for (const term of terms) {
        const matched = typeof term === 'string' ? line.includes(term) : term.test(line);
        if (matched) violations.push(`${path}:${index + 1} 命中 ${term}`);
      }
    }
  }
}

if (violations.length) {
  console.error('Mio 迁移检查失败');
  for (const violation of violations) console.error(violation);
  process.exitCode = 1;
} else {
  console.log('Mio 迁移检查通过');
}
