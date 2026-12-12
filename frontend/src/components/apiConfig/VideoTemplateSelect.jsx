import RemoteReadStatus from '../feedback/RemoteReadStatus';
import { Select } from '../ui';
import { API_CONFIG_LAYER } from './ApiConfigLayers.js';

export default function VideoTemplateSelect({ options, selected, onChange, loading, error, onRetry, busy }) {
  return (
    <>
      <Select label="协议模板" menuAriaLabel="视频协议模板" width="100%" options={options}
        value={selected?.value} displayValue={selected?.label ?? '请选择协议模板'}
        loading={loading} disabled={busy} onChange={onChange} menuStyle={{ zIndex: API_CONFIG_LAYER.selectMenu }} />
      {error && <RemoteReadStatus error={error} onRetry={onRetry} />}
    </>
  );
}
