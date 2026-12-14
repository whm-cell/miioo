/**
 * @file ScriptEmptyState.jsx
 * @structure-index
 *
 * ─── 组件职责 ───────────────────────────────────────────────────────
 *   创作入口、输入卡接线和返回已有编排  L17–L61
 *
 * ─── 更新记录 ───────────────────────────────────────────────────────
 *   2026-07-15  从 ScriptPage 抽离，保持空状态布局和输入参数不变
 *   2026-07-21  增加剧本模式、分镜脚本和 AI 直接创作入口
 *   2026-12-14  纯分镜表可在入口直接回到编排
 *   2026-12-14  将剧本导入状态传给创作入口
 */
import ScriptCreationEntry from './ScriptCreationEntry';
import { Button } from '../ui';

function ScriptEmptyState({
  hasBackToOutline, onBackToOutline, onSend, onScriptFileSelect, scriptFile, scriptUploading, onRemoveScriptFile,
  onStoryboardFileSelect, storyboardFile, onRemoveStoryboardFile, onDownloadTemplate,
  selectedModel, onModelChange, episodeCount, onEpisodeCountChange,
  episodeDuration, onEpisodeDurationChange, restoreText = '',
}) {
  return (
    <div
      style={{
        display: 'flex',
        flex: 1,
        minHeight: 0,
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        alignSelf: 'stretch',
        paddingBottom: 0,
      }}
    >
      {hasBackToOutline && (
        <Button type="button" variant="secondary" size="large" className="self-start mb-[8px]" onClick={onBackToOutline}>
          回到分镜脚本编排
        </Button>
      )}
      <ScriptCreationEntry
        onSend={onSend}
        onScriptFileSelect={onScriptFileSelect}
        scriptFile={scriptFile}
        scriptUploading={scriptUploading}
        onRemoveScriptFile={onRemoveScriptFile}
        onStoryboardFileSelect={onStoryboardFileSelect}
        storyboardFile={storyboardFile}
        onRemoveStoryboardFile={onRemoveStoryboardFile}
        onDownloadTemplate={onDownloadTemplate}
        selectedModel={selectedModel}
        onModelChange={onModelChange}
        episodeCount={episodeCount}
        onEpisodeCountChange={onEpisodeCountChange}
        episodeDuration={episodeDuration}
        onEpisodeDurationChange={onEpisodeDurationChange}
        restoreText={restoreText}
      />
    </div>
  );
}

export default ScriptEmptyState;
