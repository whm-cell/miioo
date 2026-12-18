/**
 * @file useDubbingVoice.js
 * @structure-index
 * 2026-12-18 工作台和画布的草稿仅保存音色身份。恢复、切换型号和发送前按当前账号读取资格。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { getAuthSessionGeneration } from '../api/request';
import { readUsableDubbingVoice } from '../api/voices';

export function useDubbingVoice(voiceRef, modelRef, providerId) {
  const session = getAuthSessionGeneration();
  const [revision, setRevision] = useState(0);
  const [detail, setDetail] = useState(null);
  const request = useRef(null);
  const scope = useMemo(() => ({ voiceRef, modelRef, providerId, session, revision }),
    [voiceRef, modelRef, providerId, session, revision]);
  const current = detail?.scope === scope ? detail : null;

  useEffect(() => {
    if (!scope.voiceRef || !scope.modelRef) return;
    const controller = new AbortController();
    const { signal } = controller;
    const active = () => !signal.aborted && scope.session === getAuthSessionGeneration();
    let busy = false;
    const read = async () => {
      if (!active() || busy) return;
      busy = true;
      try {
        const voice = await readUsableDubbingVoice(scope.voiceRef, scope.modelRef, scope.providerId, signal);
        if (!active()) return;
        setDetail({ scope, voice });
        return voice;
      } catch (error) {
        if (!active()) return;
        const message = error.status === 404 ? '原音色已不可用，请重新选择' : error.message || '无法确认音色，请重试';
        setDetail({ scope, error: message });
      } finally {
        busy = false;
      }
    };
    request.current = { scope, read };
    void read();
    return () => {
      controller.abort();
      request.current = null;
    };
  }, [scope]);

  const error = voiceRef && !modelRef ? '模型不可用，请重新选择模型' : current?.error;
  const loading = Boolean(voiceRef && modelRef && !current);
  return {
    error, loading,
    name: error ? '音色不可用，请重选' : loading ? '正在读取音色…' : current?.voice.name,
    reselect: () => setRevision(value => value + 1),
    checkBeforeSend: async () => request.current?.scope === scope ? request.current.read() : undefined,
  };
}
