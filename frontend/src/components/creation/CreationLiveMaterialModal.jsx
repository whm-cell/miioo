/**
 * @file CreationLiveMaterialModal.jsx
 * @structure-index
 * ─── 组件职责 ─────────────────────────────────────────────────────
 *   CreationLiveMaterialModal 真人素材组、素材选择、扫码授权和上传审核状态展示 L351
 *   GroupCard / AssetCard 模态框内部展示与交互卡片 L82 / L214
 *
 * ─── 数据流与副作用 ─────────────────────────────────────────────
 *   open / initialSelected → 加载素材组并恢复已选素材
 *   onConfirm → 向 InputCard 返回可用于生成请求的真人素材元数据
 *   qrOnly / onCreated → 为资产库复用仅扫码录入流程，不展示素材库管理页
 *   会话状态和清理 L359–381；扫码和轮询 L420–479；新建与手动重录 L481–507
 *   完成组命名和仅扫码挂载 L514–552；组详情、登记和素材选材 L554
 *   失败提示 L684；二维码、重录确认和成功反馈 L805–893
 *
 * ─── 引用边界 ─────────────────────────────────────────────────────
 *   通过显式 props 接入页面；不读取 CreationPage 闭包
 *   扫码、轮询和换码共用同一会话生命周期，集中处理关闭清理、恢复和手动确认。
 *   不负责生成请求、任务轮询、Creation Store 或页面 Toast
 *
 * ─── 更新记录 ─────────────────────────────────────────────────────
 *   2026-07-16  从 CreationPage.jsx 抽离真人素材入口及弹窗组合
 *   2026-10-29  真人录入遮罩补充20px背景模糊；仅扫码模式避免叠加模糊，成功状态保持一致。
 *   2026-09-21  创建认证会话失败时仅对 400 且含有效 detail 的响应复用确认弹窗，其他错误保留短提示
 *   2026-11-23  列表加载统一青色圆点，首屏居中、追加置底。
 *   2026-12-01  认证、素材读取及错误反馈沿既有视图接入 Mio。
 *   2026-12-13  认证地址变更时保留原会话，可确认后重新录入。
 *   2026-12-17  素材卡区分审核待核对、拒绝与登记失败 L261。
 *   2026-12-13  在失败提示和原会话复核入口展示认证错误说明。
 */

import ListLoading from '../feedback/ListLoading';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { QRCodeSVG } from 'qrcode.react';
import { Button } from '../ui';
import ConfirmDialog from '../ConfirmDialog';
import { DeleteIcon } from '../ui';
import DotsLoading from '../DotsLoading';
import { normalizeImageUrl } from '../../utils/imageUrl';
import { showGlobalToast } from '../../stores/toastStore';
import {
  apiAddLiveMaterialPreviews,
  apiGetLiveMaterialAuthSessionStatus,
  apiRefreshLiveMaterialAuthSession,
  apiGetLiveMaterialGroup,
  apiListMaterialGroups,
  apiReadLiveMaterialAssets,
  apiReadLiveMaterialCovers,
  apiRefreshLiveMaterialAsset,
  apiSyncLiveMaterialGroup,
  apiUploadLiveMaterialAsset,
  apiUpdateLiveMaterialGroup,
  apiDeleteLiveMaterialGroup,
  apiDeleteLiveMaterialAsset,
} from '../../api/liveMaterials';
import { getAuthSessionUserId } from '../../api/request';
import { forgetMaterialAuthSession, openMaterialAuthSession } from '../assets/SeedanceAuthSession';
import { materialFailureMessage, toSeedanceMaterialCard } from '../assets/SeedanceMaterialView';

const FONT = "'AlibabaPuHuiTi_2_55_Regular','Alibaba_PuHuiTi_2.0',system-ui,sans-serif";

function CloseBtn({ onClick }) {
  return (
    <button type="button" onClick={onClick} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '4px', color: '#FFFFFF66', display: 'flex', alignItems: 'center' }}>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M12 4L4 12M4 4l8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/></svg>
    </button>
  );
}

const EMPTY_LIST = [];

function statusLabel(asset) {
  const { state } = asset;
  if (state === 'active') return null;
  if (state === 'unknown') return '审核结果待核对';
  return materialFailureMessage(asset) || '审核中';
}

// ─── Live Material Modal ──────────────────────────────────────────────────────

