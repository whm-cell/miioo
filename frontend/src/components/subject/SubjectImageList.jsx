/**
 * @file SubjectImageList.jsx
 * @structure-index
 *
 * ─── 组件职责 ───────────────────────────────────────────────────────
 *   SubjectImageList       主体编辑区右侧图片列表与详情弹窗组合
 *   ImageItemUpload        本地上传 / 资产库选择入口，复用通用 FileUploadButton L51
 *   ImageItem              生成图 / 参考图卡片、定稿和快捷操作 L154
 *   ImageActionButton      图片卡片悬浮操作按钮 L127
 *   SubjectImageList       负责图片数据映射与回调透传 L198–L279，编辑工具 L218，详情弹窗 L230
 *
 * ─── 依赖边界 ───────────────────────────────────────────────────────
 *   仅依赖主体域展示所需的 AssetPickerModal、MediaDetailModal、Checkbox、DotsLoading
 *   图片上传、下载、定稿和 Toast 由页面通过回调负责；不引用页面、API、Store 或路由
 *
 * ─── 更新记录 ───────────────────────────────────────────────────────
 *   2026-12-09  六个原版工具共用详情编辑器并分别写入本地和模型候选。
 *   2026-10-12  详情图片映射保留资产身份和编辑元数据，避免裁剪保存丢失编号
 *   2026-10-08  图片编辑任务显示加载占位，复用 LoadingAnimation
 *   2026-07-15  从 SubjectPage 抽离主体编辑区右侧图片列表及图片卡片
 *   2026-07-15  保持页面负责上传、下载、定稿 API 和 Toast 行为
 *   2026-07-22  移除候选图悬停放大和下载按钮的黑色外描边
 *   2026-07-28  详情弹窗按候选图来源展示提示词和生成参数
 *   2026-07-28  详情弹窗定稿状态改用 Toggle，移除缩略图定稿文字标签
 *   2026-07-28  上传中的候选图保持加载占位，资产落库后再显示图片
 *   2026-07-31  候选图悬浮放大和下载按钮改用浅黑色背景
 *   2026-07-31  为候选图悬浮放大和下载按钮增加规范 Tooltip，图标改为纯白色
 *   2026-07-31  详情弹窗仅展示候选图片自身关联的参考图
 *   2026-07-31  候选图首次请求期间显示 DotsLoading 占位，区分加载中与真实空列表
 *   2026-08-05  候选图卡片优先使用后端缩略图/预览图/下载地址
 *   2026-08-05  资产跨主体复制期间保持加载态，禁止提前进入定稿流程
 *   2026-08-05  已添加候选图的源资产统一传入资产弹窗，重复资产卡片显示为禁选
 *   2026-12-09  主体详情根据智能超清场景的可用性显示工具并透传支持档位。
 *   2026-12-11  透传图片编辑场景目录 L243，保留需展示自定义服务商不兼容提示的工具。
 *   2026-12-12  重绘、消除笔、超清和扩图分别按目录场景显示，保留本地工具。
 *   2026-12-15  候选卡片优先展示缩略图，详情和编辑单独使用原图。
 *   2026-12-16  将项目编号传给图片详情，按当前候选重签快照参考图。
 */
import { useRef, useState } from 'react';
import AssetPickerModal from '../AssetPickerModal';
import Checkbox from '../Checkbox';
import DotsLoading from '../DotsLoading';
import LoadingAnimation from '../LoadingAnimation';
import MediaDetailModal from '../MediaDetailModal';
import { IconButton, FileUploadButton, Tooltip } from '../ui';
import { canShowImageEditTool } from '../image-edit/ImageSceneActions.js';

const FONT = "'AlibabaPuHuiTi_2_55_Regular','Alibaba PuHuiTi 2.0',system-ui,sans-serif";

