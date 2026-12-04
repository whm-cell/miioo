import { useCallback, useEffect, useRef, useState } from 'react';
import {
  apiCancelConversation, apiGetConversationHistory, apiGetConversationRequest,
  apiResumeConversationRequest, apiSendConversationMessage, apiSetConversationModel, apiSubscribeConversation, followConversationRequest,
  conversationScriptSegment, mergeConversationReceipt,
} from '../api/conversations.js';
import { apiAdoptScriptTurn, apiGetOrCreateScriptDialogue, apiGetScriptWorkspace } from '../api/subject.js';
import { getAuthRequestSignal } from '../api/request.js';
import { scriptHistoryView } from '../utils/DramaScriptView.js';

const active = status => status === 'accepted' || status === 'input-persisted';
const confirmedRejection = error => error.status >= 400 && error.status < 500 && error.status !== 408;
const retryableContext = new Set(['CONVERSATION_CONTEXT_UNAVAILABLE', 'CONVERSATION_CONTEXT_TOO_LARGE']);
const continuationRejection = new Map([
  ['SCRIPT_DRAFT_SOURCE_CHANGED', '原剧本版本已更新，已保留本轮未完成回复'],
  ['SCRIPT_DRAFT_MODEL_CHANGED', '原对话模型已变更，已保留本轮未完成回复'],
  ['SCRIPT_DRAFT_RESUME_UNAVAILABLE', '本轮已无法继续，已保留本轮未完成回复'],
]);
const unavailableCheckpoint = new Map([
  ['SCRIPT_DRAFT_PLAN_MISSING', '本轮未得到可核对的总集数，已保留未完成回复'],
  ['SCRIPT_DRAFT_PROGRESS_UNAVAILABLE', '本轮没有可继续的完整场次，已保留未完成回复'],
  ['SCRIPT_DRAFT_SOURCE_CHANGED', continuationRejection.get('SCRIPT_DRAFT_SOURCE_CHANGED')],
]);

function continuationProgress(receipt) {
  const progress = receipt?.scriptProgress;
  if (receipt?.status !== 'completed' || receipt.truncation?.reason !== 'max-tokens' || receipt.scriptResumeError || !progress) return null;
  const { segment, episodeCount, episode, scene } = progress;
  if (receipt.scriptSegment !== undefined && segment !== receipt.scriptSegment) return null;
  if (!Number.isSafeInteger(segment) || segment < 0 || !Number.isSafeInteger(episodeCount) || !Number.isSafeInteger(episode)
    || episode < 1 || episode > episodeCount || !Number.isSafeInteger(scene) || scene < 1) return null;
  return progress;
}

function scriptMessageText({ text, episodeCount, episodeDuration }) {
  const count = episodeCount == null ? '自动' : `${episodeCount}集`;
  const duration = episodeDuration == null ? '自动' : `${episodeDuration}秒`;
  return `【目标集数：${count}；单集时长：${duration}】\n${text}`;
}

function conversationJournal(ownerId, projectId) {
  const key = `miioo:script-turn:${ownerId}:${projectId}`;
  return {
    read() {
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      const value = JSON.parse(raw);
      if (value.ownerId !== ownerId || value.projectId !== projectId || !value.conversationId || !value.requestId) {
        throw new Error('对话续查记录无效');
      }
      return value;
    },
    save(turn) {
      if (!ownerId) throw new Error('请先确认当前登录账号');
      const text = JSON.stringify({ ownerId, projectId, conversationId: turn.conversationId,
        requestId: turn.requestId, cancelRequested: Boolean(turn.cancelRequested),
        ...(turn.resumeSegment !== undefined ? { resumeSegment: turn.resumeSegment } : {}),
        ...(turn.acknowledgedScriptSegment && { acknowledgedScriptSegment: turn.acknowledgedScriptSegment }),
        ...(turn.resumeRejected ? { resumeRejected: turn.resumeRejected } : {}),
        ...(turn.retryable ? { retryable: true, input: turn.input } : {}),
        ...(turn.completed ? { completed: true } : {}),
        ...(turn.trackAdoption ? { trackAdoption: true, workspaceRevision: turn.workspaceRevision,
          adoption: turn.adoption } : {}) });
      localStorage.setItem(key, text);
      if (localStorage.getItem(key) !== text) throw new Error('无法保存本轮对话编号');
    },
    clear(requestId) {
      if (this.read()?.requestId === requestId) localStorage.removeItem(key);
    },
  };
}