function GroupCard({ displayName, preview, CELL, CELL_H, FONT, onClick, onSaveName, onDelete }) {
  const [hovered, setHovered] = useState(false);
  const [editHov, setEditHov] = useState(false);
  const [editPress, setEditPress] = useState(false);
  const [delHov, setDelHov] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editValue, setEditValue] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const inputRef = useRef(null);

  const startEdit = (e) => {
    e.stopPropagation();
    setEditValue(displayName);
    setEditing(true);
    setTimeout(() => { inputRef.current?.focus(); inputRef.current?.select(); }, 0);
  };

  const commitEdit = () => {
    const name = editValue.trim() || displayName;
    setEditing(false);
    if (name !== displayName) onSaveName?.(name);
  };

  const onKeyDown = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commitEdit(); }
    if (e.key === 'Escape') { setEditing(false); }
  };

  return (
    <div
      onClick={editing ? undefined : onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => { setHovered(false); setEditHov(false); setDelHov(false); }}
      style={{
        width: CELL, height: CELL_H, borderRadius: '8px',
        border: `1px solid ${hovered ? '#FFFFFF1F' : 'transparent'}`,
        cursor: editing ? 'default' : 'pointer', position: 'relative', overflow: 'hidden', flexShrink: 0,
        display: 'flex', flexDirection: 'column', padding: '12px 16px',
        boxSizing: 'border-box', transition: 'border-color 0.15s',
        background: '#1a1a1a',
      }}
    >
      {/* Preview image */}
      {preview && (
        <img src={normalizeImageUrl(preview)} alt={displayName} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }} />
      )}
      {/* Gradient overlay */}
      <div style={{
        position: 'absolute', inset: 0,
        backgroundImage: 'linear-gradient(in oklab 180deg, oklab(100% 0 0 / 20%) 0.13%, oklab(0% 0 0 / 40%) 100%)',
        pointerEvents: 'none',
      }} />
      {/* Content row — fills card, name bottom-left, actions bottom-right */}
      <div style={{ flex: 1, display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', position: 'relative', zIndex: 1, minWidth: 0 }}>
        {editing ? (
          <input
            ref={inputRef}
            value={editValue}
            maxLength={30}
            onChange={(e) => setEditValue(e.target.value)}
            onBlur={commitEdit}
            onKeyDown={onKeyDown}
            onClick={(e) => e.stopPropagation()}
            style={{
              flex: 1, minWidth: 0, fontFamily: FONT, fontSize: '14px', lineHeight: '18px',
              color: '#FFFFFFCC', background: 'transparent', border: 'none', borderBottom: '1px solid #FFFFFF4D',
              outline: 'none', padding: '0 0 1px 0', caretColor: '#FFFFFFCC',
              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
            }}
          />
        ) : (
          <span style={{
            fontFamily: FONT, fontSize: '14px', lineHeight: '18px', color: '#FFFFFFCC',
            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0, flex: 1,
          }}>
            {displayName}
          </span>
        )}
        {hovered && !editing && (
          <div style={{ display: 'flex', gap: '6px', alignItems: 'flex-start', flexShrink: 0, marginLeft: '6px' }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Edit button */}
            <div
              onMouseEnter={() => setEditHov(true)}
              onMouseLeave={() => { setEditHov(false); setEditPress(false); }}
              onMouseDown={() => setEditPress(true)}
              onMouseUp={() => setEditPress(false)}
              onClick={startEdit}
              style={{
                width: '24px', height: '24px', borderRadius: '6px', flexShrink: 0,
                background: editPress ? '#44444499' : editHov ? '#2a2a2a99' : '#00000080',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                cursor: 'pointer', transition: 'background 0.12s',
              }}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M2.333 14H14.333" stroke="#FFFFFF" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M3.667 8.907V11.333H6.106L13 4.436L10.565 2L3.667 8.907Z" stroke="#FFFFFF" strokeLinejoin="round" />
              </svg>
            </div>
            {/* Delete button */}
            <div
              onMouseEnter={() => setDelHov(true)}
              onMouseLeave={() => { setDelHov(false); }}
              onClick={(e) => { e.stopPropagation(); setConfirmDelete(true); }}
              style={{
                width: '24px', height: '24px', borderRadius: '6px', flexShrink: 0,
                background: '#00000080',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                cursor: 'pointer', transition: 'background 0.12s',
              }}
            >
              <DeleteIcon size={16} color={delHov ? '#FF4444' : '#FFFFFF'} />
            </div>
          </div>
        )}
      </div>
      {confirmDelete && (
        <ConfirmDialog
          title="确认删除"
          description={`删除「${displayName}」后无法恢复，确定要删除吗？`}
          confirmText="删除"
          onConfirm={() => { setConfirmDelete(false); onDelete?.(); }}
          onCancel={() => setConfirmDelete(false)}
          zIndex={1100}
        />
      )}
    </div>
  );
}

