/**
 * @file AssetsPage.jsx
 * @structure-index
 *
 *   AssetsPage 资产 Tab、存储用量与业务面板组合 L19
 *   AssetHistoryPanel、PersonalLibraryPanel、AssetRecycleBinPanel 处理各自的读取和操作
 *   2026-12-02 个人库替换占位，共享刷新版本；上传队列保留于当前账号的资产页
 *   2026-12-02 W5 生成历史和个人库共享目标画布导航。
 *   2026-12-18 超清完成后按账号刷新生成历史和存储用量。
 */
import { useEffect, useReducer } from 'react';
import { Button } from '../components/ui';
import {
  AssetHistoryPanel, AssetRecycleBinPanel, AssetStorageUsage, AssetsModuleTabBar, EmptyAssetState, SeedanceAssetLibraryPanel,
} from '../components/assets';
import PersonalLibraryPanel from '../components/assets/PersonalLibraryPanel';
import useAssetSessionGeneration from '../components/assets/useAssetSessionGeneration';

export default function AssetsPage({
  ownerId, module, onModuleChange, onLogin, storageUsage, storageError, onRefreshStorage,
  onDownload, downloading, onOpenCanvas,
}) {
  const [revision, refreshLists] = useReducer(value => value + 1, 0);
  const sessionGeneration = useAssetSessionGeneration();
  useEffect(() => {
    if (!ownerId) return;
    const onSaved = ({ detail }) => {
      if (detail.ownerId !== ownerId || detail.type !== 'video') return;
      refreshLists();
      onRefreshStorage();
    };
    window.addEventListener('miioo:video-edit-saved', onSaved);
    return () => window.removeEventListener('miioo:video-edit-saved', onSaved);
  }, [ownerId, onRefreshStorage]);
  const panelClass = key => module === key ? 'flex min-h-[0px] flex-1 flex-col' : 'hidden';

  return (
    <div className="flex h-full min-w-[0px] flex-1 flex-col overflow-hidden pr-[24px] pb-[24px]">
      <div className="flex min-h-[0px] flex-1 flex-col overflow-hidden rounded-large border border-surface-border-content bg-surface-content-area">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-[16px] gap-y-[4px] border-b border-stroke-normal px-[24px] py-[8px]">
          <AssetsModuleTabBar active={module} onChange={onModuleChange} />
          {ownerId && <AssetStorageUsage usage={storageUsage} error={storageError} onRetry={onRefreshStorage} />}
        </div>
        {!ownerId && (
          <section id={`assets-panel-${module}`} role="tabpanel" aria-labelledby={`assets-tab-${module}`} className="grid flex-1 place-items-center">
            <EmptyAssetState title="登录后查看资产">
              <Button variant="accent" onClick={onLogin}>登录</Button>
            </EmptyAssetState>
          </section>
        )}
        {ownerId && (
          <>
            <section id="assets-panel-history" role="tabpanel" aria-labelledby="assets-tab-history" className={panelClass('history')}>
              <AssetHistoryPanel active={module === 'history'} revision={revision} onHistoryChange={refreshLists}
                onRefreshStorage={onRefreshStorage} onDownload={onDownload} downloading={downloading} onOpenCanvas={onOpenCanvas} onOpenSeedance={() => onModuleChange('seedance')} />
            </section>
            <section id="assets-panel-library" role="tabpanel" aria-labelledby="assets-tab-library" className={panelClass('library')}>
              <PersonalLibraryPanel key={sessionGeneration} active={module === 'library'} revision={revision} onLibraryChange={refreshLists}
                onRefreshStorage={onRefreshStorage} onDownload={onDownload} downloading={downloading} onOpenCanvas={onOpenCanvas} onOpenSeedance={() => onModuleChange('seedance')} />
            </section>
            <section id="assets-panel-seedance" role="tabpanel" aria-labelledby="assets-tab-seedance" className={panelClass('seedance')}>
              {module === 'seedance' && <SeedanceAssetLibraryPanel initialTab="real" />}
            </section>
            <section id="assets-panel-recycle" role="tabpanel" aria-labelledby="assets-tab-recycle" className={panelClass('recycle')}>
              <AssetRecycleBinPanel active={module === 'recycle'} revision={revision} onRecycleChange={refreshLists}
                onRefreshStorage={onRefreshStorage} />
            </section>
          </>
        )}
      </div>
    </div>
  );
}
