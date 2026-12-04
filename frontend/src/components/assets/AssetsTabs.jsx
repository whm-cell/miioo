import { Tabs } from '../ui';

const ASSET_MODULE_TABS = [
  { value: 'history', label: '生成历史' },
  { value: 'library', label: '我的资产' },
  { value: 'seedance', label: 'Seedance 认证素材库' },
  { value: 'recycle', label: '回收站' },
];

const HISTORY_FILTERS = [
  { value: '', label: '全部' },
  { value: 'image', label: '图片' },
  { value: 'video', label: '视频' },
  { value: 'audio', label: '音频' },
];

export function AssetsModuleTabBar({ active, onChange }) {
  return (
    <div className="min-w-[0px] overflow-x-auto">
      <Tabs options={ASSET_MODULE_TABS} value={active} onChange={onChange}
        ariaLabel="资产中心" idPrefix="assets" variant="underline-ghost" />
    </div>
  );
}

export function AssetsTabBar({ active, onChange }) {
  return (
    <div role="group" aria-label="媒体类型">
      <Tabs options={HISTORY_FILTERS} value={active} onChange={onChange} gap="16px" variant="underline-ghost" />
    </div>
  );
}
