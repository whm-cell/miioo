import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Film, Upload } from 'lucide-react';
import { Button, DropdownMenu } from '../ui';
import { finishDramaJianyingExport } from '../../utils/DramaJianyingExport.js';
import { downloadBlob } from '../../utils/downloadBlob.js';
import { startDownloadFeedback } from '../../utils/downloadFeedback.js';
import { getErrorMessage } from '../../api/error';
import { showGlobalToast } from '../../stores/toastStore';

// 分镜域剪辑动作：独立管理导出请求与菜单状态，不读取页面闭包。
export default function StoryboardEditMenu({ projectId, ownerId, episodeId, baseRevision, archived, onStartEdit, icon }) {
  const [open, setOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [opening, setOpening] = useState(false);
  const lock = useRef(false);
  const exportController = useRef(null);
  useEffect(() => () => exportController.current?.abort(), [episodeId, ownerId, projectId]);

  async function startOnlineEditing() {
    if (lock.current || !projectId || archived || !onStartEdit) return;
    lock.current = true;
    setOpening(true);
    try {
      await onStartEdit(episodeId);
    } catch (error) {
      showGlobalToast(getErrorMessage(error, '进入在线剪辑失败，请重试'), 'error');
    } finally {
      lock.current = false;
      setOpening(false);
    }
  }

  async function exportDraft() {
    if (lock.current || !projectId || !ownerId || !episodeId || !baseRevision || archived) return;
    lock.current = true;
    setExporting(true);
    const controller = new AbortController();
    exportController.current = controller;
    const feedback = startDownloadFeedback('正在导出剪映工程包');
    try {
      await finishDramaJianyingExport({ projectId, episodeId, ownerId, baseRevision, signal: controller.signal,
        onProgress: feedback.setProgress, download: downloadBlob });
      await feedback.complete();
    } catch (error) {
      if (controller.signal.aborted) await feedback.complete();
      else await feedback.fail(getErrorMessage(error, '导出剪映工程包失败，请重试'));
    } finally {
      exportController.current = null;
      lock.current = false;
      setExporting(false);
    }
  }

  return (
    <div className="relative">
      <Button variant="accent" size="large" icon={icon || <Film size={16} />} loading={exporting || opening}
        aria-haspopup="menu" aria-expanded={open}
        onMouseDown={(event) => event.stopPropagation()}
        onClick={() => setOpen((value) => !value)}>
        开始剪辑<ChevronDown size={16} aria-hidden="true" />
      </Button>
      {open && <DropdownMenu style={{ top: '100%', bottom: 'auto', marginTop: '4px', marginBottom: 0 }}
        onClose={() => setOpen(false)} items={[
          { key: 'export', label: '导出剪映格式', icon: <Upload size={16} />, disabled: exporting || opening || archived || !ownerId || !episodeId || !baseRevision, onClick: exportDraft },
          { key: 'online', label: '在线剪辑', icon: <Film size={16} />, disabled: exporting || opening || archived || !projectId || !onStartEdit, onClick: startOnlineEditing },
        ]} />}
    </div>
  );
}
