import { Archive, AudioLines, FileImage, Film, FolderOpen, Trash2 } from 'lucide-react';

const ICONS = { image: FileImage, video: Film, audio: AudioLines, folder: FolderOpen, recycle: Trash2 };

export function EmptyAssetState({ mediaType, title, description, children }) {
  const Icon = ICONS[mediaType] ?? Archive;
  return (
    <div className="flex max-w-[440px] flex-col items-center gap-[12px] px-[24px] py-[36px] text-center">
      <span className="grid size-[56px] place-items-center rounded-large border border-stroke-normal bg-surface-card text-text-hint">
        <Icon size={25} aria-hidden="true" />
      </span>
      {title && <p className="text-font-size-16 font-font-weight-medium text-text-primary">{title}</p>}
      {description && <p className="text-font-size-14 text-text-secondary">{description}</p>}
      {children}
    </div>
  );
}
