import { authFetchStream, getAuthRequestSignal } from './request.js';
import { readMioResponseError } from './error.js';
import { dramaId, dramaItems, dramaModelRef, readDrama, waitDramaPoll, writeDrama } from './dramaRequest.js';

const path = conversationId => '/api/v1/conversations/' + dramaId(conversationId);
const activeStatuses = new Set(['accepted', 'input-persisted']);
const terminalStatuses = new Set(['completed', 'cancelled', 'failed', 'unknown']);

function requestKey(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(value)) throw new Error('对话请求编号无效');
  return value;
}

function matchingReceipt(value, conversationId, requestId) {
  return value?.conversationId === conversationId && value?.requestId === requestId
    && (activeStatuses.has(value.status) || terminalStatuses.has(value.status));
}

function receipt(value, conversationId, requestId) {
  if (!matchingReceipt(value, conversationId, requestId)) {
    throw new Error('对话回执与原请求不符');
  }
  return value;
}

export function mergeConversationReceipt(conversationId, requestId, previous, latest) {
  if (!matchingReceipt(latest, conversationId, requestId)) return previous;
  if (!previous) return latest;
  if (terminalStatuses.has(previous.status) || (previous.status === 'input-persisted' && latest.status === 'accepted')) return previous;
  return latest;
}

export async function apiGetConversationHistory(conversationId, { afterSeq = -1, signal } = {}) {
  if (!Number.isSafeInteger(afterSeq) || afterSeq < -1) throw new Error('对话历史游标无效');
  const items = [];
  while (true) {
    const page = await readDrama(`${path(conversationId)}/history`, { afterSeq, limit: 100 }, signal);
    const batch = dramaItems(page);
    let nextAfterSeq = afterSeq;
    for (const item of batch) {
      if (!Number.isSafeInteger(item?.seq) || item.seq <= nextAfterSeq) throw new Error('对话历史序号无效');
      nextAfterSeq = item.seq;
    }
    // 序号允许跳跃。空末页原样保留游标，其余页只能推进到实际返回的最后一项。
    if (typeof page.hasMore !== 'boolean' || page.nextAfterSeq !== nextAfterSeq || (page.hasMore && !batch.length)) {
      throw new Error('对话历史游标无效');
    }
    items.push(...batch);
    if (!page.hasMore) return { items, nextAfterSeq };
    afterSeq = nextAfterSeq;
  }
}

export async function apiSendConversationMessage(conversationId, { requestId, text, signal }) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('请输入对话内容');
  const result = await writeDrama(`${path(conversationId)}/messages`, 'POST', {
    requestId: requestKey(requestId), text,
  }, signal);
  return receipt(result, conversationId, requestId);
}

export async function apiGetConversationRequest(conversationId, requestId, { signal } = {}) {
  const result = await readDrama(`${path(conversationId)}/requests/${requestKey(requestId)}`, {}, signal);
  return receipt(result, conversationId, requestId);
}

export function apiSetConversationModel(conversationId, { modelRef, signal }) {
  return writeDrama(`${path(conversationId)}/model`, 'PUT', { modelRef: dramaModelRef(modelRef) }, signal);
}

export function apiCancelConversation(conversationId, { signal } = {}) {
  return writeDrama(`${path(conversationId)}/cancel`, 'POST', {}, signal);
}

async function readConversationEvents(response, signal, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const abort = () => { void reader.cancel(signal.reason).catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  let buffer = '';
  let eventName = '';
  let data = [];

  const line = (value) => {
    if (!value) {
      if (data.length) {
        const payload = JSON.parse(data.join('\n'));
        if (!payload || typeof payload.type !== 'string' || (eventName && eventName !== payload.type)) {
          throw new Error('对话事件格式无效');
        }
        onEvent(payload);
      }
      eventName = '';
      data = [];
      return;
    }
    const colon = value.indexOf(':');
    const field = colon < 0 ? value : value.slice(0, colon);
    const content = colon < 0 ? '' : value.slice(colon + 1).replace(/^ /, '');
    if (field === 'event') eventName = content;
    if (field === 'data') data.push(content);
  };

  try {
    while (true) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      signal.throwIfAborted();
      buffer += decoder.decode(chunk.value, { stream: !chunk.done });
      let boundary;
      while ((boundary = /\r\n|\r(?!$)|\n/.exec(buffer))) {
        line(buffer.slice(0, boundary.index));
        buffer = buffer.slice(boundary.index + boundary[0].length);
      }
      if (chunk.done) {
        if (buffer.endsWith('\r')) line(buffer.slice(0, -1));
        return;
      }
    }
  } finally {
    signal.removeEventListener('abort', abort);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function apiSubscribeConversation(conversationId, { onEvent, signal }) {
  const requestSignal = getAuthRequestSignal(signal);
  const response = await authFetchStream(`${path(conversationId)}/events`, {
    headers: { Accept: 'text/event-stream' }, signal: requestSignal,
  });
  if (!response.ok) throw await readMioResponseError(response);
  if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
    throw new Error('对话流响应格式无效');
  }
  await readConversationEvents(response, requestSignal, onEvent);
}

export async function followConversationRequest(conversationId, requestId, {
  signal, interval = 1200, initial, observedReceipt,
} = {}) {
  let result;
  for (;;) {
    const response = await apiGetConversationRequest(conversationId, requestId, { signal });
    result = mergeConversationReceipt(conversationId, requestId, result ?? initial, response);
    result = mergeConversationReceipt(conversationId, requestId, result, observedReceipt?.());
    if (!activeStatuses.has(result.status)) return result;
    await waitDramaPoll(interval, signal);
  }
}