function AssetCard({ asset, label, isApproved, isSel, CELL, CELL_H, FONT, onClick, onDelete }) {
  const [hovered, setHovered] = useState(false);
  const [delHov, setDelHov] = useState(false);
  const [fullHov, setFullHov] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  const isFailed = ['rejected', 'failed', 'unknown'].includes(asset.state);
  const isPending = !isFailed && asset.state !== 'active';

  // 全屏预览尺寸：80vw 或 80vh 取最小值保持正方形
  const fsSize = 'min(80vw, 80vh)';

  return (
    <>
      <div
        onClick={isApproved ? onClick : undefined}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => { setHovered(false); setDelHov(false); setFullHov(false); }}
        style={{
          width: CELL, height: CELL_H, borderRadius: '8px', flexShrink: 0, position: 'relative',
          overflow: 'hidden', cursor: isApproved ? 'pointer' : 'default', boxSizing: 'border-box',
          boxShadow: hovered && isApproved ? 'inset 0 0 0 1px #FFFFFF1F' : 'none',
          transition: 'box-shadow 0.15s',
          background: '#1a1a1a',
        }}
      >
        {/* Image */}
        {asset.preview_url ? (
          <img src={normalizeImageUrl(asset.preview_url)} alt={asset.name || ''} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }} />
        ) : (
          <div style={{ position: 'absolute', inset: 0, background: '#FFFFFF0D' }} />
        )}

        {/* 审核中：半透明遮罩 + 文字居中 */}
        {isPending && (
          <div style={{ position: 'absolute', inset: 0, backgroundImage: 'linear-gradient(#00000099, #00000099)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '6px', textAlign: 'center' }}>
              <DotsLoading size={4} color="#2DC3E1" gap={3} />
              <span style={{ fontFamily: FONT, fontSize: '14px', lineHeight: '18px', color: '#FFFFFF' }}>审核中</span>
            </div>
          </div>
        )}

        {/* 审核未通过、处理失败或待核对 */}
        {isFailed && (
          <div style={{ position: 'absolute', inset: 0, backgroundImage: 'linear-gradient(#00000099, #00000099)', display: 'flex', flexDirection: 'column', alignItems: 'flex-end', justifyContent: 'flex-end', padding: '12px 16px' }}>
            <div title={label} className="truncate" style={{ position: 'absolute', bottom: '12px', left: '16px', right: '48px', fontFamily: FONT, fontSize: '14px', lineHeight: '18px', color: '#FFFFFF' }}>{label}</div>
            <div
              onMouseEnter={() => setDelHov(true)}
              onMouseLeave={() => { setDelHov(false); }}
              onClick={(e) => { e.stopPropagation(); setConfirmDelete(true); }}
              style={{ width: '24px', height: '24px', borderRadius: '6px', background: '#00000099', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', flexShrink: 0 }}
            >
              <DeleteIcon size={16} color={delHov ? '#FF4444' : '#FFFFFF'} />
            </div>
          </div>
        )}

        {/* Checkbox：选中态 = 蓝色实心勾；悬停已审核未选中 = 空心占位 */}
        {(isSel || (hovered && isApproved)) && (
          <div style={{ position: 'absolute', top: '6px', left: '6px', padding: '2px', zIndex: 2, display: 'flex', alignItems: 'center' }}>
            <div style={{
              width: '16px', height: '16px', borderRadius: '3px', flexShrink: 0,
              background: isSel ? '#2DC3E1' : '#090909',
              border: '1px solid #FFFFFF33',
              outline: '1px solid #00000080',
              position: 'relative',
            }}>
              {isSel && (
                <svg width="16" height="16" viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg" style={{ position: 'absolute', left: '50%', top: '50%', translate: '-50% -50%', overflow: 'visible' }}>
                  <path d="M3.333 8L6.667 11.333L13.333 4.667" fill="none" stroke="#090909" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </div>
          </div>
        )}

        {/* 悬停（已审核，未选中）：右下角全屏 + 删除 */}
        {hovered && isApproved && !isSel && (
          <div style={{ position: 'absolute', bottom: '12px', right: '16px', display: 'flex', gap: '6px', alignItems: 'center' }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* 全屏按钮 */}
            <div
              onMouseEnter={() => setFullHov(true)}
              onMouseLeave={() => setFullHov(false)}
              onClick={(e) => { e.stopPropagation(); setFullscreen(true); }}
              style={{ width: '24px', height: '24px', borderRadius: '6px', background: fullHov ? '#2a2a2a99' : '#00000099', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', flexShrink: 0, transition: 'background 0.12s' }}
            >
              <svg viewBox="0 0 81.92 81.92" xmlns="http://www.w3.org/2000/svg" width="16" height="16" style={{ flexShrink: 0 }}>
                <path d="M36.873 75.264h-25.6l20.992-20.992c1.024-1.024 1.024-3.072 0-4.096-1.024-1.536-3.072-1.536-4.608 0l-20.992 20.992v-27.648c0-1.536-1.536-3.072-3.072-3.072s-3.072 1.536-3.072 3.072v29.184c0 4.096 3.072 9.216 7.68 9.216h28.672c1.536 0 3.072-1.536 3.072-3.072 0-2.048-1.536-3.584-3.072-3.584zM75.273 0.512h-30.208c-1.536 0-3.072 1.536-3.072 3.072s1.536 3.072 3.072 3.072h25.6l-21.504 20.992c-1.024 1.024-1.024 3.072 0 4.608 1.536 1.024 3.584 1.024 4.608 0l20.992-20.992v25.6c0 1.536 1.536 3.072 3.072 3.072s3.072-1.536 3.072-3.072v-28.16c0.512-5.12-2.048-8.192-5.632-8.192z" fill="#FFFFFF" />
              </svg>
            </div>
            {/* 删除按钮 */}
            <div
              onMouseEnter={() => setDelHov(true)}
              onMouseLeave={() => setDelHov(false)}
              onClick={(e) => { e.stopPropagation(); setConfirmDelete(true); }}
              style={{ width: '24px', height: '24px', borderRadius: '6px', background: '#00000099', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', flexShrink: 0, transition: 'background 0.12s' }}
            >
              <DeleteIcon size={16} color={delHov ? '#FF4444' : '#FFFFFF'} />
            </div>
          </div>
        )}
      </div>

      {/* 删除确认弹窗 */}
      {confirmDelete && (
        <ConfirmDialog
          title="确认删除"
          description="删除后无法恢复，确定要删除这张素材吗？"
          confirmText="删除"
          onConfirm={() => { setConfirmDelete(false); onDelete?.(); }}
          onCancel={() => setConfirmDelete(false)}
          zIndex={1100}
        />
      )}

      {/* 全屏预览 */}
      {fullscreen && createPortal(
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 2000, background: '#000000CC', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={() => setFullscreen(false)}
        >
          <img
            src={normalizeImageUrl(asset.preview_url)}
            alt={asset.name || ''}
            style={{ width: fsSize, height: fsSize, objectFit: 'contain', borderRadius: '8px', pointerEvents: 'none' }}
          />
        </div>,
        document.body
      )}
    </>
  );
}

export default function CreationLiveMaterialModal({ open, onClose, onConfirm, initialSelected = [], qrOnly = false, onCreated }) {
  const [groups, setGroups] = useState([]);
  const [assetsMap, setAssetsMap] = useState({});
  const [selectedMap, setSelectedMap] = useState({});
  const [loading, setLoading] = useState(false);
  const [view, setView] = useState('groups');
  const [activeGroup, setActiveGroup] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [qrState, setQrState] = useState(null);
  const [authError, setAuthError] = useState(null);
  const [replaceSessionId, setReplaceSessionId] = useState(null);
  const [pendingGroupName, setPendingGroupName] = useState('');
  const authScope = useRef(null);
  const groupRead = useRef(null);
  const savingName = useRef(false);
  const fileInputRef = useRef(null);
  const groupAssets = activeGroup ? assetsMap[activeGroup.groupId] ?? EMPTY_LIST : EMPTY_LIST;

  function stopAuth() {
    const scope = authScope.current;
    scope?.controller.abort();
    clearTimeout(scope?.timer);
    authScope.current = null;
    setReplaceSessionId(null);
  }

  function closeQr() {
    stopAuth();
    setQrState(null);
    if (qrOnly) onClose?.();
  }

  const report = error => {
    if (error.name !== 'AbortError') showGlobalToast('error', error.message, { compact: true });
  };

  useEffect(() => {
    if (!open || qrOnly) return;
    const controller = new AbortController();
    const { signal } = controller;
    const initMap = Object.fromEntries(initialSelected.filter(item => item.materialId).map(item => [item.materialId, item]));
    const load = async () => {
      setSelectedMap(initMap);
      setView('groups');
      setActiveGroup(null);
      setLoading(true);
      try {
        const groups = await apiListMaterialGroups({ type: 'real', signal });
        const withCovers = await Promise.all(groups.map(async group => ({
          ...group,
          cover: group.state === 'ready' && group.materialCount ? (await apiReadLiveMaterialCovers(group.groupId, { signal }))[0]?.url : null,
        })));
        if (!signal.aborted) setGroups(withCovers);
      } catch (error) {
        if (!signal.aborted) report(error);
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    };
    const timer = setTimeout(load, 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
      groupRead.current?.abort();
    };
  // Selections are restored when the dialog opens.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, qrOnly]);

  async function showAuthSession(scope, session) {
    const { signal } = scope.controller;
    signal.throwIfAborted();
    scope.session = session;
    if (!session.originChanged) setReplaceSessionId(null);
    if (session.state === 'completed') {
      let group;
      try {
        group = await apiGetLiveMaterialGroup(session.groupId, { signal });
      } catch (error) {
        if (error.status !== 404 || error.code !== 'MATERIAL_NOT_FOUND') throw error;
        forgetMaterialAuthSession(scope.owner, session.sessionId);
        stopAuth();
        setQrState(null);
        setAuthError('本次认证的素材组已不存在，请重新录入。');
        return;
      }
      signal.throwIfAborted();
      if (group.groupId !== session.groupId || group.state !== 'ready' || group.authStatus !== 'verified') {
        throw new Error('认证完成后的素材组未确认，请重新核对。');
      }
      setPendingGroupName(group.name || '默认姓名');
      setQrState({ phase: 'success', newGroup: group });
      return;
    }
    if (session.state === 'expired' || session.state === 'failed') {
      forgetMaterialAuthSession(scope.owner, session.sessionId);
      setQrState(null);
      setAuthError(session.state === 'expired'
        ? '认证二维码已过期，请重新录入。'
        : session.errorMessage || '真人认证失败，请重新录入。');
      stopAuth();
      return;
    }
    setQrState({ phase: 'scanning', session, resumed: scope.resumed });
    scope.timer = setTimeout(() => { void readAuthStatus(scope); }, 3000);
  }

  async function readAuthStatus(scope, refresh = false) {
    if (scope.reading || !scope.session || scope.controller.signal.aborted) return;
    const { signal } = scope.controller;
    const { sessionId } = scope.session;
    clearTimeout(scope.timer);
    scope.reading = true;
    if (refresh) setQrState({ phase: 'scanning', session: scope.session, resumed: true, refreshing: true });
    try {
      const read = refresh ? apiRefreshLiveMaterialAuthSession : apiGetLiveMaterialAuthSessionStatus;
      await showAuthSession(scope, await read(sessionId, { signal }));
    } catch (error) {
      if (!signal.aborted && error.name !== 'AbortError') {
        const message = error.code === 'AUTH_RECOVERY_UNAVAILABLE'
          ? '本次远端结果待核对，请联系管理员查看原认证会话。'
          : error.message === error.code ? '暂时无法核对，请稍后重试。' : error.message;
        setQrState({ phase: 'scanning', session: scope.session, resumed: true, error: message });
        scope.timer = setTimeout(() => { void readAuthStatus(scope); }, 3000);
      }
    } finally {
      scope.reading = false;
    }
  }

  async function handleAddNew(replaceId) {
    if (authScope.current) return;
    const scope = { owner: getAuthSessionUserId(), controller: new AbortController() };
    const { signal } = scope.controller;
    authScope.current = scope;
    setAuthError(null);
    setQrState({ phase: 'scanning' });
    try {
      const { session, resumed } = await openMaterialAuthSession(scope.owner, { signal, replaceSessionId: replaceId });
      scope.resumed = resumed;
      await showAuthSession(scope, session);
    } catch (error) {
      if (!signal.aborted && error.name !== 'AbortError') {
        setQrState(null);
        setAuthError(error.message === error.code ? '暂时无法读取认证会话，请稍后重试。' : error.message);
        stopAuth();
      }
    }
  }

  function handleReplaceSession() {
    const scope = authScope.current;
    if (!scope?.session?.originChanged || scope.session.sessionId !== replaceSessionId
      || scope.owner !== getAuthSessionUserId()) return;
    stopAuth();
    return handleAddNew(replaceSessionId);
  }

  const handleDismissAuthError = () => {
    setAuthError(null);
    closeQr();
  };

  const handleSaveName = async () => {
    const group = qrState?.newGroup;
    const scope = authScope.current;
    if (!group || !scope || savingName.current) return;
    savingName.current = true;
    const { signal } = scope.controller;
    const name = pendingGroupName.trim() || '默认姓名';
    try {
      const updated = group.name === name ? group : await apiUpdateLiveMaterialGroup(group.groupId, { revision: group.revision, name, signal });
      if (signal.aborted) return;
      setGroups(current => [updated, ...current.filter(item => item.groupId !== group.groupId)]);
      forgetMaterialAuthSession(scope.owner, scope.session.sessionId);
      onCreated?.(updated);
      closeQr();
    } catch (error) {
      if (!signal.aborted) report(error);
      if (error.code === 'REVISION_CONFLICT') {
        try {
          const current = await apiGetLiveMaterialGroup(group.groupId, { signal });
          if (!signal.aborted) setQrState({ phase: 'success', newGroup: current });
        } catch (readError) {
          if (!signal.aborted) report(readError);
        }
      }
    } finally {
      savingName.current = false;
    }
  };

  useEffect(() => {
    if (!open) return;
    const timer = qrOnly ? setTimeout(handleAddNew, 0) : null;
    return () => {
      clearTimeout(timer);
      stopAuth();
    };
  // QR-only mounts use the same persisted session as a reopened normal dialog.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, qrOnly]);

  async function handleGroupClick(group) {
    groupRead.current?.abort();
    const controller = new AbortController();
    groupRead.current = controller;
    const { signal } = controller;
    setActiveGroup(group);
    setView('assets');
    setLoading(true);
    let latest;
    try {
      latest = await apiGetLiveMaterialGroup(group.groupId, { signal });
      const items = await apiReadLiveMaterialAssets(group.groupId, { signal });
      if (signal.aborted) return;
      setActiveGroup(latest);
      setAssetsMap(current => ({ ...current, [group.groupId]: items }));
    } catch (error) {
      if (!signal.aborted) report(error);
      return;
    } finally {
      if (!signal.aborted) setLoading(false);
    }
    if (signal.aborted || latest.state !== 'ready') return;
    try {
      const synced = await apiSyncLiveMaterialGroup(group.groupId, { signal });
      const items = await apiReadLiveMaterialAssets(group.groupId, { signal });
      if (signal.aborted) return;
      setActiveGroup(synced);
      setAssetsMap(current => ({ ...current, [group.groupId]: items }));
    } catch (error) {
      if (!signal.aborted) report(error);
    }
  }

  const handleGroupSaveName = async (group, name) => {
    try {
      const updated = await apiUpdateLiveMaterialGroup(group.groupId, { name, revision: group.revision });
      setGroups(current => current.map(item => item.groupId === group.groupId ? { ...item, ...updated } : item));
    } catch (error) {
      report(error);
    }
  };

  const handleGroupDelete = async (group) => {
    try {
      await apiDeleteLiveMaterialGroup(group.groupId, { revision: group.revision });
      setGroups(current => current.filter(item => item.groupId !== group.groupId));
      setSelectedMap(current => Object.fromEntries(Object.entries(current).filter(([, item]) => item.groupId !== group.groupId)));
    } catch (error) {
      report(error);
    }
  };

  const handleUpload = async event => {
    const file = event.target.files?.[0];
    const signal = groupRead.current?.signal;
    event.target.value = '';
    if (!file || !activeGroup || !signal || uploading) return;
    if (!file.type.startsWith('image/')) { showGlobalToast('error', '仅支持上传图片格式'); return; }
    const { groupId } = activeGroup;
    setUploading(true);
    try {
      const asset = await apiUploadLiveMaterialAsset(groupId, file, { signal });
      if (signal.aborted) return;
      setAssetsMap(current => ({ ...current, [groupId]: [asset, ...(current[groupId] ?? []).filter(item => item.materialId !== asset.materialId)] }));
    } catch (error) {
      if (!signal.aborted) report(error);
    } finally {
      if (!signal.aborted) setUploading(false);
    }
  };

  useEffect(() => {
    if (!open || !activeGroup || uploading) return;
    const pending = groupAssets.filter(item => item.state === 'processing' && item.pollAfterMs > 0);
    if (!pending.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(async () => {
      const updated = new Map();
      try {
        for (const item of pending) {
          const result = await apiRefreshLiveMaterialAsset(item.materialId, { signal });
          const [signed] = await apiAddLiveMaterialPreviews([result], { signal });
          updated.set(item.materialId, signed);
        }
        if (!signal.aborted) {
          setAssetsMap(current => ({
            ...current,
            [activeGroup.groupId]: groupAssets.map(item => updated.get(item.materialId) ?? item).filter(item => item.state !== 'deleted'),
          }));
        }
      } catch (error) {
        if (!signal.aborted && !['MATERIAL_BUSY', 'MATERIAL_QUERY_LIMITED'].includes(error.code)) report(error);
        else if (!signal.aborted) setAssetsMap(current => ({ ...current, [activeGroup.groupId]: [...groupAssets] }));
      }
    }, Math.min(...pending.map(item => item.pollAfterMs)));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [activeGroup, groupAssets, open, uploading]);

  const handleAssetDelete = async (asset) => {
    try {
      await apiDeleteLiveMaterialAsset(asset.materialId, { revision: asset.revision, signal: groupRead.current?.signal });
      setAssetsMap(current => ({
        ...current, [asset.groupId]: (current[asset.groupId] ?? []).filter(item => item.materialId !== asset.materialId),
      }));
      setSelectedMap(current => Object.fromEntries(Object.entries(current).filter(([id]) => id !== asset.materialId)));
    } catch (error) {
      report(error);
    }
  };

  const handleConfirm = () => {
    const items = Object.values(selectedMap);
    if (items.length) onConfirm?.(items);
    onClose?.();
  };

  if (!open) return null;

  const MODAL_W = 800;
  const MODAL_H = 600;
  const CELL = 242;
  const CELL_H = 160;
  const GAP = 12;

  return createPortal(
    <div className="backdrop-blur-[20px]" style={{ position: 'fixed', inset: 0, zIndex: 1000, background: '#00000080', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      {/* Main modal：资产库的 qrOnly 模式只显示下面的扫码弹窗。 */}
      {authError !== null && (
        <ConfirmDialog
          title="创建认证会话失败"
          description={authError}
          confirmText="确认"
          showCancel={false}
          onConfirm={handleDismissAuthError}
          onCancel={handleDismissAuthError}
          zIndex={12000}
        />
      )}
      {!qrOnly && <div style={{ width: MODAL_W, height: MODAL_H, background: '#161616', borderRadius: '16px', border: '1px solid #FFFFFF0D', boxShadow: '0 8px 32px #00000099', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        {/* Header — 固定标题 */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 24px', flexShrink: 0 }}>
          <span style={{ fontFamily: FONT, fontSize: '16px', fontWeight: 500, lineHeight: '20px', color: '#FFFFFF', flex: 1 }}>Seedance2.0真人素材库</span>
          <button type="button" onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '2px', display: 'flex', alignItems: 'center', flexShrink: 0 }}>
            <svg width="16" height="16" viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg" style={{ overflow: 'visible', flexShrink: 0 }}>
              <path d="M2.667 2.667L13.333 13.333" fill="none" stroke="#FFFFFF" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M2.667 13.333L13.333 2.667" fill="none" stroke="#FFFFFF" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>

        {/* Content */}
        <div style={{ flex: '1 1 0%', overflow: 'auto', padding: '0 24px 8px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {/* 面包屑 — 仅在 assets 视图显示 */}
          {view === 'assets' && (
            <div style={{ display: 'flex', alignItems: 'baseline', gap: '4px' }}>
              <button type="button" onClick={() => { groupRead.current?.abort(); setView('groups'); setActiveGroup(null); setLoading(false); setUploading(false); }}
                style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, fontFamily: FONT, fontSize: '14px', lineHeight: '18px', color: '#FFFFFF66' }}>
                返回/
              </button>
              <span style={{ fontFamily: FONT, fontSize: '14px', lineHeight: '18px', color: '#FFFFFF' }}>
                {activeGroup?.name || '素材库'}
              </span>
            </div>
          )}
          {loading ? (
            <ListLoading />
          ) : view === 'groups' ? (
            /* Groups view */
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: GAP }}>
              {/* Add new */}
              <button type="button" onClick={() => handleAddNew()}
                style={{ width: CELL, height: CELL_H, borderRadius: '8px', border: '1px dashed #FFFFFF33', background: '#FFFFFF08', cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '6px', color: '#FFFFFF66', fontFamily: FONT, fontSize: '12px', flexShrink: 0, transition: 'background 0.15s, border-color 0.15s' }}
                onMouseEnter={(e) => { e.currentTarget.style.background = '#FFFFFF14'; e.currentTarget.style.borderColor = '#FFFFFF55'; e.currentTarget.style.color = '#FFFFFF99'; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = '#FFFFFF08'; e.currentTarget.style.borderColor = '#FFFFFF33'; e.currentTarget.style.color = '#FFFFFF66'; }}
                onMouseDown={(e) => { e.currentTarget.style.background = '#FFFFFF1F'; e.currentTarget.style.borderColor = '#FFFFFF66'; }}
                onMouseUp={(e) => { e.currentTarget.style.background = '#FFFFFF14'; e.currentTarget.style.borderColor = '#FFFFFF55'; }}
              >
                <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
                  <circle cx="10" cy="10" r="8.5" stroke="currentColor" strokeWidth="1.2"/>
                  <path d="M10 6.5v7M6.5 10h7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round"/>
                </svg>
                录入新的真人
              </button>
              {/* Group cards */}
              {groups.map((group) => {
                const displayName = group.name || '未命名';
                const preview = group.cover;
                return (
                  <GroupCard key={group.groupId} displayName={displayName} preview={preview} CELL={CELL} CELL_H={CELL_H} FONT={FONT}
                    onClick={() => handleGroupClick(group)}
                    onSaveName={(newName) => handleGroupSaveName(group, newName)}
                    onDelete={() => handleGroupDelete(group)}
                  />
                );
              })}
            </div>
          ) : (
            /* Assets view */
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: GAP }}>
              {/* Upload card */}
              <input ref={fileInputRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={handleUpload} />
              <button type="button" onClick={() => fileInputRef.current?.click()} disabled={uploading}
                style={{ width: CELL, height: CELL_H, borderRadius: '8px', border: '1px dashed #FFFFFF33', background: '#FFFFFF08', cursor: uploading ? 'wait' : 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px', flexShrink: 0, transition: 'background 0.15s' }}
                onMouseEnter={(e) => { if (!uploading) { e.currentTarget.style.background = '#FFFFFF14'; e.currentTarget.style.borderColor = '#FFFFFF55'; } }}
                onMouseLeave={(e) => { e.currentTarget.style.background = '#FFFFFF08'; e.currentTarget.style.borderColor = '#FFFFFF33'; }}
              >
                <svg viewBox="0 0 102.4 102.4" xmlns="http://www.w3.org/2000/svg" width="20" height="20" style={{ flexShrink: 0 }}>
                  <path d="M79.997 76.8H22.397a3.2 3.2 0 0 1-3.2-3.2v-25.6a3.2 3.2 0 0 1 3.2-3.2h6.4a3.2 3.2 0 1 1 0 6.4H25.597v19.2h51.2v-19.2h-3.2a3.2 3.2 0 0 1 0-6.4h6.4a3.2 3.2 0 0 1 3.2 3.2v25.6a3.2 3.2 0 0 1-3.2 3.2z m-25.6-40.272v24.275a3.2 3.2 0 0 1-6.4 0v-24.288l-4.128 4.128a3.2 3.2 0 0 1-4.512-4.512l9.408-9.408a3.194 3.194 0 0 1 1.981-1.088 3.197 3.197 0 0 1 2.723 0.896l9.6 9.6A3.2 3.2 0 0 1 60.797 41.6a3.2 3.2 0 0 1-2.272-0.928L54.397 36.528z" fill="#FFFFFFCC" />
                </svg>
                <span style={{ fontFamily: FONT, fontSize: '14px', lineHeight: '18px', color: '#FFFFFFCC', flexShrink: 0 }}>
                  {uploading ? '上传中...' : '上传'}
                </span>
              </button>
              {/* Asset cards */}
              {groupAssets.map((asset) => {
                const label = statusLabel(asset);
                const isApproved = !label && asset.preview?.available === true;
                const isSel = !!selectedMap[asset.materialId];
                return (
                  <AssetCard key={asset.materialId} asset={toSeedanceMaterialCard(asset)} label={label} isApproved={isApproved} isSel={isSel} CELL={CELL} CELL_H={CELL_H} FONT={FONT}
                    onClick={() => {
                      if (!isApproved) return;
                      if (isSel) {
                        setSelectedMap(prev => { const next = { ...prev }; delete next[asset.materialId]; return next; });
                      } else {
                        setSelectedMap(prev => ({ ...prev, [asset.materialId]: {
                          materialId: asset.materialId, groupId: asset.groupId, groupType: activeGroup?.type,
                          assetType: asset.assetType, name: asset.name || activeGroup?.name,
                        } }));
                      }
                    }}
                    onDelete={() => handleAssetDelete(asset)}
                  />
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div style={{ padding: '16px 24px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0, background: '#161616', borderTop: '1px solid #FFFFFF0D' }}>
          <div style={{ fontFamily: FONT, fontSize: '14px', lineHeight: '18px', color: Object.keys(selectedMap).length > 0 ? '#FFFFFF' : 'transparent', userSelect: 'none' }}>
            已选 {Object.keys(selectedMap).length}
          </div>
          <Button variant="primary" size="large" onClick={handleConfirm}>确定</Button>
        </div>
      </div>}

      {/* QR scanning sub-modal */}
      {qrState?.phase === 'scanning' && (
        <div className={qrOnly ? undefined : 'backdrop-blur-[20px]'} style={{ position: 'fixed', inset: 0, zIndex: 1001, background: '#00000080', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={e => { if (e.target === e.currentTarget) closeQr(); }}
        >
          <div style={{ width: 400, background: '#161616', borderRadius: '12px', border: '1px solid #FFFFFF0D', boxShadow: '0 8px 32px #00000099', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 24px' }}>
              <span style={{ fontFamily: FONT, fontSize: '14px', fontWeight: 500, color: '#FFFFFFCC' }}>扫码授权人像资产</span>
              <CloseBtn onClick={closeQr} />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '24px 24px 32px', gap: '16px' }}>
              {qrState.session?.launchUrl && <div style={{ background: 'white', padding: '12px', borderRadius: '8px' }}>
                <QRCodeSVG value={qrState.session.launchUrl} size={200} />
              </div>}
              {qrState.session?.state === 'unknown' && !qrState.error && qrState.session.errorMessage && (
                <span className="text-font-size-14 text-text-secondary [overflow-wrap:anywhere]">
                  {qrState.session.errorMessage}
                </span>
              )}
              {qrState.session && (qrState.resumed || qrState.session.state === 'unknown' || qrState.session.originChanged) ? (
                <Button variant="link" aria-label="重新核对原认证会话" disabled={qrState.refreshing} onClick={() => { if (authScope.current) void readAuthStatus(authScope.current, true); }}>
                  {qrState.error || (qrState.session.state === 'unknown' ? '远端结果待核对，点击复核原会话' : '已完成检测，重新核对')}
                </Button>
              ) : <span style={{ fontFamily: FONT, fontSize: '13px', color: '#FFFFFF99' }}>
                {qrState.session?.launchUrl ? '请使用手机扫码进行人脸检测' : '正在读取认证会话…'}
              </span>}
              {qrState.session?.originChanged && !qrState.error && !qrState.refreshing && (
                <Button variant="link" onClick={() => setReplaceSessionId(qrState.session.sessionId)}>
                  认证地址已更新，原二维码无法使用时可重新录入
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      {qrState?.session?.originChanged && replaceSessionId === qrState.session.sessionId && (
        <ConfirmDialog
          title="重新录入真人？"
          description="确认原二维码无法使用后再重新录入。已完成检测请先取消并重新核对原会话。"
          confirmText="重新录入"
          confirmVariant="primary"
          onConfirm={handleReplaceSession}
          onCancel={() => setReplaceSessionId(null)}
          manageFocus
        />
      )}

      {/* Success + name editing sub-modal */}
      {qrState?.phase === 'success' && (
        <div className={qrOnly ? undefined : 'backdrop-blur-[20px]'} style={{ position: 'fixed', inset: 0, zIndex: 1001, background: '#00000080', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ width: 400, background: '#161616', borderRadius: '12px', border: '1px solid #FFFFFF0D', boxShadow: '0 8px 32px #00000099', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 24px' }}>
              <span style={{ fontFamily: FONT, fontSize: '14px', fontWeight: 500, color: '#FFFFFFCC' }}>扫码授权人像资产</span>
              <CloseBtn onClick={handleSaveName} />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '24px', gap: '12px' }}>
              {/* Success icon */}
              <div style={{ width: 56, height: 56, borderRadius: '50%', background: '#22c55e', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <svg width="28" height="22" viewBox="0 0 28 22" fill="none">
                  <path d="M2 11l8 8L26 2" stroke="white" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>
              </div>
              <span style={{ fontFamily: FONT, fontSize: '13px', color: '#FFFFFFCC' }}>授权成功</span>
            </div>
            {/* Name input */}
            <div style={{ padding: '0 24px 24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <input
                type="text"
                value={pendingGroupName}
                onChange={(e) => setPendingGroupName(e.target.value)}
                placeholder="默认姓名"
                style={{
                  width: '100%', height: '40px', boxSizing: 'border-box',
                  background: 'transparent', border: '1px solid #FFFFFF1F',
                  borderRadius: '8px', padding: '0 12px',
                  fontFamily: FONT, fontSize: '14px', color: '#FFFFFFCC',
                  outline: 'none',
                }}
                onFocus={(e) => { e.currentTarget.style.borderColor = '#FFFFFF40'; }}
                onBlur={(e) => { e.currentTarget.style.borderColor = '#FFFFFF1F'; }}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <Button variant="primary" size="large" onClick={handleSaveName}>保存</Button>
              </div>
            </div>
          </div>
        </div>
      )}

    </div>,
    document.body
  );
}
