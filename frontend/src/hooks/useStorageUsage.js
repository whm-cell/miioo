import { useCallback, useEffect, useRef, useState } from 'react';
import { hasAuthSession } from '../api/request';
import { apiAcknowledgeStorageReminder, apiGetStorageUsage } from '../api/user';
import useLatestRequest from './useLatestRequest';

export default function useStorageUsage(ownerId) {
  const [reading, setReading] = useState(null);
  const [dismissed, setDismissed] = useState(null);
  const [receipt, setReceipt] = useState(null);
  const attempted = useRef(null);
  const latestRead = useLatestRequest();
  const latestAck = useLatestRequest();

  const refresh = useCallback(async ({ signal } = {}) => {
    if (!ownerId || !hasAuthSession() || signal?.aborted) return;
    const isCurrent = latestRead();
    try {
      const usage = await apiGetStorageUsage({ signal });
      if (isCurrent()) setReading({ ownerId, usage });
    } catch (error) {
      if (isCurrent() && error.name !== 'AbortError') setReading({ ownerId, error });
    }
  }, [latestRead, ownerId]);

  useEffect(() => {
    if (!ownerId) return;
    const controller = new AbortController();
    const update = () => void refresh({ signal: controller.signal });
    queueMicrotask(update);
    window.addEventListener('storage:write-success', update);
    window.addEventListener('focus', update);
    return () => {
      controller.abort();
      window.removeEventListener('storage:write-success', update);
      window.removeEventListener('focus', update);
    };
  }, [ownerId, refresh]);

  const current = ownerId && reading?.ownerId === ownerId ? reading : null;
  const usage = current?.usage;
  const version = usage?.reminderVersion;
  const reminderKey = version && `${ownerId}:${version}`;
  const showReminder = reminderKey && usage.thresholdReminderPending && ['warning', 'full'].includes(usage.status)
    && dismissed !== reminderKey;

  const acknowledge = useCallback(async () => {
    const isCurrent = latestAck();
    try {
      await apiAcknowledgeStorageReminder(version);
      if (isCurrent()) setReceipt({ key: reminderKey });
    } catch (error) {
      if (isCurrent() && error.name !== 'AbortError') setReceipt({ key: reminderKey, error });
    }
  }, [latestAck, reminderKey, version]);

  useEffect(() => {
    if (!showReminder || attempted.current === reminderKey) return;
    attempted.current = reminderKey;
    void acknowledge();
  }, [acknowledge, reminderKey, showReminder]);

  return {
    usage,
    error: current?.error,
    refresh,
    reminder: showReminder ? usage : null,
    dismissReminder: () => setDismissed(reminderKey),
    reminderError: receipt && receipt.key === reminderKey ? receipt.error ?? null : null,
    acknowledge,
  };
}