export function useScriptDialogue(projectId, ownerId, authGeneration) {
  const [messages, setMessages] = useState([]);
  const [activeMessageId, setActiveMessageId] = useState(null);
  const [receipt, setReceipt] = useState(null);
  const [pendingAdoption, setPendingAdoption] = useState(null);
  const [error, setError] = useState('');
  const [retryInput, setRetryInput] = useState(null);
  const scopeRef = useRef(null);
  const turnRef = useRef(null);
  const restoreRef = useRef(null);

  useEffect(() => {
    const scope = new AbortController();
    scopeRef.current = scope;
    turnRef.current = null;
    restoreRef.current = null;
    return () => {
      scope.abort();
      setActiveMessageId(null);
      setMessages([]);
      setReceipt(null);
      setPendingAdoption(null);
      setError('');
      setRetryInput(null);
    };
  }, [authGeneration, ownerId, projectId]);

  const refreshHistory = useCallback(async (conversationId, signal) => {
    const history = await apiGetConversationHistory(conversationId, { signal });
    signal.throwIfAborted();
    setMessages(scriptHistoryView(history));
  }, []);

  const cancel = useCallback(async (turn, signal) => {
    if (!turn.cancelRequested || !turn.acknowledged || turn.cancelling) return;
    turn.cancelling = true;
    try {
      const latest = await apiGetConversationRequest(turn.conversationId, turn.requestId, { signal });
      const current = mergeConversationReceipt(turn.conversationId, turn.requestId, turn.observedReceipt, latest);
      if (!active(current.status)) return;
      const result = await apiCancelConversation(turn.conversationId, { signal });
      if (result.requested && result.requestId !== turn.requestId) throw new Error('停止回执与原轮次不符');
      turn.cancelRequested = false;
      if (turn.owned && !turn.completed) {
        const journal = conversationJournal(ownerId, projectId);
        if (journal.read()?.requestId === turn.requestId) journal.save(turn);
      }
    } catch (cause) {
      if (!signal.aborted) setError(cause.message);
    } finally {
      turn.cancelling = false;
    }
  }, [ownerId, projectId]);

  const settle = useCallback(async (turn, initial, signal, onCompleted) => {
    const { conversationId, requestId } = turn;
    const recordSegment = value => {
      const segment = conversationScriptSegment(value);
      if (!turn.owned || segment <= (turn.acknowledgedScriptSegment ?? 0)) return;
      turn.acknowledgedScriptSegment = segment;
      const journal = conversationJournal(ownerId, projectId);
      const saved = journal.read();
      if (saved?.requestId === requestId && segment > (saved.acknowledgedScriptSegment ?? 0)) {
        journal.save({ ...saved, acknowledgedScriptSegment: segment });
      }
    };
    const observed = mergeConversationReceipt(conversationId, requestId, turn.observedReceipt, initial);
    turn.observedReceipt = observed;
    recordSegment(observed);
    if (observed && active(observed.status)) await cancel(turn, signal);
    const minScriptSegment = turn.acknowledgedScriptSegment ?? 0;
    const outcome = observed && !active(observed.status) && conversationScriptSegment(observed) >= minScriptSegment ? observed
      : await followConversationRequest(conversationId, requestId, {
        signal, initial: observed, minScriptSegment, observedReceipt: () => turn.observedReceipt, onReceipt: recordSegment,
      });
    signal.throwIfAborted();
    turn.previewClosed = true;
    const mayResume = continuationProgress(outcome);
    const rejected = mayResume && mayResume.segment === turn.resumeSegment ? continuationRejection.get(turn.resumeRejected) : null;
    setReceipt(rejected ? { ...outcome, scriptProgress: undefined } : outcome);
    const truncated = outcome.truncation?.reason === 'max-tokens';
    const completedText = outcome.status === 'completed' && !truncated;
    const needsAdoption = completedText && turn.owned && turn.trackAdoption;
    if (needsAdoption || (mayResume && turn.owned)) {
      turn.completed = true;
      conversationJournal(ownerId, projectId).save(turn);
    }
    setPendingAdoption(needsAdoption ? outcome : null);
    if (completedText) await onCompleted?.(outcome);
    try {
      await refreshHistory(turn.conversationId, signal);
    } catch (cause) {
      signal.throwIfAborted();
      if (outcome.status !== 'completed') throw cause;
      setError(`本轮对话已完成，读取对话历史失败（${cause.message}）`);
    }
    if (outcome.status === 'unknown') throw new Error(`原轮次结果待确认（${turn.requestId}）`);
    if (turn.owned && !needsAdoption && !mayResume) conversationJournal(ownerId, projectId).clear(turn.requestId);
    if (rejected) setError(rejected);
    if (truncated && !mayResume && outcome.status === 'completed') {
      setError(unavailableCheckpoint.get(outcome.scriptResumeError) ?? '本轮回复未写完，已保留原对话');
    }
    if (outcome.status === 'failed') setError(outcome.error ? `对话未能完成（${outcome.error}）` : '对话未能完成');
    if (outcome.status === 'cancelled') setError('本轮对话已停止');
  }, [cancel, ownerId, projectId, refreshHistory]);

  const adopt = useCallback(async (outcome, workspace, { signal }) => {
    signal.throwIfAborted();
    if (outcome.truncation?.reason === 'max-tokens') throw new Error('本轮回复未写完，暂时无法采纳');
    const conflict = () => Object.assign(new Error('剧本版本已更新'), { code: 'REVISION_CONFLICT' });
    const journal = conversationJournal(ownerId, projectId);
    const clearAdoption = () => {
      journal.clear(outcome.requestId);
      setPendingAdoption(null);
    };
    const original = journal.read();
    if (!original?.trackAdoption || !original.completed || original.requestId !== outcome.requestId
      || original.conversationId !== outcome.conversationId) {
      setPendingAdoption(null);
      throw conflict();
    }
    // Earlier blank-workspace submissions could bind a conversation without recording its new revision.
    const changed = original.workspaceRevision === undefined ? Boolean(workspace.text.trim())
      : workspace.revision !== original.workspaceRevision;
    if (!original.adoption && (changed || workspace.stage === 'published')) {
      clearAdoption();
      throw conflict();
    }
    const input = original.adoption ?? { baseRevision: workspace.revision, requestId: crypto.randomUUID() };
    if (!original.adoption) journal.save({ ...original, adoption: input });
    let result;
    try {
      result = await apiAdoptScriptTurn(projectId, {
        ...input, conversationId: outcome.conversationId, turnRequestId: outcome.requestId, signal,
      });
    } catch (error) {
      signal.throwIfAborted();
      if (['REVISION_CONFLICT', 'SCRIPT_PUBLISHED', 'SCRIPT_DRAFT_SOURCE_CHANGED', 'SCRIPT_DRAFT_RESUME_UNAVAILABLE'].includes(error.code)) clearAdoption();
      else if (confirmedRejection(error)) {
        const current = journal.read();
        if (current?.adoption?.requestId === input.requestId) journal.save({ ...current, adoption: undefined });
      }
      throw error;
    }
    signal.throwIfAborted();
    if (workspace.revision !== input.baseRevision && workspace.revision !== result.revision) {
      clearAdoption();
      throw conflict();
    }
    const latest = result.applied ? await apiGetScriptWorkspace(projectId, { signal }) : { ...workspace, ...result };
    signal.throwIfAborted();
    clearAdoption();
    if (latest.revision !== result.revision) throw conflict();
    return { workspace: latest, truncation: result.truncation, draftIssue: result.draftIssue,
      estimateAdjustment: result.applied ? result.estimateAdjustment : undefined };
  }, [ownerId, projectId]);

  const restore = useCallback(async (conversationId, signal, { onContinuationCompleted } = {}) => {
    if (!conversationId || turnRef.current?.observing) return;
    const restoring = {};
    restoreRef.current = restoring;
    setError('');
    setPendingAdoption(null);
    setReceipt(null);
    const current = () => restoreRef.current === restoring && !signal.aborted;
    let turn;
    try {
      const saved = conversationJournal(ownerId, projectId).read();
      if (saved?.conversationId === conversationId && saved.retryable) setRetryInput(saved.input ?? { text: saved.text });
      if (saved?.conversationId === conversationId && !saved.retryable) {
        turn = { ...saved, owned: true, acknowledged: true, dispatched: true, observing: true };
        turnRef.current = turn;
        setActiveMessageId(saved.requestId);
        const initial = await apiGetConversationRequest(conversationId, saved.requestId, { signal });
        const continued = saved.resumeSegment !== undefined || saved.acknowledgedScriptSegment || conversationScriptSegment(initial);
        await settle(turn, initial, signal, continued ? onContinuationCompleted : undefined);
        if (current()) turnRef.current = null;
        return;
      }

      await refreshHistory(conversationId, signal);
      const stream = new AbortController();
      const subscription = AbortSignal.any([signal, stream.signal, AbortSignal.timeout(10_000)]);
      let snapshot;
      try {
        await apiSubscribeConversation(conversationId, { signal: subscription, onEvent: event => {
          if (event.type === 'error') throw new Error(`对话连接失败（${event.code}）`);
          if (event.type === 'snapshot' && event.conversationId === conversationId) {
            snapshot = event;
            stream.abort();
          }
        } });
      } catch (cause) {
        if (!stream.signal.aborted) throw cause;
      }
      if (!current() || !snapshot) return;
      const requestId = snapshot.activeRequestId ?? snapshot.receipt?.requestId;
      if (!requestId) return;
      const latest = await apiGetConversationRequest(conversationId, requestId, { signal });
      if (!current()) return;
      const initial = mergeConversationReceipt(conversationId, requestId,
        mergeConversationReceipt(conversationId, requestId, undefined, snapshot.receipt), latest);
      turn = { conversationId, requestId, acknowledged: true, observing: true, dispatched: true };
      turnRef.current = turn;
      if (active(initial.status)) setActiveMessageId(requestId);
      await settle(turn, initial, signal);
      if (current()) turnRef.current = null;
    } catch (cause) {
      if (current()) setError(turn ? `未能确认原轮次 ${turn.requestId}。请重新读取（${cause.message}）` : cause.message);
    } finally {
      if (turn) turn.observing = false;
      if (current() && !turnRef.current?.owned) setActiveMessageId(null);
      if (restoreRef.current === restoring) restoreRef.current = null;
    }
  }, [ownerId, projectId, refreshHistory, settle]);

  const send = useCallback(async (text, modelRef, { episodeCount, episodeDuration, onCompleted } = {}) => {
    const scope = scopeRef.current;
    if (!scope || scope.signal.aborted || turnRef.current || restoreRef.current) return false;
    const preDispatch = new AbortController();
    const signal = getAuthRequestSignal(AbortSignal.any([scope.signal, AbortSignal.timeout(30 * 60 * 1000), preDispatch.signal]));
    const stream = new AbortController();
    const streamSignal = AbortSignal.any([signal, stream.signal]);
    const journal = conversationJournal(ownerId, projectId);
    let saved;
    try { saved = journal.read(); }
    catch (failure) { setError(failure.message); return false; }
    if (saved && !saved.retryable && !saved.completed) {
      setError(`请先重新读取原轮次 ${saved.requestId}`);
      return false;
    }
    const input = { text, episodeCount, episodeDuration };
    const messageText = scriptMessageText(input);
    const retry = saved?.retryable ? saved.input ?? { text: saved.text } : null;
    const requestId = retry && scriptMessageText(retry) === messageText ? saved.requestId : crypto.randomUUID();
    const turn = { requestId, input, preDispatch, observing: true, owned: true, trackAdoption: Boolean(onCompleted) };
    turnRef.current = turn;
    setError('');
    setActiveMessageId(requestId);
    try {
      const workspace = await apiGetScriptWorkspace(projectId, { signal });
      if (workspace.stage === 'published') throw new Error('请先返回对话，打开剧本编辑状态');
      const { conversationId } = workspace.conversationId ? workspace : await apiGetOrCreateScriptDialogue(projectId, { modelRef, signal });
      turn.conversationId = conversationId;
      if (turn.trackAdoption) {
        const bound = workspace.conversationId ? workspace : await apiGetScriptWorkspace(projectId, { signal });
        if (bound.conversationId !== conversationId || bound.stage === 'published') throw new Error('剧本工作区已更新，请重新读取');
        turn.workspaceRevision = bound.revision;
      }
      await apiSetConversationModel(conversationId, { modelRef, signal });

      let streamReady;
      const ready = new Promise(resolve => { streamReady = resolve; });
      let streamed = '';
      const streamReading = apiSubscribeConversation(conversationId, {
        signal: streamSignal,
        onEvent: event => {
          if (event.type === 'snapshot' && event.conversationId === conversationId) streamReady();
          if (event.type === 'state' || (event.type === 'snapshot' && event.conversationId === conversationId)) {
            turn.observedReceipt = mergeConversationReceipt(conversationId, requestId, turn.observedReceipt, event.receipt);
          }
          const receipt = turn.observedReceipt;
          if (event.type === 'text' && typeof event.text === 'string' && event.requestId === requestId && !streamSignal.aborted && !turn.previewClosed
            && (!receipt || (active(receipt.status) && !conversationScriptSegment(receipt)))) {
            streamed += event.text;
            setMessages(previous => previous.map(message =>
              message.id === requestId ? { ...message, content: streamed } : message));
          }
        },
      }).catch(cause => {
        if (!streamSignal.aborted) setError(`对话实时预览中断，正在读取原轮次回执（${cause.message}）`);
      }).finally(streamReady);

      try {
        const timeout = setTimeout(streamReady, 1000);
        try { await ready; } finally { clearTimeout(timeout); }
        signal.throwIfAborted();
        journal.save(turn);
        setReceipt(null);
        setPendingAdoption(null);
        setRetryInput(null);
        turn.dispatched = true;
        setMessages(previous => [...previous,
          { id: `${requestId}-user`, role: 'user', content: messageText, status: 'completed' },
          { id: requestId, role: 'assistant', content: '', status: 'streaming' },
        ]);
        let initial;
        try {
          initial = await apiSendConversationMessage(conversationId, { requestId, text: messageText, signal });
        } catch (cause) {
          if (retryableContext.has(cause.code) || confirmedRejection(cause)) {
            turn.dispatched = false;
            if (retryableContext.has(cause.code)) {
              journal.save({ ...turn, retryable: true });
              setRetryInput(input);
            } else journal.clear(requestId);
            setMessages(previous => previous.filter(message => message.id !== requestId && message.id !== `${requestId}-user`));
            throw cause;
          }
          initial = await apiGetConversationRequest(conversationId, requestId, { signal });
        }
        turn.acknowledged = true;
        await settle(turn, initial, signal, onCompleted);
        if (turnRef.current === turn) turnRef.current = null;
        return true;
      } finally {
        stream.abort();
        await streamReading;
      }
    } catch (cause) {
      if (!scope.signal.aborted && !preDispatch.signal.aborted) {
        setError(turn.dispatched ? `原轮次 ${requestId} 待读取，请重新读取（${cause.message}）` : cause.message);
      }
      return Boolean(turn.dispatched);
    } finally {
      turn.observing = false;
      if (!turn.dispatched && turnRef.current === turn) turnRef.current = null;
      if (!scope.signal.aborted && !turnRef.current) setActiveMessageId(null);
    }
  }, [ownerId, projectId, settle]);

  const resume = useCallback(async (outcome, { workspaceRevision, onCompleted } = {}) => {
    const progress = continuationProgress(outcome);
    const scope = scopeRef.current;
    if (!progress || !scope || scope.signal.aborted || turnRef.current || restoreRef.current) return false;
    const signal = getAuthRequestSignal(AbortSignal.any([scope.signal, AbortSignal.timeout(30 * 60 * 1000)]));
    const { conversationId, requestId } = outcome;
    const journal = conversationJournal(ownerId, projectId);
    const turn = { conversationId, requestId, owned: true, trackAdoption: true, observing: true };
    let settled = false;
    try {
      const saved = journal.read();
      if (saved && (saved.requestId !== requestId || saved.conversationId !== conversationId)) {
        throw new Error('本轮对话记录已变化，请重新读取');
      }
      turn.workspaceRevision = saved?.workspaceRevision ?? workspaceRevision;
      turn.resumeSegment = progress.segment;
      turn.acknowledgedScriptSegment = Math.max(saved?.acknowledgedScriptSegment ?? 0, conversationScriptSegment(outcome));
      turnRef.current = turn;
      setError('');
      setActiveMessageId(requestId);
      journal.save(turn);
      turn.dispatched = true;
      let initial;
      let submissionError;
      try {
        initial = await apiResumeConversationRequest(conversationId, requestId, { segment: progress.segment, signal });
      } catch (cause) {
        signal.throwIfAborted();
        submissionError = cause;
        initial = await apiGetConversationRequest(conversationId, requestId, { signal });
        if (continuationRejection.has(cause.code) && continuationProgress(initial)?.segment === progress.segment) {
          turn.resumeRejected = cause.code;
        }
      }
      turn.acknowledged = true;
      await settle(turn, initial, signal, onCompleted);
      settled = true;
      if (submissionError && !turn.resumeRejected && continuationProgress(initial)?.segment === progress.segment) {
        setError(`本段续写暂未确认，可以重新读取原轮次（${submissionError.message}）`);
      }
      return true;
    } catch (cause) {
      if (!signal.aborted) {
        if (turn.dispatched) setReceipt(null);
        setError(turn.dispatched ? `请重新读取原轮次（${cause.message}）` : cause.message);
      }
      return false;
    } finally {
      turn.observing = false;
      if (turnRef.current === turn && (settled || !turn.dispatched)) {
        turnRef.current = null;
        if (!scope.signal.aborted) setActiveMessageId(null);
      }
    }
  }, [ownerId, projectId, settle]);

  const stop = useCallback(async () => {
    const turn = turnRef.current;
    const scope = scopeRef.current;
    if (!turn || turn.completed || !scope || scope.signal.aborted) return;
    if (!turn.dispatched) {
      turn.preDispatch.abort();
      return;
    }
    turn.cancelRequested = true;
    try {
      if (turn.owned) conversationJournal(ownerId, projectId).save(turn);
      await cancel(turn, getAuthRequestSignal(scope.signal));
    } catch (cause) {
      if (!scope.signal.aborted) setError(cause.message);
    }
  }, [cancel, ownerId, projectId]);

  const progress = continuationProgress(receipt);
  return { messages, activeMessageId, receipt, pendingAdoption, continuation: progress ? { ...receipt, scriptProgress: progress } : null,
    error, retryInput, restore, send, resume, stop, adopt };
}
