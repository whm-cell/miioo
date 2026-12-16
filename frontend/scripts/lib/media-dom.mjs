import { act } from 'react';
import { createRoot } from 'react-dom/client';

// 用真实 React DOM 处理挂载、事件委托、Portal 和 key。Node 只模拟宿主节点与媒体回执。
export function mountMedia(t) {
  const previous = { window: globalThis.window, document: globalThis.document, IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT };
  const created = [];
  const window = Object.assign(new EventTarget(), {
    HTMLIFrameElement: class {}, innerWidth: 1280, innerHeight: 720, getSelection: () => null,
    location: new URL('https://media.test/'),
  });
  class Element extends EventTarget {
    nodeType = 1;
    ownerDocument = document;
    childNodes = [];
    style = { setProperty(name, value) { this[name] = value; } };
    attributes = new Map();
    paused = true;
    readyState = 0;
    plays = 0;
    constructor(type) {
      super();
      this.tagName = this.nodeName = type.toUpperCase();
      created.push(this);
    }
    get firstChild() { return this.childNodes[0] ?? null; }
    get nextSibling() { return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] ?? null; }
    get textContent() { return this.childNodes.map(node => node.textContent).join('') || this.text || ''; }
    set textContent(text) { this.childNodes = []; this.text = text; }
    appendChild(node) { this.insertBefore(node, null); }
    insertBefore(node, next) {
      node.parentNode?.removeChild(node);
      node.parentNode = this;
      this.childNodes.splice(next ? this.childNodes.indexOf(next) : this.childNodes.length, 0, node);
    }
    removeChild(node) { this.childNodes.splice(this.childNodes.indexOf(node), 1); node.parentNode = null; }
    contains(node) { return node === this || this.childNodes.some(child => child.contains?.(node)); }
    closest(selector) {
      return selector.split(', ').includes(this.tagName.toLowerCase()) ? this : this.parentNode?.closest(selector);
    }
    setAttribute(key, value) { this.attributes.set(key, String(value)); }
    getAttribute(key) { return this.attributes.get(key) ?? null; }
    removeAttribute(key) { this.attributes.delete(key); }
    get src() { return this.getAttribute('src') ?? ''; }
    set src(value) { this.setAttribute('src', value); }
    getBoundingClientRect() { return { left: 0, right: 100, top: 0, bottom: 100, width: 100, height: 100 }; }
    focus() { document.activeElement = this; }
    click() { this.dispatchEvent(new Event('click')); }
    canPlayType() { return ''; }
    load() {}
    async play() { this.plays++; this.paused = false; }
    pause() { this.paused = true; }
  }
  const document = Object.assign(new EventTarget(), {
    nodeType: 9, defaultView: window, createElement: type => new Element(type),
    createElementNS: (_, type) => new Element(type),
    createTextNode: nodeValue => ({ nodeType: 3, nodeValue, get textContent() { return this.nodeValue; } }),
    querySelector: () => null,
    getElementById: id => created.find(node => node.id === id) ?? null,
  });
  window.document = document;
  document.head = new Element('head');
  document.body = new Element('body');
  const root = new Element('div');
  document.body.appendChild(root);
  Object.assign(globalThis, { window, document, IS_REACT_ACT_ENVIRONMENT: true });
  const renderer = createRoot(root);
  t.after(async () => {
    await act(async () => renderer.unmount());
    Object.assign(globalThis, previous);
  });
  return {
    root, created,
    all(type) {
      const matches = [];
      const visit = node => {
        if (node.tagName === type.toUpperCase()) matches.push(node);
        node.childNodes?.forEach(visit);
      };
      visit(document.body);
      return matches;
    },
    render: element => act(async () => renderer.render(element)),
    fire: (target, type) => act(async () => {
      if (!target) throw new Error(`未找到 ${type} 事件目标`);
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'target', { value: target });
      for (let node = target; node && !event.cancelBubble; node = node.parentNode) node.dispatchEvent(event);
    }),
  };
}
