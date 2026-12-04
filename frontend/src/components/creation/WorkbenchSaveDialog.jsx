import { useRef, useState } from 'react';
import { apiSavePersonalLibraryItems } from '../../api/assets.js';
import { getAuthSessionGeneration } from '../../api/request.js';
import ConfirmDialog from '../ConfirmDialog';
import AssetFolderDestination from '../assets/AssetFolderDestination';

export default function WorkbenchSaveDialog({ historyId, onClose, onSaved }) {
  const [trail, setTrail] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const currentRequest = useRef(null);
  const locked = useRef(false);
  const save = async () => {
    if (locked.current) return;
    const generation = getAuthSessionGeneration();
    const folderId = trail.at(-1)?.folderId ?? null;
    if (currentRequest.current?.folderId !== folderId) {
      currentRequest.current = { requestId: crypto.randomUUID(), folderId };
    }
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      await apiSavePersonalLibraryItems({
        requestId: currentRequest.current.requestId, targetFolderId: folderId,
        sources: [{ kind: 'generation_history', historyId }],
      });
      if (generation === getAuthSessionGeneration()) onSaved();
    } catch (error) {
      if (generation === getAuthSessionGeneration()) setError(error.message);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };
  return <ConfirmDialog title="保存到我的资产" confirmText="保存" confirmVariant="accent" busy={busy}
    zIndex={1200} manageFocus onConfirm={save} onCancel={busy ? undefined : onClose}>
    <AssetFolderDestination trail={trail} onOpen={folder => setTrail([...trail, folder])}
      onBack={length => setTrail(trail.slice(0, length))} disabled={busy} />
    {error && <p role="alert" className="text-text-danger">{error}</p>}
  </ConfirmDialog>;
}
