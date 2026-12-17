import { useEffect, useRef } from 'react';
import { apiGetScriptTask } from '../api/subject.js';
import { dramaCompleted } from '../api/dramaRequest.js';
import { getEpisodeId } from '../components/storyboard/storyboardControlUtils';
import { getPendingTasks, removePendingTask } from '../utils/taskPersistence';

export default function useStoryboardTaskRecovery({
  projectId,
  ownerId,
  captureGenerationScope,
  episode,
  pollTask,
  showToast,
  setIsGenerating,
  setEpisodeGenerationError,
  beginMediaTask,
  addPendingCandidate,
  removePendingCandidate,
  setGenVideoHistoryMap,
  setGenImageHistoryMap,
  onStoryboardRecovered,
  onMediaRecovered,
}) {
  const episodeId = typeof episode === 'string' ? null : getEpisodeId(episode);
  const callbacksRef = useRef({});
  useEffect(() => {
    callbacksRef.current = {
      pollTask,
      showToast,
      setIsGenerating,
      setEpisodeGenerationError,
      beginMediaTask,
      addPendingCandidate,
      removePendingCandidate,
      setGenVideoHistoryMap,
      setGenImageHistoryMap,
      onStoryboardRecovered,
      onMediaRecovered,
    };
  }, [
    pollTask,
    showToast,
    setIsGenerating,
    setEpisodeGenerationError,
    beginMediaTask,
    addPendingCandidate,
    removePendingCandidate,
    setGenVideoHistoryMap,
    setGenImageHistoryMap,
    onStoryboardRecovered,
    onMediaRecovered,
  ]);

  useEffect(() => {
    if (!projectId || !episodeId) return;

    let pending;
    try {
      pending = getPendingTasks(projectId, episodeId).filter((task) => (
        ownerId && String(task.ownerId) === String(ownerId) && !task.directorInput && !task.mediaInput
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

    const readTask = async (task, maxPolls) => {
      if (task.submissionUnknown) throw new Error('提交结果尚未确认，请先核对后台任务，勿重复生成');
      const current = await apiGetScriptTask(projectId, task.taskId);
      if (!isCurrent()) return null;
      if (current.id !== task.taskId || current.projectId !== projectId) throw new Error('分镜任务响应与原编号不符');
      return ['pending', 'running'].includes(current.state)
        ? callbacks.pollTask(task.taskId, maxPolls, isCurrent)
        : current;
    };

    const resumeStoryboard = async (task) => {
      let settled = false;
      callbacksRef.current.setIsGenerating(true);
      callbacksRef.current.setEpisodeGenerationError(false);
      try {
        const finalTask = await readTask(task, 1000);
        if (!isCurrent()) return;
        if (finalTask.itemId !== episodeId || !['storyboard_generate', 'storyboard_rework'].includes(finalTask.action)) {
          throw new Error('分镜任务与当前分集不符');
        }
        if (['failed', 'conflicted'].includes(finalTask.state)) {
          settled = true;
          dramaCompleted(finalTask, '分镜生成');
        }
        if (finalTask.state !== 'succeeded') throw new Error('任务状态尚未确认，请重新进入当前分集恢复查询');
        await callbacks.onStoryboardRecovered(episodeId, isCurrent);
        settled = isCurrent();
      } catch (error) {
        if (!isCurrent()) return;
        console.error('[StoryboardPage] 恢复重新分镜任务失败:', task.taskId, error);
        callbacksRef.current.setEpisodeGenerationError(true);
        callbacks.showToast(task.submissionUnknown ? error.message : settled ? error.message : '任务读取暂时失败，已保留任务，请重新进入当前分集恢复查询', 'error');
      } finally {
        if (isCurrent() && settled) {
          try {
            removePendingTask(projectId, task.taskId, ownerId);
            callbacks.setIsGenerating(false);
          } catch (error) {
            callbacks.setEpisodeGenerationError(true);
            callbacks.showToast(error.message, 'error');
          }
        }
      }
    };

    const resumeMedia = async (task) => {
      const { type, shotId, taskId } = task;
      const video = type === 'video';
      const label = video ? '视频' : '图片';
      const setHistory = video ? callbacks.setGenVideoHistoryMap : callbacks.setGenImageHistoryMap;
      const finish = callbacks.beginMediaTask(type, shotId, taskId);
      const pendingId = `pending-resume-${taskId}`;
      callbacks.addPendingCandidate(shotId, type, taskId, `pending-${taskId}`);
      setHistory(previous => isCurrent() ? {
        ...previous,
        [shotId]: [...(previous[shotId] ?? []).filter(item => item.id !== pendingId),
          { url: null, settled: false, id: pendingId }],
      } : previous);
      let settled = false;
      try {
        const finalTask = await readTask(task, video ? 1200 : 1000);
        if (!isCurrent()) return;
        if (finalTask.action !== `shot_${type}`) throw new Error('分镜任务类型与原记录不符');
        if (['failed', 'conflicted'].includes(finalTask.state)) {
          settled = true;
          dramaCompleted(finalTask, `${label}生成`, shotId);
        }
        const candidateIds = Array.isArray(finalTask.output)
          ? finalTask.output.find(item => item.shotId === shotId)?.candidateIds
          : null;
        if (finalTask.state !== 'succeeded' || !candidateIds?.length) throw new Error('任务结果尚未确认');
        await callbacks.onMediaRecovered({ shotId, taskId, type, candidateIds }, isCurrent);
        settled = isCurrent();
      } catch (error) {
        if (!isCurrent()) return;
        console.error(`[StoryboardPage] 恢复${label}任务失败:`, taskId, error);
        callbacks.showToast(task.submissionUnknown || settled ? error.message
          : `${label}任务读取或候选回读暂时失败，已保留任务，请重新进入当前分集恢复查询`, 'error');
      } finally {
        if (isCurrent() && settled) finishMediaTask(task, setHistory, finish);
      }
    };

    pending.forEach((task) => {
      if (!isCurrent()) return;
      if (task.type === 'storyboard') resumeStoryboard(task);
      else if (task.type === 'video' || task.type === 'image') resumeMedia(task);
    });
    return () => { active = false; };
  }, [projectId, ownerId, episodeId, captureGenerationScope]);
}
