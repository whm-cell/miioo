import { useCallback, useEffect, useRef, useState } from 'react';
import {
  apiCancelConversation, apiGetConversationHistory, apiGetConversationRequest,
  apiSendConversationMessage, apiSetConversationModel, apiSubscribeConversation, followConversationRequest,
} from '../api/conversations.js';
import { apiGetOrCreateScriptDialogue, apiGetScriptWorkspace } from '../api/subject.js';
import { getAuthRequestSignal } from '../api/request.js';
import { scriptHistoryView } from '../utils/DramaScriptView.js';

const active = status => status === 'accepted' || status === 'input-persisted';
const confirmedRejection = error => error.status >= 400 && error.status < 500 && error.status !== 408;
const retryableContext = new Set(['CONVERSATION_CONTEXT_UNAVAILABLE', 'CONVERSATION_CONTEXT_TOO_LARGE']);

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
        ...(turn.retryable ? { retryable: true, text: turn.text } : {}) });
      localStorage.setItem(key, text);
      if (localStorage.getItem(key) !== text) throw new Error('无法保存本轮对话编号');
    },
    clear(requestId) {
      if (this.read()?.requestId === requestId) localStorage.removeItem(key);
    },
  };
}

export function useScriptDialogue(projectId, ownerId) {
  const [messages, setMessages] = useState([]);
  const [activeMessageId, setActiveMessageId] = useState(null);
  const [receipt, setReceipt] = useState(null);
  const [error, setError] = useState('');
  const [retryText, setRetryText] = useState('');
  const scopeRef = useRef(null);
  const turnRef = useRef(null);
  const restoreRef = useRef(null);

  useEffect(() => {
    const scope = new AbortController();
    scopeRef.current = scope;
    turnRef.current = null;
    return () => scope.abort();
  }, [ownerId, projectId]);

  const refreshHistory = useCallback(async (conversationId, signal) => {
    const history = await apiGetConversationHistory(conversationId, { signal });
    signal.throwIfAborted();
    setMessages(scriptHistoryView(history));
  }, []);

  const cancel = useCallback(async (turn, signal) => {
    if (!turn.cancelRequested || !turn.acknowledged || turn.cancelling) return;
    turn.cancelling = true;
    try {
      const current = await apiGetConversationRequest(turn.conversationId, turn.requestId, { signal });
      if (!active(current.status)) return;
      const result = await apiCancelConversation(turn.conversationId, { signal });
      if (result.requested && result.requestId !== turn.requestId) throw new Error('停止回执与原轮次不符');
      turn.cancelRequested = false;
      if (turn.owned) conversationJournal(ownerId, projectId).save(turn);
    } catch (cause) {
      if (!signal.aborted) setError(cause.message);
    } finally {
      turn.cancelling = false;
    }
  }, [ownerId, projectId]);

  const settle = useCallback(async (turn, initial, signal) => {
    if (initial && active(initial.status)) await cancel(turn, signal);
    const outcome = initial && !active(initial.status) ? initial
      : await followConversationRequest(turn.conversationId, turn.requestId, { signal });
    signal.throwIfAborted();
    setReceipt(outcome);
    await refreshHistory(turn.conversationId, signal);
    if (outcome.status === 'unknown') throw new Error(`原轮次结果待确认（${turn.requestId}）`);
    if (turn.owned) conversationJournal(ownerId, projectId).clear(turn.requestId);
    if (outcome.status === 'failed') setError(outcome.error ? `对话未能完成（${outcome.error}）` : '对话未能完成');
    if (outcome.status === 'cancelled') setError('本轮对话已停止');
  }, [cancel, ownerId, projectId, refreshHistory]);

  const restore = useCallback(async (conversationId, signal) => {
    if (!conversationId || turnRef.current?.observing) return;
    const restoring = {};
    restoreRef.current = restoring;
    setError('');
    const current = () => restoreRef.current === restoring && !signal.aborted;
    let turn;
    try {
      const saved = conversationJournal(ownerId, projectId).read();
      if (saved?.conversationId === conversationId && saved.retryable) setRetryText(saved.text);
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
      const initial = await apiGetConversationRequest(conversationId, requestId, { signal });
      if (!current()) return;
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

  const send = useCallback(async (text, modelRef) => {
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
    if (saved && !saved.retryable) {
      setError(`请先重新读取原轮次 ${saved.requestId}`);
      return false;
    }
    const requestId = saved?.text === text ? saved.requestId : crypto.randomUUID();
    const turn = { requestId, preDispatch, observing: true, owned: true };
    turnRef.current = turn;
    setError('');
    setActiveMessageId(requestId);
    try {
      const workspace = await apiGetScriptWorkspace(projectId, { signal });
      if (workspace.stage === 'published') throw new Error('请先返回对话，打开剧本编辑状态');
      const { conversationId } = workspace.conversationId ? workspace : await apiGetOrCreateScriptDialogue(projectId, { modelRef, signal });
      turn.conversationId = conversationId;
      await apiSetConversationModel(conversationId, { modelRef, signal });

      let streamReady;
      const ready = new Promise(resolve => { streamReady = resolve; });
      let streamed = '';
      const streamReading = apiSubscribeConversation(conversationId, {
        signal: streamSignal,
        onEvent: event => {
          if (event.type === 'snapshot' && event.conversationId === conversationId) streamReady();
          if (event.type === 'text' && event.requestId === requestId && !streamSignal.aborted) {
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
        setRetryText('');
        turn.dispatched = true;
        setMessages(previous => [...previous,
          { id: `${requestId}-user`, role: 'user', content: text, status: 'completed' },
          { id: requestId, role: 'assistant', content: '', status: 'streaming' },
        ]);
        let initial;
        try {
          initial = await apiSendConversationMessage(conversationId, { requestId, text, signal });
        } catch (cause) {
          if (retryableContext.has(cause.code) || confirmedRejection(cause)) {
            turn.dispatched = false;
            if (retryableContext.has(cause.code)) {
              journal.save({ ...turn, retryable: true, text });
              setRetryText(text);
            } else journal.clear(requestId);
            setMessages(previous => previous.filter(message => message.id !== requestId && message.id !== `${requestId}-user`));
            throw cause;
          }
          initial = await apiGetConversationRequest(conversationId, requestId, { signal });
        }
        turn.acknowledged = true;
        await settle(turn, initial, signal);
        turnRef.current = null;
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

  const stop = useCallback(async () => {
    const turn = turnRef.current;
    const scope = scopeRef.current;
    if (!turn || !scope || scope.signal.aborted) return;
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

  return { messages, activeMessageId, receipt, error, retryText, restore, send, stop };
}
