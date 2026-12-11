import RemoteReadStatus from '../feedback/RemoteReadStatus';
import { Select } from '../ui';
import { API_CONFIG_LAYER } from './ApiConfigLayers.js';
import { OUTPAINT_ONLY_MESSAGE } from './CustomProviderConfig.js';

export default function ImageTemplateSelect({ options, selected, onChange, loading, error, onRetry, busy }) {
  return (
    <>
      <Select label="协议模板" menuAriaLabel="图片协议模板" width="100%" options={options}
        value={selected?.value} displayValue={selected?.label ?? '请选择协议模板'}
        loading={loading} disabled={busy} onChange={onChange} menuStyle={{ zIndex: API_CONFIG_LAYER.selectMenu }} />
      {error && <RemoteReadStatus error={error} onRetry={onRetry} />}
      {selected?.operation === 'image.outpaint' && (
        <p role="status" className="m-0 text-font-size-12 text-text-secondary">{OUTPAINT_ONLY_MESSAGE}</p>
      )}
    </>
  );
}
