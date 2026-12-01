import { AudioLines } from 'lucide-react';

export default function AssetsAudioCard({ durationSeconds }) {
  const duration = Number.isFinite(durationSeconds) ? Math.floor(durationSeconds) : null;
  return (
    <div className="grid h-full w-full place-items-center bg-tag-bg-purple text-tag-text-purple" aria-hidden="true">
      <AudioLines size={40} strokeWidth={1.5} />
      {duration !== null && <span className="absolute bottom-[12px] right-[12px] rounded-small bg-surface-overlay px-[8px] py-[4px] text-font-size-12 text-text-primary">
        {Math.floor(duration / 60)}:{String(duration % 60).padStart(2, '0')}
      </span>}
    </div>
  );
}
