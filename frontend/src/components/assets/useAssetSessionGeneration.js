import { useSyncExternalStore } from 'react';
import { getAuthSessionGeneration } from '../../api/request.js';

function subscribe(listener) {
  window.addEventListener('auth:session-changed', listener);
  return () => window.removeEventListener('auth:session-changed', listener);
}

export default function useAssetSessionGeneration() {
  return useSyncExternalStore(subscribe, getAuthSessionGeneration, getAuthSessionGeneration);
}
