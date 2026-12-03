import assert from 'node:assert/strict';

// 轻量 DOM 桩：只验证 web/app.js 的绑定、状态流转和按钮门禁，不替代真实浏览器试听。
class StubParam {
  constructor(value = 0) { this.value = value; }
  cancelScheduledValues() {}
  setValueAtTime(value) { this.value = value; }
  linearRampToValueAtTime(value) { this.value = value; }
  setTargetAtTime(value) { this.value = value; }
}
class StubNode {
  constructor() { this.gain = new StubParam(1); this.connections = []; }
  connect(node) { this.connections.push(node); return node; }
}
class StubBuffer {
  constructor(channels, length, rate) {
    this.numberOfChannels = channels;
    this.length = length;
    this.sampleRate = rate;
  }
  copyToChannel() {}
}
class StubSource extends StubNode {
  constructor() {
    super();
    this.buffer = null;
    this.onended = null;
    this.startCalls = [];
  }
  start(when, offset) { this.startCalls.push({when, offset}); }
  stop() {}
}
const audioContexts = [];
class StubAudioContext {
  constructor() {
    this.currentTime = 0;
    this.state = 'running';
    this.destination = new StubNode();
    this.sources = [];
    audioContexts.push(this);
  }
  createGain() { return new StubNode(); }
  createBuffer(channels, length, rate) { return new StubBuffer(channels, length, rate); }
  createBufferSource() {
    const source = new StubSource();
    this.sources.push(source);
    return source;
  }
  async resume() {}
}
globalThis.AudioContext = StubAudioContext;

const canvasContext = new Proxy({}, {get: () => () => {}});
class StubElement {
  constructor(tag = 'div', id = null) {
    this.tagName = tag.toUpperCase();
    this.id = id;
    this.children = [];
    this.listeners = {};
    this.style = {};
    this.dataset = {};
    this.attrs = {};
    this.name = '';
    this.value = '';
    this._text = '';
    this.checked = false;
    this.disabled = false;
    this.className = '';
    this.classList = {toggle() {}, add() {}, remove() {}};
    this.width = 744;
    this.height = 200;
    this.files = [];
  }
  get valueAsNumber() { return Number(this.value); }
  set valueAsNumber(value) { this.value = String(value); }
  get textContent() { return this._text || this.children.map(child => child.textContent).join(''); }
  set textContent(value) { this._text = String(value); this.children = []; }
  addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener); }
  dispatch(type, event = {}) {
    for (const listener of [...(this.listeners[type] ?? [])]) {
      listener({preventDefault() {}, target: this, ...event});
    }
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) {
    this.children = nodes;
    this._text = '';
    this.rows = this.tagName === 'TBODY' ? nodes.filter(node => node.tagName === 'TR') : [];
  }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  click() {}
  remove() {}
  setPointerCapture() {}
  getBoundingClientRect() {
    return {left: 0, top: 0, width: 744, height: 112, right: 744, bottom: 112};
  }
  getContext() { return canvasContext; }
  querySelector(selector) {
    const match = selector.match(/^\[name=([^\]]+)\]$/);
    const wanted = match ? match[1] : selector;
    const walk = node => {
      for (const child of node.children) {
        if (child.name === wanted) return child;
        const found = walk(child);
        if (found) return found;
      }
      return null;
    };
    return walk(this);
  }
}

const registry = new Map();
globalThis.document = {
  getElementById(id) {
    if (!registry.has(id)) {
      registry.set(id, new StubElement(id === 'scope' || id === 'reference-scope' ? 'canvas' : 'div', id));
    }
    return registry.get(id);
  },
  createElement(tag) { return new StubElement(tag); },
  body: new StubElement('body'),
};
globalThis.window = globalThis;

const doc = globalThis.document;
doc.getElementById('mode').value = 'stereo';
doc.getElementById('ceiling').value = '-1';
doc.getElementById('protect').checked = true;
doc.getElementById('routes').tagName = 'TBODY';

await import('../web/app.js');

assert.equal(doc.getElementById('play-confirmed').disabled, true);
assert.equal(doc.getElementById('save').disabled, true);
assert.equal(doc.getElementById('play-candidate').disabled, false);
assert.match(doc.getElementById('status').textContent, /候选/);

doc.getElementById('confirm').dispatch('click');
assert.equal(doc.getElementById('play-confirmed').disabled, false);
assert.equal(doc.getElementById('save').disabled, false);
assert.match(doc.getElementById('confirmed-info').textContent, /确认版 A 已冻结/);
assert.match(doc.getElementById('match-status').textContent, /两版参照段有效电平一致/);

doc.getElementById('save').dispatch('click');
const downloadAnchor = doc.body.children.at(-1);
assert.equal(downloadAnchor?.tagName, 'A');
assert.equal(downloadAnchor.download, 'fold-confirmed-stereo.wav');

doc.getElementById('mode').value = 'mono';
doc.getElementById('settings').dispatch('input');
assert.equal(doc.getElementById('play-candidate').disabled, true);
doc.getElementById('settings').dispatch('submit', {preventDefault() {}});
assert.equal(doc.getElementById('play-candidate').disabled, false);
assert.match(doc.getElementById('match-status').textContent, /候选/);

doc.getElementById('play-candidate').dispatch('click');
await new Promise(resolve => setTimeout(resolve, 20));
assert.equal(audioContexts.at(-1).sources.length, 1);

doc.getElementById('play-confirmed').dispatch('click');
await new Promise(resolve => setTimeout(resolve, 20));
assert.equal(audioContexts.at(-1).sources.length, 2);
assert.equal(doc.getElementById('play-confirmed').getAttribute('aria-pressed'), 'true');

doc.getElementById('demo').dispatch('click');
assert.equal(doc.getElementById('play-confirmed').disabled, true);
assert.equal(doc.getElementById('save').disabled, true);
assert.equal(doc.getElementById('confirm').disabled, false);
assert.match(doc.getElementById('source').textContent, /六声道合成样音/);

console.log('app-smoke 通过');
