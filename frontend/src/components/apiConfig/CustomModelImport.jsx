import { useState } from 'react';
import Checkbox from '../Checkbox';
import { Button, Select, TextField } from '../ui';
import { getCustomProviderMessage, MODEL_CATEGORIES } from './CustomProviderConfig.js';

const USAGE_OPTIONS = MODEL_CATEGORIES.map(([value, label]) => ({ value, label }));

export default function CustomModelImport({ category, models, discovery, busy, onFetch, onImport, onClose }) {
  const [usage, setUsage] = useState(category ?? 'chat');
  const [query, setQuery] = useState('');
  const [manual, setManual] = useState('');
  const [checked, setChecked] = useState([]);
  const imported = new Set(models.filter(model => model.usage === usage).map(model => model.rawModelId));
  const term = query.trim().toLowerCase();
  const visible = discovery?.discoveryAvailable
    ? discovery.ids.filter(id => !imported.has(id) && id.toLowerCase().includes(term))
    : [];
  const suggested = new Set(discovery?.suggestedIds ?? []);
  const manualId = manual.trim();
  const candidates = [...new Set([...checked, ...(manualId ? [manualId] : [])])].filter(id => !imported.has(id));
  const invalidManual = manualId && (new TextEncoder().encode(manualId).length > 256 || [...manualId].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127));

  const save = async (event) => {
    event.preventDefault();
    if (busy || invalidManual || !candidates.length) return;
    const saved = new Set(await onImport(candidates, usage));
    setChecked(value => value.filter(id => !saved.has(id)));
    if (saved.has(manualId)) setManual('');
  };

  return (
    <form aria-label="添加模型" onSubmit={save} className="flex flex-col gap-[10px] rounded-medium border border-stroke-normal bg-surface-card p-[12px]">
      <div className="flex flex-wrap items-center gap-[8px]">
        <Select label="模型用途" menuAriaLabel="模型用途" options={USAGE_OPTIONS} value={usage}
          displayValue={USAGE_OPTIONS.find(option => option.value === usage)?.label}
          disabled={busy} onChange={value => { setUsage(value); setChecked([]); }} />
        <Button variant="secondary" type="button" disabled={busy} onClick={onFetch}>拉取可导入模型</Button>
      </div>
      {discovery?.status === 'failed' && (
        <p role="status" className="m-0 text-text-danger">{getCustomProviderMessage(discovery.error, '连接测试失败，请核对配置')}</p>
      )}
      {discovery?.status === 'connected' && !discovery.discoveryAvailable && (
        <p role="status" className="m-0 text-text-secondary">当前接口未提供模型目录，可手动输入模型 ID。</p>
      )}
      {discovery?.discoveryAvailable && (
        <>
          <TextField aria-label="搜索可导入模型" placeholder="搜索模型 ID" value={query} disabled={busy}
            onChange={event => setQuery(event.target.value)} />
          {visible.length ? (
            <ul className="m-0 flex max-h-[168px] list-none flex-col gap-[8px] overflow-y-auto p-0" aria-label="可导入模型">
              {visible.map(id => {
                const selected = checked.includes(id);
                return (
                  <li key={id} className="flex items-center gap-[8px]">
                    <Checkbox aria-label={`选择 ${id}`} checked={selected} disabled={busy}
                      onChange={() => setChecked(current => selected ? current.filter(value => value !== id) : [...current, id])} />
                    <span className="min-w-0 break-all text-text-primary">{id}</span>
                    {suggested.has(id) && <span className="shrink-0 text-font-size-12 text-text-accent">推荐</span>}
                  </li>
                );
              })}
            </ul>
          ) : <p role="status" className="m-0 text-text-secondary">没有匹配且尚未导入的模型</p>}
        </>
      )}
      <TextField label="手动输入模型 ID" aria-label="手动输入模型 ID" value={manual}
        disabled={busy} onChange={event => setManual(event.target.value)} />
      {!!manualId && imported.has(manualId) && <p role="status" className="m-0 text-text-secondary">此模型已导入当前用途。</p>}
      {invalidManual && <p role="status" className="m-0 text-text-danger">模型 ID 须为 256 字节以内，且不含控制字符。</p>}
      <div className="flex justify-end gap-[8px]">
        <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>取消</Button>
        <Button type="submit" disabled={busy || !!invalidManual || !candidates.length}>
          {candidates.length ? `导入（${candidates.length}）` : '导入'}
        </Button>
      </div>
    </form>
  );
}