const UploadButton = ({ label, onClick }) => <FileUploadButton onClick={onClick}>{label}</FileUploadButton>;
function ImageItemUpload({ onUpload, projectId, excludedAssetIds = [], excludedAssetUrls = [] }) {
  const [hovered, setHovered] = useState(false);
  const [assetPickerOpen, setAssetPickerOpen] = useState(false);
  const fileInputRef = useRef(null);

  function handleFileChange(event) {
    const file = event.target.files?.[0];
    if (file) {
      if (file.size > 20 * 1024 * 1024) {
        alert('抱歉，平台暂不支持上传20M以上的图片资源！');
        event.target.value = '';
        return;
      }
      onUpload?.(file);
    }
    event.target.value = '';
  }

  return (
    <>
      <AssetPickerModal
        accept="image"
        open={assetPickerOpen}
        onClose={() => setAssetPickerOpen(false)}
        selectionMode="single"
        onConfirm={(items) => onUpload(items[0].assetId)}
        projectId={projectId}
        excludedAssetIds={excludedAssetIds}
        excludedAssetUrls={excludedAssetUrls}
      />
      <div
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        style={{
          height: '144px', borderRadius: '6px', flexShrink: 0,
          border: `1px dashed ${hovered ? 'rgba(255,255,255,0.25)' : 'rgba(255,255,255,0.08)'}`,
          background: hovered ? '#222222' : '#1D1E1E',
          display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '8px',
          transition: 'background 120ms, border-color 120ms',
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          style={{ display: 'none' }}
          onChange={handleFileChange}
        />
        <UploadButton label="本地上传" onClick={() => fileInputRef.current?.click()} />
        <UploadButton label="从资产库选择" onClick={() => setAssetPickerOpen(true)} />
      </div>
    </>
  );
}

function FullscreenIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <path d="M5.333 2H2.667C2.298 2 2 2.298 2 2.667V5.333" stroke="#FFFFFF" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M5.333 14H2.667C2.298 14 2 13.701 2 13.333V10.667" stroke="#FFFFFF" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M10.667 14H13.333C13.701 14 14 13.701 14 13.333V10.667" stroke="#FFFFFF" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M10.667 2H13.333C13.701 2 14 2.298 14 2.667V5.333" stroke="#FFFFFF" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function DownloadIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <path d="M8 2.667V10" stroke="#FFFFFF" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M5.333 7.333L8 10L10.667 7.333" stroke="#FFFFFF" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M2.667 12H13.333" stroke="#FFFFFF" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ImageActionButton({ children, ariaLabel, tooltip, onClick }) {
  const [hovered, setHovered] = useState(false);
  const [pressed, setPressed] = useState(false);

  return (
    <Tooltip label={tooltip || ariaLabel}>
      <IconButton
        type="button"
        size="small"
        variant="secondary"
        icon={children}
        aria-label={ariaLabel}
        className="!h-[28px] !w-[28px] !rounded-[6px] !border-0 !p-[0px] !shadow-none !outline-0"
        style={{
          backgroundColor: pressed ? 'rgba(0,0,0,0.55)' : hovered ? 'rgba(0,0,0,0.40)' : 'transparent',
          transition: 'background 100ms',
        }}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => { setHovered(false); setPressed(false); }}
        onMouseDown={() => setPressed(true)}
        onMouseUp={() => setPressed(false)}
        onClick={onClick}
      />
    </Tooltip>
  );
}

function ImageItem({ settled, imageUrl, uploading = false, pending = false, onView, onSettledChange, onDownload, onDelete }) {
  const [hovered, setHovered] = useState(false);
  const borderColor = settled ? '#2DC3E1' : hovered ? 'rgba(255,255,255,0.2)' : 'rgba(255,255,255,0.08)';

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={() => { if (!uploading) onSettledChange?.(!settled); }}
      style={{
        height: '144px', borderRadius: '6px', flexShrink: 0,
        border: `1px solid ${borderColor}`,
        background: '#FFFFFF14', overflow: 'clip', position: 'relative', cursor: 'pointer',
        transition: 'border-color 120ms',
      }}
    >
      <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        {imageUrl && !uploading
          ? <img src={imageUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          : pending ? <LoadingAnimation width={88} /> : uploading ? <DotsLoading size={4} color="#2DC3E1" gap={3} /> : <span>预览不可用</span>}
      </div>

      {!uploading && onSettledChange && (
        <div style={{ position: 'absolute', top: 0, left: 0, right: 0, padding: '8px 10px', backgroundImage: 'linear-gradient(in oklab 180deg, oklab(0% 0 0 / 60%) 0%, oklab(0% 0 0 / 0%) 100%)', display: 'flex', alignItems: 'center', gap: '4px' }}>
          <Checkbox checked={settled} onChange={(event) => { event.stopPropagation(); onSettledChange?.(!settled); }} />
          <span style={{ fontFamily: FONT, fontSize: '14px', lineHeight: '16px', color: '#FFFFFF', fontWeight: settled ? 600 : 500 }}>定稿</span>
        </div>
      )}

      {hovered && !uploading && (
        <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, padding: '6px 8px', backgroundImage: 'linear-gradient(in oklab 0deg, oklab(0% 0 0 / 60%) 0%, oklab(0% 0 0 / 0%) 100%)', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '4px' }}>
          {onView && <ImageActionButton ariaLabel="查看详情" tooltip="查看详情" onClick={(event) => { event.stopPropagation(); onView(); }}>
            <FullscreenIcon />
          </ImageActionButton>}
          {onDelete && <ImageActionButton ariaLabel="移除候选图" onClick={(event) => { event.stopPropagation(); onDelete(); }}>×</ImageActionButton>}
          <ImageActionButton ariaLabel="下载" tooltip="下载" onClick={(event) => { event.stopPropagation(); onDownload?.(); }}>
            <DownloadIcon />
          </ImageActionButton>
        </div>
      )}
    </div>
  );
}

