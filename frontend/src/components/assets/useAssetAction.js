import { useRef, useState } from 'react';

export default function useAssetAction(execute, onSuccess) {
  const pending = useRef(null);
  const running = useRef(false);
  const [state, setState] = useState({ busy: false, error: null, uncertain: false });

  const submit = async (input) => {
    if (running.current) return;
    running.current = true;
    const payload = pending.current ?? { ...input, requestId: crypto.randomUUID() };
    pending.current = payload;
    setState({ busy: true, error: null, uncertain: false });
    try {
      const result = await execute(payload);
      pending.current = null;
      setState({ busy: false, error: null, uncertain: false });
      onSuccess(result, payload);
    } catch (error) {
      if (error.name === 'AbortError') {
        setState({ busy: false, error, uncertain: true });
        return;
      }
      const uncertain = !error.status || error.status >= 500 || error.status === 408;
      if (!uncertain) pending.current = null;
      setState({ busy: false, error, uncertain });
    } finally {
      running.current = false;
    }
  };

  return { ...state, submit };
}
