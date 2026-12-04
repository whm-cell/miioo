import { ChevronRight, Search, X } from 'lucide-react';
import { IconButton, TextButton, TextField } from '../ui';

export function LibraryBreadcrumbs({ path, onOpen, disabled = false }) {
  return (
    <nav aria-label="我的资产目录" className="min-w-[0px] overflow-x-auto">
      <ol className="flex w-max items-center gap-[4px]">
        {path.map((folder, index) => (
          <li key={folder.folderId ?? 'root'} className="flex shrink-0 items-center gap-[4px]">
            {index > 0 && <ChevronRight size={14} aria-hidden="true" className="text-text-hint" />}
            <TextButton className="max-w-[200px]" aria-current={index === path.length - 1 ? 'location' : undefined}
              disabled={disabled || index === path.length - 1} onClick={() => onOpen(path.slice(0, index + 1))}>
              <span title={folder.name} className="truncate">{folder.name}</span>
            </TextButton>
          </li>
        ))}
      </ol>
    </nav>
  );
}

export function LibrarySearchField({ value, onChange, disabled }) {
  return (
    <TextField type="search" aria-label="搜索我的资产文件名" value={value} disabled={disabled}
      wrapperClassName="w-full max-w-[280px]" maxLength={255} hideCounter
      placeholder="搜索我的资产文件名" onChange={event => onChange(event.target.value)}
      suffix={value
        ? <IconButton aria-label="清空搜索" variant="link" icon={<X size={16} />} disabled={disabled} onClick={() => onChange('')} />
        : <Search size={16} className="text-text-hint" aria-hidden="true" />} />
  );
}
