import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiGetProjectRecord, apiUpdateProjectRecord } from '../api/project';
import { apiUpdateSubject } from '../api/subject';
import { getAuthSessionGeneration } from '../api/request';
import { showGlobalToast } from '../stores/toastStore';

/** 只维护项目和角色的默认音色身份。台词有独立指定时保留其优先级。 */
export function useStoryboardVoices(projectId, chars) {
  const session = getAuthSessionGeneration();
  const scope = session + ':' + projectId;
  const lifetime = useRef(null);
  const [project, setProject] = useState(null);
  const [changes, setChanges] = useState(null);
  const current = project?.scope === scope ? project : null;
  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    const { signal } = controller;
    lifetime.current = signal;
    apiGetProjectRecord(projectId, { signal }).then(record => {
      if (signal.aborted || getAuthSessionGeneration() !== session) return;
      setProject(previous => previous?.scope === scope && previous.revision > record.revision
        ? previous : { scope, revision: record.revision, narratorVoiceRef: record.narratorVoiceRef });
    }).catch(error => {
      if (!signal.aborted && error.name !== 'AbortError') console.warn('[分镜] 旁白音色读取失败', error);
    });
    return () => controller.abort();
  }, [projectId, session, scope]);

  const globalVoiceParams = useMemo(() => {
    const defaults = new Map(chars.map(character => [character.id, character.voiceRef ?? character.voice_id]));
    if (changes?.scope === scope) for (const [id, ref] of changes.voices) defaults.set(id, ref);
    defaults.set('旁白', current?.narratorVoiceRef);
    return defaults;
  }, [chars, changes, current, scope]);

  const handleStoryboardVoiceChange = useCallback(async (role, voiceRef, character) => {
    const signal = lifetime.current;
    if (!signal || signal.aborted || getAuthSessionGeneration() !== session) return false;
    try {
      if (role === '旁白') {
        const revision = current?.revision ?? (await apiGetProjectRecord(projectId, { signal })).revision;
        const saved = await apiUpdateProjectRecord(projectId, { baseRevision: revision, narratorVoiceRef: voiceRef }, { signal });
        if (signal.aborted || getAuthSessionGeneration() !== session) return false;
        setProject({ scope, revision: saved.revision, narratorVoiceRef: saved.narratorVoiceRef });
      } else {
        if (!character?.id) throw new Error('未找到对应的配音角色');
        const saved = await apiUpdateSubject(projectId, character.id, { voiceRef });
        if (signal.aborted || getAuthSessionGeneration() !== session) return false;
        if (saved.id !== character.id || saved.voiceRef !== voiceRef) throw new Error('角色音色保存结果未确认');
        setChanges(previous => ({
          scope, voices: new Map(previous?.scope === scope ? previous.voices : []).set(character.id, voiceRef),
        }));
      }
      showGlobalToast('音色保存成功', 'success');
      return true;
    } catch (error) {
      if (signal.aborted || error.name === 'AbortError' || getAuthSessionGeneration() !== session) return false;
      if (current && role === '旁白' && error.status === 409) {
        setProject(previous => previous === current ? { ...current, revision: undefined } : previous);
      }
      showGlobalToast(error.message || '音色保存失败，请稍后重试', 'error');
      return false;
    }
  }, [current, projectId, session, scope]);
  return { globalVoiceParams, handleStoryboardVoiceChange };
}
