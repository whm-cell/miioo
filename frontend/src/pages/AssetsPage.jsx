/**
 * @file AssetsPage.jsx
 * @structure-index
 *
 *   AssetsPage 资产 Tab、存储用量与业务面板组合 L16
 *   AssetHistoryPanel、AssetRecycleBinPanel 处理各自的读取、选择和操作
 *   生成历史与回收站共享刷新版本，离开活动面板后不发起列表请求
 */

import { useReducer } from 'react';
import { Button } from '../components/ui';
import {
  AssetHistoryPanel, AssetRecycleBinPanel, AssetStorageUsage, AssetsModuleTabBar, EmptyAssetState, SeedanceAssetLibraryPanel,
} from '../components/assets';

export default function AssetsPage({
  ownerId, module, onModuleChange, onLogin, storageUsage, storageError, onRefreshStorage,
  onDownload, downloading,
}) {
  const [revision, refreshLists] = useReducer(value => value + 1, 0);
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
                onRefreshStorage={onRefreshStorage} onDownload={onDownload} downloading={downloading} onOpenSeedance={() => onModuleChange('seedance')} />
            </section>
            <section id="assets-panel-library" role="tabpanel" aria-labelledby="assets-tab-library"
              className={module === 'library' ? 'grid flex-1 place-items-center' : 'hidden'}>
              <EmptyAssetState mediaType="folder" title="我的资产目录将在下一阶段（W3b）开放"
                description="你现在可以从生成历史将图片、视频和音频保存到我的资产。" />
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
