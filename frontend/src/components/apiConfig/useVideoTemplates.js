import { useEffect, useState } from 'react';
import { apiGetCustomVideoTemplates } from '../../api/config.js';
import { getAuthSessionGeneration } from '../../api/request.js';

const templateValue = ({ driver, operation, submitPath }) => JSON.stringify([driver, operation, submitPath]);

export default function useVideoTemplates(active, model) {
  const [options, setOptions] = useState(null);
  const [value, setValue] = useState(() => model ? templateValue(model) : '');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!active || options || error) return;
    const controller = new AbortController();
    const generation = getAuthSessionGeneration();
    const current = () => !controller.signal.aborted && generation === getAuthSessionGeneration();
    apiGetCustomVideoTemplates({ signal: controller.signal }).then(({ templates }) => {
      if (!current()) return;
      if (!templates.length) {
        setError('暂无可用的视频协议模板');
        return;
      }
      setOptions(templates.map(template => ({
        value: templateValue(template), label: template.name,
        driver: template.driver, operation: template.operation, submitPath: template.submitPath,
      })));
    }).catch(cause => {
      if (current() && cause.name !== 'AbortError') setError('无法读取视频协议模板，请重试');
    });
    return () => controller.abort();
  }, [active, options, error]);

  const selected = options?.find(option => option.value === value);
  return {
    options: options ?? [], selected, onChange: setValue,
    loading: active && options === null && !error,
    error, onRetry: () => setError(''),
  };
}
