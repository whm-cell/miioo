const ASSET_MODULES = new Set(['history', 'library', 'seedance', 'recycle']);

export function normalizeAssetModule(module) {
  return ASSET_MODULES.has(module) ? module : 'history';
}

export function readAssetWorkspaceQuery(search) {
  const query = new URLSearchParams(search);
  return { module: normalizeAssetModule(query.get('module')) };
}

export function assetWorkspacePath(module) {
  return `/workspace/assets?module=${normalizeAssetModule(module)}`;
}