export default function SubjectImageList({
  projectId,
  subject,
  generatedImages = [],
  candidateImagesLoading = false,
  generating = false,
  mediaDetailOpen = false,
  mediaDetailActiveIdx = 0,
  onOpenDetail,
  onCloseDetail,
  onUpload,
  onDownload,
  onSettledChange,
  onDelete,
  onGeometryEdit,
  onModelEdit,
  editingDisabled = false,
  imageEditScenes,
}) {
  const excludedAssetIds = generatedImages.map(image => image.assetId);
  const tools = editingDisabled ? [] : [
    ...(onModelEdit ? ['局部重绘', '智能超清', '消除笔', '扩图'] : []),
    ...(onGeometryEdit ? ['裁剪', '翻转'] : []),
  ].filter(tool => canShowImageEditTool(imageEditScenes, tool));
  const images = generatedImages.map(image => {
    const originalUrl = image.originalUrl || image.rawUrl || image.url;
    return { ...image, url: originalUrl, fileUrl: originalUrl, is_primary: image.settled };
  });

  return (
    <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '12px', paddingLeft: '12px', paddingRight: '24px', paddingTop: '8px', paddingBottom: '8px', background: '#161616', height: '100%', boxSizing: 'border-box' }}>
      {mediaDetailOpen && (
        <MediaDetailModal
          mode="image"
          projectId={projectId}
          images={images.filter(image => image.fileUrl)}
          name={subject?.name ?? ''}
          description={subject?.desc ?? ''}
          showDelete={false}
          showDownload={true}
          activeIndex={mediaDetailActiveIdx}
          onClose={onCloseDetail}
          onDownload={onDownload}
          showPrimaryBadge={false}
          allowedImageEdits={tools}
          imageEditScenes={imageEditScenes}
          onPrimaryChange={onSettledChange ? (image, nextValue) => {
            const target = generatedImages.find((item) => String(item.id) === String(image?.id));
            if (target) onSettledChange?.(target, generatedImages.indexOf(target), nextValue);
          } : undefined}
          onCreateImage={onGeometryEdit || onModelEdit ? candidate => ({
            submitCandidate: options => ['crop', 'flip'].includes(options.mode)
              ? onGeometryEdit(candidate.id, options.file)
              : onModelEdit(candidate, options),
          }) : undefined}
        />
      )}
      {onUpload && <ImageItemUpload projectId={projectId} onUpload={onUpload} excludedAssetIds={excludedAssetIds} />}
      {generating && <ImageItem pending uploading />}
      {candidateImagesLoading && generatedImages.length === 0 && (
        <ImageItem
          key="candidate-images-loading"
          imageUrl={null}
          uploading
        />
      )}
      {images.map((image, index) => (
        <ImageItem
          key={image.id ?? image.assetId}
          imageUrl={image.thumbnailUrl || image.fileUrl}
          settled={image.settled}
          uploading={image.uploading}
          pending={image.pending}
          onView={image.fileUrl ? () => onOpenDetail?.(index) : undefined}
          onDownload={() => onDownload?.(image.id)}
          onDelete={onDelete ? () => onDelete(image.id) : undefined}
          onSettledChange={onSettledChange ? newSettled => onSettledChange(generatedImages[index], index, newSettled) : undefined}
        />
      ))}
    </div>
  );
}
