import { useCallback, useEffect, useRef, useState } from 'react';
import {
  apiCancelConversation, apiGetConversationHistory, apiGetConversationRequest,
  apiSendConversationMessage, apiSetConversationModel, apiSubscribeConversation, followConversationRequest,
  mergeConversationReceipt,
} from '../api/conversations.js';
import { apiAdoptScriptTurn, apiGetOrCreateScriptDialogue, apiGetScriptWorkspace } from '../api/subject.js';
import { getAuthRequestSignal } from '../api/request.js';
import { scriptHistoryView } from '../utils/DramaScriptView.js';
import { getProviderModelMessage } from '../utils/ProviderModelMessages.js';

const active = status => status === 'accepted' || status === 'input-persisted';
const confirmedRejection = error => error.status >= 400 && error.status < 500 && error.status !== 408;
const retryableContext = new Set(['CONVERSATION_CONTEXT_UNAVAILABLE', 'CONVERSATION_CONTEXT_TOO_LARGE']);

function dialogueRequestErrorMessage(error, fallback = '暂时无法处理请求') {
  return error.code === 'ASSET_INPUT_INVALID' || (error.code && error.message === error.code)
    ? getProviderModelMessage(error.code, fallback)
    : error.message;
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
  const historyRef = useRef(null);

  useEffect(() => {
    const scope = new AbortController();
    scopeRef.current = scope;
    turnRef.current = null;
    restoreRef.current = null;
    return () => {
      scope.abort();
      historyRef.current = null;
      setActiveMessageId(null);
      setMessages([]);
      setReceipt(null);
      setPendingAdoption(null);
      setError('');
      setRetryInput(null);
    };
  }, [authGeneration, ownerId, projectId]);

  const selectConversation = useCallback(conversationId => {
    if (historyRef.current?.conversationId === conversationId) return;
    historyRef.current = { conversationId, items: [], nextAfterSeq: -1 };
    setMessages([]);
    setRetryInput(null);
  }, []);

  const refreshHistory = useCallback(async (conversationId, signal) => {
    signal.throwIfAborted();
    const previous = historyRef.current;
    const delta = await apiGetConversationHistory(conversationId, { afterSeq: previous.nextAfterSeq, signal });
    signal.throwIfAborted();
    if (previous !== historyRef.current) return;
    // 终态可能与上一轮读到的 assistant 分页到达，先合并原始记录再投影视图。
    const items = previous.items.concat(delta.items);
    const view = scriptHistoryView(items);
    historyRef.current = { conversationId, items, nextAfterSeq: delta.nextAfterSeq };
    setMessages(view);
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
      if (!signal.aborted) setError(dialogueRequestErrorMessage(cause, '未能停止本轮对话，请稍后重试'));
    } finally {
      turn.cancelling = false;
    }
  }, [ownerId, projectId]);

  const settle = useCallback(async (turn, initial, signal, onCompleted) => {
    const { conversationId, requestId } = turn;
    const observed = mergeConversationReceipt(conversationId, requestId, turn.observedReceipt, initial);
    turn.observedReceipt = observed;
    if (observed && active(observed.status)) await cancel(turn, signal);
    const outcome = observed && !active(observed.status) ? observed
      : await followConversationRequest(conversationId, requestId, {
        signal, initial: observed, observedReceipt: () => turn.observedReceipt,
      });
    signal.throwIfAborted();
    turn.previewClosed = true;
    setReceipt(outcome);
    const truncated = outcome.truncation?.reason === 'max-tokens';
    const completedText = outcome.status === 'completed' && !truncated;
    const needsAdoption = completedText && turn.owned && turn.trackAdoption;
    if (needsAdoption) {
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
      setError(`本轮对话已完成，读取对话历史失败（${dialogueRequestErrorMessage(cause)}）`);
    }
    if (outcome.status === 'unknown') throw new Error(`原轮次结果待确认（${turn.requestId}）`);
    if (turn.owned && !needsAdoption) conversationJournal(ownerId, projectId).clear(turn.requestId);
    if (truncated && outcome.status === 'completed') {
      setError('本轮回复已达输出上限，已保留在对话中。需要续写时，请在输入框发送“继续写”。');
    }
    if (outcome.status === 'failed') {
      const message = getProviderModelMessage(outcome.error);
      setError(message ? `对话未能完成：${message}` : '对话未能完成，请稍后重试');
    }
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
      if (['REVISION_CONFLICT', 'SCRIPT_PUBLISHED'].includes(error.code)) clearAdoption();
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
    return { workspace: latest, truncation: result.truncation };
  }, [ownerId, projectId]);

  const restore = useCallback(async (conversationId, requestSignal) => {
    if (turnRef.current?.observing && !restoreRef.current) return;
    // 不打断在途发送。恢复时只从本次会话的本地记录或快照重新认领轮次。
    restoreRef.current?.abort();
    restoreRef.current = null;
    turnRef.current = null;
    setActiveMessageId(null);
    selectConversation(conversationId);
    setError('');
    setPendingAdoption(null);
    setReceipt(null);
    if (!conversationId) return;
    const restoring = new AbortController();
    restoreRef.current = restoring;
    const signal = AbortSignal.any([scopeRef.current.signal, requestSignal, restoring.signal]);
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
        await settle(turn, initial, signal);
        if (current()) turnRef.current = null;
        return;
      }

      await refreshHistory(conversationId, signal);
      const stream = new AbortController();
      const subscription = AbortSignal.any([signal, stream.signal, AbortSignal.timeout(10_000)]);
      let snapshot;
      try {
        await apiSubscribeConversation(conversationId, { signal: subscription, onEvent: event => {
          if (event.type === 'error') {
            const message = getProviderModelMessage(event.code);
            throw new Error(message ? `对话连接失败：${message}` : '对话连接失败，请稍后重试');
          }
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
      if (current()) {
        setError(turn
          ? `未能确认原轮次 ${turn.requestId}。请重新读取（${dialogueRequestErrorMessage(cause)}）`
          : dialogueRequestErrorMessage(cause, '暂时无法读取对话，请稍后重试'));
      }
    } finally {
      if (turn) turn.observing = false;
      if (current() && !turnRef.current?.owned) setActiveMessageId(null);
      if (restoreRef.current === restoring) restoreRef.current = null;
    }
  }, [ownerId, projectId, refreshHistory, selectConversation, settle]);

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
      signal.throwIfAborted();
      selectConversation(conversationId);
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
            && (!receipt || active(receipt.status))) {
            streamed += event.text;
            setMessages(previous => previous.map(message =>
              message.id === requestId ? { ...message, content: streamed } : message));
          }
        },
      }).catch(cause => {
        if (!streamSignal.aborted) {
          setError(`对话实时预览中断，正在读取原轮次回执（${dialogueRequestErrorMessage(cause)}）`);
        }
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
        setError(turn.dispatched
          ? `原轮次 ${requestId} 待读取，请重新读取（${dialogueRequestErrorMessage(cause)}）`
          : dialogueRequestErrorMessage(cause, '暂时无法发送对话，请稍后重试'));
      }
      return Boolean(turn.dispatched);
    } finally {
      turn.observing = false;
      if (!turn.dispatched && turnRef.current === turn) turnRef.current = null;
      if (!scope.signal.aborted && !turnRef.current) setActiveMessageId(null);
    }
  }, [ownerId, projectId, selectConversation, settle]);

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

  return { messages, activeMessageId, receipt, pendingAdoption, error, retryInput, restore, send, stop, adopt };
}
