import { FileImage } from 'lucide-react';

export default function ImageFormatPlaceholder({ label }) {
  return (
    <span className="flex h-full w-full flex-col items-center justify-center gap-[4px] bg-surface-toolbar text-text-secondary">
      <FileImage size={24} strokeWidth={1.5} aria-hidden="true" />
      <span className="text-font-size-12 font-font-weight-medium">{label}</span>
    </span>
  );
}
