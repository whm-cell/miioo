/**
 * @file CanvasUserMenu.jsx
 * @structure-index
 *
 * ─── 交互区 ─────────────────────────────────────────────────────
 *   CanvasUserMenu 画布右上角用户信息和账户菜单 L14
 *
 * ─── 更新记录 ──────────────────────────────────────────────────
 *   2026-12-01  移除账户菜单的管理员标识参数
 */

import AccountMenu from '../AccountMenu';

export default function CanvasUserMenu({ currentUser, onLogout, onOpenProfile }) {
  return (
    <div className="absolute right-[24px] top-[18px] z-20 flex items-end">
      <AccountMenu
        profile={currentUser}
        onLogout={onLogout}
        onOpenProfile={onOpenProfile}
      />
    </div>
  );
}
