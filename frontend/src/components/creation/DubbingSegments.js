import { DUBBING_INTERJECTION_API_VALUES, DUBBING_INTERJECTION_LABELS } from '../../utils/DubbingVoiceSettings.js';

// 注册的节点只来自本次用户标注或结构化草稿。旧 HTML、粘贴和普通正文都没有分段身份。
export function readDubbingEditor(editor, workbench, bindings) {
  let text = '';
  const segments = [];
  let previous;
  function append(value, owner) {
    if (!value) return;
    text += value;
    if (!bindings) return;
    if (segments.length && previous === owner) segments.at(-1).text += value;
    else segments.push({ text: value, ...owner });
    previous = owner;
  }
  function visit(node, owner) {
    if (node.nodeType === Node.TEXT_NODE) return append(node.textContent, owner);
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.matches('[data-file-ref], [data-voice-wrap-spacer], [data-emotion-label], [data-emotion-remove]')) return;
    if (node.tagName === 'BR') return append('\n', owner);
    const { dubbingInlineTag, dubbingInlineValue, emotion, emotionKey } = node.dataset;
    if (dubbingInlineTag === 'pause') {
      const value = (dubbingInlineValue || node.textContent).replace(/^#|#$|s$/g, '');
      return append('<#' + value + '#>', owner);
    }
    if (dubbingInlineTag === 'interjection') {
      const label = dubbingInlineValue || node.textContent.trim();
      const key = DUBBING_INTERJECTION_API_VALUES[label];
      return append(key ? '(' + key + ')' : label, owner);
    }
    const oldCanvasEmotion = !workbench && emotion === 'true' && emotionKey;
    if (oldCanvasEmotion) append('{' + emotionKey + '}');
    children(node, bindings?.get(node) ?? owner);
    if (oldCanvasEmotion) append('{/' + emotionKey + '}');
  }
  function children(parent, owner) {
    let previousBlock = false;
    for (const node of parent.childNodes) {
      const block = node.tagName === 'DIV' || node.tagName === 'P';
      if ((block || previousBlock) && node.previousSibling) append('\n', owner);
      if (!(block && node.childNodes.length === 1 && node.firstChild.tagName === 'BR')) visit(node, owner);
      previousBlock = block;
    }
  }
  children(editor);
  return { text, segments: segments.length ? segments : undefined };
}

// Range 的偏移以 UTF-16 为单位。用同一序列化规则还原选区端点，视觉标签不占字数。
export function selectedDubbingText(editor, range) {
  const before = document.createRange();
  before.selectNodeContents(editor);
  before.setEnd(range.startContainer, range.startOffset);
  const start = readDubbingEditor(before.cloneContents(), true).text.length;
  before.setEnd(range.endContainer, range.endOffset);
  const end = readDubbingEditor(before.cloneContents(), true).text.length;
  return { start, end };
}

export function markDubbingSelection(parts, { start, end }, emotion) {
  const next = [];
  let offset = 0;
  let selected;
  for (const part of parts) {
    const left = offset;
    offset += part.text.length;
    if (offset <= start || left >= end) {
      next.push(part);
      continue;
    }
    if (left < start) next.push({ ...part, text: part.text.slice(0, start - left) });
    if (!selected) {
      selected = { text: '', emotion };
      next.push(selected);
    }
    selected.text += part.text.slice(Math.max(0, start - left), end - left);
    if (offset > end) next.push({ ...part, text: part.text.slice(end - left) });
  }
  return next;
}

export function dubbingSegmentStatus(segments, params) {
  const limit = params?.maxSegmentRequests;
  if (!limit) return { error: '当前型号不支持分段情绪，请切换型号或移除分段标注' };
  const requestStarts = [];
  const boundaries = new Set();
  let text = '';
  for (const [index, segment] of segments.entries()) {
    if (!segment.text.trim()) return { error: '分段不能只含空白，请调整情绪范围' };
    if (segment.emotion && !params.emotions.includes(segment.emotion)) {
      return { error: '当前型号不支持已标注的情绪，请更换或移除标注' };
    }
    if (index === 0 || segments[index - 1].emotion !== segment.emotion) requestStarts.push(text.length);
    text += segment.text;
    boundaries.add(text.length);
  }
  for (const token of text.matchAll(/<#\d+(?:\.\d+)?#>|\(([a-z-]{2,20})\)/g)) {
    if (token[1] && !Object.hasOwn(DUBBING_INTERJECTION_LABELS, token[1])) continue;
    for (let i = 1; i < token[0].length; i++) {
      if (boundaries.has(token.index + i)) return { error: '情绪分段不能切开停顿或语气词，请重新选择' };
    }
  }
  // 原段不能切开标记；停顿两侧的朗读内容则按合并后的实际请求判断。
  const requests = requestStarts.length;
  for (const [index, start] of requestStarts.entries()) {
    const run = text.slice(start, requestStarts[index + 1]);
    const spoken = run.split(/<#\d+(?:\.\d+)?#>/u);
    if (spoken.length > 1 && spoken.some(part => !/[^\s\p{P}\p{S}]/u.test(part))) {
      return { error: '同一笔请求内，停顿前后都需要可朗读的文字，请调整情绪范围' };
    }
  }
  if (requests > limit) return { error: '需要 ' + requests + ' 笔付费请求，当前型号最多支持 ' + limit + ' 笔' };
  return { requests };
}
