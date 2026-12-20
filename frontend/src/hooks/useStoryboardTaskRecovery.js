import { readShotMediaGeneration, recoverShotMediaSubmission } from '../api/ShotMediaGeneration';
import { addPendingTask } from '../utils/taskPersistence';
import { useEffect, useRef } from 'react';
import { getEpisodeId } from '../components/storyboard/storyboardControlUtils';
import { getPendingTasks, removePendingTask } from '../utils/taskPersistence';

export default function useStoryboardTaskRecovery({
  projectId,
  ownerId,
  captureGenerationScope,
  episode,
  showToast,
  beginMediaTask,
  addPendingCandidate,
  removePendingCandidate,
  setGenVideoHistoryMap,
  setGenImageHistoryMap,
  onResumeStoryboard,
  onMediaRecovered,
}) {
  const episodeId = typeof episode === 'string' ? null : getEpisodeId(episode);
  const callbacksRef = useRef({});
  useEffect(() => {
    callbacksRef.current = {
      showToast,
      beginMediaTask,
      addPendingCandidate,
      removePendingCandidate,
      setGenVideoHistoryMap,
      setGenImageHistoryMap,
      onResumeStoryboard,
      onMediaRecovered,
    };
  }, [
    showToast,
    beginMediaTask,
    addPendingCandidate,
    removePendingCandidate,
    setGenVideoHistoryMap,
    setGenImageHistoryMap,
    onResumeStoryboard,
    onMediaRecovered,
  ]);

  useEffect(() => {
    if (!projectId || !episodeId) return;

    let pending;
    try {
      pending = getPendingTasks(projectId, episodeId).filter((task) => (
        ownerId && String(task.ownerId) === String(ownerId)
      ));
    } catch (error) {
      callbacksRef.current.showToast(error.message, 'error');
      return;
    }
    if (pending.length === 0) return;
    let active = true;
    const callbacks = callbacksRef.current;
    const isScopeCurrent = captureGenerationScope();
    const isCurrent = () => active && isScopeCurrent();
    const finishMediaTask = (task, setHistory, finish) => {
      try { removePendingTask(projectId, task.taskId, ownerId); }
      catch (error) {
        callbacks.showToast(error.message, 'error');
        return;
      }
      callbacks.removePendingCandidate(task.taskId, task.shotId);
      setHistory((prev) => isCurrent() ? ({
        ...prev,
        [task.shotId]: (prev[task.shotId] ?? []).filter((item) => item.id !== `pending-resume-${task.taskId}`),
      }) : prev);
      finish();
    };

    const resumeMedia = async (original) => {
      let task = original; let settled = false;
      const finish = callbacks.beginMediaTask(task.type, task.shotId, task.taskId);
      try {
        if (task.submissionUnknown) {
          const accepted = await recoverShotMediaSubmission(projectId, episodeId, task.shotId, task.type, raw => {
            addPendingTask(projectId, { ...task, taskId: raw.id, submissionUnknown: false });
            removePendingTask(projectId, task.taskId, ownerId);
          }, task.taskId.startsWith("submission-") ? task.taskId : undefined);
          if (!accepted) throw new Error('原提交缺少可恢复身份，请保留记录并核对原请求');
          if (!isCurrent()) return;
          const taskId = accepted.task_id || accepted.id;
          addPendingTask(projectId, { ...task, taskId, submissionUnknown: false });
          removePendingTask(projectId, task.taskId, ownerId);
          task = { ...task, taskId, submissionUnknown: false };
        }
        callbacks.addPendingCandidate(task.shotId, task.type, task.taskId);
        for (let attempt = 0; attempt < 1200; attempt++) {
          if (attempt) await new Promise(resolve => setTimeout(resolve, 3000));
          if (!isCurrent()) return;
          const current = await readShotMediaGeneration(projectId, task.taskId, task.shotId, task.type);
          if (!isCurrent()) return;
          if (current.results.length) await callbacks.onMediaRecovered(task.shotId, current, task.type, isCurrent);
          if (['completed','failed'].includes(current.status)) {
            settled = true;
            if (current.status === 'failed') throw new Error(current.error || '生成失败，成功结果保留');
            break;
          }
          // 页面自动恢复不重复提示历史unknown；finally释放占位，原记录仍保留。
          if (current.status === 'unknown') return;
        }
      } catch (error) { if (isCurrent()) callbacks.showToast(error.message, 'error'); }
      finally {
        if (isCurrent()) {
          if (settled) finishMediaTask(task, task.type === 'image' ? callbacks.setGenImageHistoryMap : callbacks.setGenVideoHistoryMap, finish);
          else { callbacks.removePendingCandidate(task.taskId, task.shotId); finish(); }
        }
      }
    };

    pending.forEach((task) => {
      if (!isCurrent()) return;
      if (['video','image'].includes(task.type)) resumeMedia(task);
    });
    const resumeStoryboards = async () => {
      const tasks = pending.filter(task => task.type === 'storyboard');
      const accepted = new Set(tasks.filter(task => !task.submissionUnknown).map(task => task.requestId));
      for (const task of tasks) {
        if (!isCurrent()) return;
        if (task.submissionUnknown && task.requestId && accepted.has(task.requestId)) continue;
        await callbacksRef.current.onResumeStoryboard(task.submissionUnknown ? { ...task, taskId: null } : task, isCurrent);
      }
    };
    void resumeStoryboards();
    return () => { active = false; };
  }, [projectId, ownerId, episodeId, captureGenerationScope]);
}
