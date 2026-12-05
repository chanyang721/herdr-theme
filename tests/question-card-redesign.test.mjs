import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  parseAsks, questionsOf, actionsOf, complete, actionRequest, askSummary,
  receiptError, guidanceText, formatElapsed, SUMMARY_KEY,
} from '../mods/sixfold-desk/ask-model.js';
import { cleanFeedAsks } from '../mods/sixfold-desk/panel-model.js';

const bridge = { python: 'python3', script: '/demo/bridge/local_bridge.py', args: ['--app-home', '/demo'] };
const theme = {
  background: '#111', foreground: '#eee', surface: '#181818', chrome: '#1c1c1c', popover: '#1c1c1c',
  border: '#333', muted: '#999', dim: '#777', blocked: '#f66', accent: '#6af', selected: '#234', working: '#6f6', done: '#6f6',
};

function node(tag, extra = {}) {
  const self = {
    tag, idValue: null, childrenList: [], clickHandler: null, ...extra,
    id(v) { this.idValue = v; return this; },
    child(c) { if (c !== null && c !== undefined) this.childrenList.push(c); return this; },
    children(list) { for (const c of list ?? []) this.child(c); return this; },
    when(cond, fn) { if (cond) fn(proxy); return proxy; },
    on_click(fn) { this.clickHandler = fn; return this; },
    on_mouse_down() { return this; },
    on_mouse_up() { return this; },
  };
  const proxy = new Proxy(self, {
    get(target, prop) {
      if (prop in target) {
        const val = target[prop];
        return typeof val === 'function' ? (...args) => { const r = val.apply(target, args); return r === target ? proxy : r; } : val;
      }
      return () => proxy;
    },
  });
  return proxy;
}

function collectText(tree, out = []) {
  if (tree === null || tree === undefined) return out;
  if (typeof tree === 'string' || typeof tree === 'number') { out.push(String(tree)); return out; }
  if (Array.isArray(tree)) { for (const item of tree) collectText(item, out); return out; }
  for (const c of tree.childrenList ?? []) collectText(c, out);
  return out;
}

function findById(tree, id) {
  if (!tree || typeof tree !== 'object') return null;
  if (tree.idValue === id) return tree;
  for (const c of tree.childrenList ?? []) {
    const hit = findById(c, id);
    if (hit) return hit;
  }
  return null;
}

let loads = 0;
async function loadAsksWithInputs(runtime) {
  globalThis.__redesignRuntime = runtime;
  let source = (await readFile(new URL('../mods/sixfold-desk/asks.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
  source = source
    .replace(/^import .* from 'gpui-kit';\n/m, 'const {div, View} = globalThis.__redesignRuntime;\n')
    .replace(/^import .* from 'gpui-base';\n/m, 'const {h_flex, v_flex, InputState, Input} = globalThis.__redesignRuntime;\n')
    .replace(/^import \{(.*)\} from 'herdr';/m, (_m, names) => `const {${names}} = globalThis.__redesignRuntime;`)
    .replace(/^import .* from '\.\/panel-io\.js';/m, 'const {subscribeJsonFile, readJsonSnapshot} = globalThis.__redesignRuntime;')
    .replace("from './ask-model.js'", `from ${JSON.stringify(new URL('../mods/sixfold-desk/ask-model.js', import.meta.url).href)}`);
  return import(`data:text/javascript;base64,${Buffer.from(source + `\n// ${++loads}`).toString('base64')}`);
}

test('parseAsks keeps deny-only, cancel-only, waiting_terminal, reply, and dismiss cards with rolling defaults', () => {
  const doc = {
    schema: 1,
    cards: [
      { id: 'deny1', revision: 'r1', kind: 'permission', terminal: 't1', title: 'Write?', detail: 'big',
        actions: [{ id: 'deny', label: 'Deny', allowsMessage: true }] },
      { id: 'cancel1', revision: 'r1', kind: 'question', terminal: 't1', title: 'Ambiguous',
        questions: [{ id: 'q0', title: 'Pick', options: [{ id: 'o0', label: 'A' }, { id: 'o1', label: 'A' }] }],
        actions: [{ id: 'cancel', label: 'Cancel' }] },
      { id: 'wait1', revision: 'r1', kind: 'permission', terminal: 't1', title: 'Waiting', answerable: false, actions: [] },
      { id: 'n-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', revision: 'a'.repeat(64), kind: 'question', terminal: 't1',
        title: 'Report waiting', answerable: true, canReply: true, dismissible: true,
        actions: [{ id: 'reply', label: '보내기', primary: true, requiresText: true }, { id: 'dismiss', label: '확인함' }] },
      { id: 'n-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', revision: 'b'.repeat(64), kind: 'question', terminal: 't1',
        title: 'Turn waiting', answerable: false, dismissible: true,
        actions: [{ id: 'dismiss', label: '확인함' }] },
      { id: 'legacy-q', revision: 'r1', kind: 'question', terminal: 't1', title: 'Legacy Q',
        questions: [{ id: 'q0', title: 'Q?', options: [{ id: 'o0', label: 'Yes', description: 'Apply now' }] }],
        actions: [{ id: 'submit', label: 'Send', requiresAnswers: true, primary: true }] },
    ],
  };
  const parsed = parseAsks(doc);
  assert.deepEqual(parsed.cards.map(c => c.id), [
    'deny1', 'cancel1', 'wait1',
    'n-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    'n-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    'legacy-q',
  ]);
  const legacy = parsed.cards.find(c => c.id === 'legacy-q');
  assert.equal(legacy.allowCustom, false, 'older producer omitting allowCustom defaults strictly to false');
  assert.equal(legacy.questions[0].options[0].description, 'Apply now');
  const legacyReply = parseAsks({
    schema: 1,
    cards: [{
      id: 'n-dddddddddddddddddddddddddddddddd', revision: 'd'.repeat(64), kind: 'question', terminal: 't1',
      title: 'Legacy report', answerable: true,
      actions: [{ id: 'reply', label: '보내기', primary: true, requiresText: true }],
    }],
  }).cards[0];
  assert.equal(legacyReply.canReply, true, 'older producer omitting canReply still enables reply box when requiresText action exists');
  const turnNotice = parsed.cards.find(c => c.id === 'n-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
  assert.equal(turnNotice.answerable, false);
  assert.equal(turnNotice.dismissible, true);
  assert.deepEqual(turnNotice.actions.map(a => a.id), ['dismiss'], 'server actions kept even when answerable=false');
});

test('customAnswers, deny message, reply, and dismiss actionRequest contracts', () => {
  const qCard = parseAsks({
    schema: 1,
    cards: [{
      id: 'q1', revision: 'r1', kind: 'question', terminal: 't1', title: 'Pick', allowCustom: true,
      questions: [{ id: 'q0', title: 'Mode?', multi: false, options: [{ id: 'o0', label: 'Fast' }] }],
      actions: [{ id: 'submit', label: 'Send', requiresAnswers: true, primary: true }, { id: 'cancel', label: 'Cancel' }],
    }],
  }).cards[0];

  assert.equal(complete(qCard, {}, { q0: 'Use canary first' }), true);
  assert.equal(complete(qCard, {}, { q0: '\x0bUse canary' }), false, 'leading control char rejected before trim');
  assert.equal(complete(qCard, {}, { q0: 'Use canary\x85' }), false, 'trailing C1 control char rejected before trim');
  assert.equal(complete(qCard, { q0: ['o0'] }, { q0: 'Conflict' }), false, 'selection and custom are mutually exclusive');
  const req = actionRequest(qCard, 'submit', {}, 'req-1', '2026-12-06T00:00:00Z', { custom: { q0: '  Use canary  ' } });
  assert.deepEqual(req.answers, {});
  assert.deepEqual(req.customAnswers, { q0: 'Use canary' });

  // user-approval (allowCustom: false) refuses custom answers
  const approvalCard = parseAsks({
    schema: 1,
    cards: [{
      id: 'ua1', revision: 'r1', kind: 'question', terminal: 't1', title: 'Push approval', allowCustom: false,
      questions: [{ id: 'q0', title: 'Allow push?', options: [{ id: 'o0', label: '승인' }, { id: 'o1', label: '거절' }] }],
      actions: [{ id: 'submit', label: 'Send', requiresAnswers: true, primary: true }],
    }],
  }).cards[0];
  assert.equal(complete(approvalCard, {}, { q0: 'custom' }), false);
  assert.throws(() => actionRequest(approvalCard, 'submit', {}, 'req-2', '2026-12-06T00:00:00Z', { custom: { q0: 'custom' } }));

  // PermissionRequest deny with optional message
  const permCard = parseAsks({
    schema: 1,
    cards: [{
      id: 'p1', revision: 'r1', kind: 'permission', terminal: 't1', title: 'Run?', detail: 'rm -rf',
      actions: [{ id: 'allow', label: 'Allow', primary: true }, { id: 'deny', label: 'Deny', allowsMessage: true }],
    }],
  }).cards[0];
  const denyReq = actionRequest(permCard, 'deny', {}, 'req-3', '2026-12-06T00:00:00Z', { message: 'Use --dry-run instead' });
  assert.equal(denyReq.message, 'Use --dry-run instead');
  const plainDeny = actionRequest(permCard, 'deny', {}, 'req-4', '2026-12-06T00:00:00Z', { message: '   ' });
  assert.equal('message' in plainDeny, false);
  for (const badMsg of ['\x0b', '\x85', '\x0bhello']) {
    assert.throws(() => actionRequest(permCard, 'deny', {}, 'req-4b', '2026-12-06T00:00:00Z', { message: badMsg }));
  }

  // Notice reply and dismiss
  const repCard = parseAsks({
    schema: 1,
    cards: [{
      id: 'n-cccccccccccccccccccccccccccccccc', revision: 'c'.repeat(64), kind: 'question', terminal: 't1',
      title: 'Waiting', canReply: true, dismissible: true,
      actions: [{ id: 'reply', label: '보내기', primary: true, requiresText: true }, { id: 'dismiss', label: '확인함' }],
    }],
  }).cards[0];
  const replyReq = actionRequest(repCard, 'reply', {}, 'req-5', '2026-12-06T00:00:00Z', { text: '진행하세요' });
  assert.throws(() => actionRequest(repCard, 'reply', {}, 'req-5b', '2026-12-06T00:00:00Z', { text: '\x0bhello' }));
  assert.deepEqual(replyReq, {
    schema: 1, id: 'req-5', cardId: repCard.id, revision: repCard.revision,
    action: 'reply', text: '진행하세요', createdAt: '2026-12-06T00:00:00Z',
  });
  const dismissReq = actionRequest(repCard, 'dismiss', {}, 'req-6', '2026-12-06T00:00:00Z');
  assert.deepEqual(dismissReq, {
    schema: 1, id: 'req-6', cardId: repCard.id, revision: repCard.revision,
    action: 'dismiss', createdAt: '2026-12-06T00:00:00Z',
  });
});

test('cleanFeedAsks preserves answerable and created_at, and askSummary versions capability changes', () => {
  const cleaned = cleanFeedAsks([
    { id: 'c1', revision: 'r1', kind: 'question', title: 'Wait', space: 's1', agent: 'a1', answerable: false, created_at: '2026-12-06T00:00:00Z' },
  ], new Set(['s1']), new Set(['a1']));
  assert.equal(cleaned[0].answerable, false);
  assert.equal(cleaned[0].created_at, '2026-12-06T00:00:00Z');

  const base = parseAsks({
    schema: 1,
    cards: [{ id: 'c1', revision: 'r1', kind: 'question', terminal: 't1', title: 'Wait', answerable: false, actions: [] }],
  }).cards;
  const withDismiss = parseAsks({
    schema: 1,
    cards: [{ id: 'c1', revision: 'r1', kind: 'question', terminal: 't1', title: 'Wait', answerable: false, dismissible: true, actions: [{ id: 'dismiss', label: '확인함' }] }],
  }).cards;
  assert.notEqual(askSummary(base).v, askSummary(withDismiss).v, 'adding dismiss capability must move summary version');
  assert.equal(receiptError(JSON.stringify({ schema: 1, id: 'r1', status: 'rejected', error: 'approval_wait' }), 'r1'), 'approval_wait');
  assert.match(guidanceText('ko', { presentation: { reasonKind: 'approval_wait' } }), /승인 카드/);
  assert.equal(formatElapsed('2026-12-06T00:00:00Z', 'ko', Date.parse('2026-12-06T01:30:00Z')), '1시간 30분째');
});

test('AskInputHost creates InputState only in init/update, recovers released handles, snapshots text, and disposes cleanly', async () => {
  const createdIn = [];
  let currentPhase = 'idle';
  const handles = [];
  class FakeView {
    set_props(p) {
      const prev = currentPhase;
      currentPhase = 'update';
      try { this.update?.(p); } finally { currentPhase = prev; }
    }
  }
  const InputState = {
    new(opts) {
      createdIn.push(currentPhase);
      let val = opts.value ?? '';
      let released = false;
      const listeners = [];
      const h = {
        placeholder: opts.placeholder,
        value() { if (released) throw Error('released'); return val; },
        set(next) { val = next; for (const fn of listeners) fn(); },
        on(ev, fn) { if (ev === 'change') listeners.push(fn); },
        release() { released = true; },
        get released() { return released; },
      };
      handles.push(h);
      return h;
    },
  };
  const Input = { new(h) { h.value(); return node('input', { handle: h }); } };

  const cards = [{
    id: 'q-custom', revision: 'rev-1', kind: 'question', terminal: 't1', title: 'Choose mode',
    allowCustom: true,
    questions: [{ id: 'q0', title: 'Mode?', multi: false, options: [{ id: 'o0', label: 'A', description: 'Option A desc' }] }],
    actions: [{ id: 'submit', label: 'Send', requiresAnswers: true, primary: true }, { id: 'cancel', label: 'Cancel' }],
    presentation: { badge: '선택 필요', headline: '모드를 선택하세요', facts: [{ label: '대상', value: 'repo' }], reasonKind: 'choice' },
  }];
  const files = new Map([
    ['/demo/data/sixfold/bridge.json', JSON.stringify(bridge)],
    ['/demo/data/sixfold/cards.json', JSON.stringify({ schema: 1, cards })],
  ]);
  const sentRequests = [];
  let closedOverlay = null;
  const host = {
    div: () => node('div'),
    h_flex: () => node('h_flex'),
    v_flex: () => node('v_flex'),
    View: FakeView,
    InputState,
    Input,
    appHome: () => '/demo',
    shared: () => ({ v: 'v1' }),
    setShared() {},
    openOverlay() {},
    closeOverlay(id) { closedOverlay = id; },
    props: () => ({ role: 'ask', terminal: 't1', name: 'Pane 1', overlay: 'ov-1' }),
    panes: () => [{ terminal: 't1', pane: 'p1', tab: 'tab1' }],
    spaces: () => [],
    focused: () => null,
    run() {},
    subscribeJsonFile() { return () => {}; },
    readJsonSnapshot: async path => {
      const raw = files.get(path);
      return raw ? { status: 'ready', value: JSON.parse(raw) } : { status: 'missing' };
    },
    writeTextFile: async (path, body) => { files.set(path, body); sentRequests.push(JSON.parse(body)); },
    exec: async (_py, args) => {
      const req = JSON.parse(files.get(args.at(-1)));
      return { code: 0, stdout: JSON.stringify({ schema: 1, id: req.id, status: 'accepted' }) };
    },
  };

  const mod = await loadAsksWithInputs(host);
  const tasks = [];
  const copiedTexts = [];
  const cx = {
    notifications: 0,
    notify() { this.notifications++; },
    stop_propagation() {},
    write_to_clipboard(text) { copiedTexts.push(text); },
    spawn(fn) { const p = fn(cx); tasks.push(p); return p; },
    new(Cls, p) {
      const inst = new Cls();
      const prev = currentPhase;
      currentPhase = 'init';
      try { inst.init?.(p); } finally { currentPhase = prev; }
      return inst;
    },
    async settle() { while (tasks.length) await tasks.shift(); },
  };
  const view = {};
  mod.initAskPopup(view, cx, 'ko');
  await cx.settle();

  assert.ok(createdIn.every(p => p === 'init' || p === 'update'), `InputState created only in init/update, got ${createdIn}`);
  assert.equal(handles.length, 1);

  // Render never creates InputState handles
  currentPhase = 'render';
  let tree = mod.askPopup(view, theme, 'ko', cx);
  currentPhase = 'idle';
  assert.equal(handles.length, 1, 'render must never create InputState');
  assert.match(collectText(tree).join('\n'), /Option A desc/, 'option description rendered');

  // Copy button copies card content via cx.write_to_clipboard and shows Copied feedback
  const copyBtn = findById(tree, 'sf-ask-copy-q-custom');
  assert.ok(copyBtn, 'Copy button rendered when cx.write_to_clipboard is available');
  copyBtn.clickHandler({ stop_propagation() {} }, cx);
  assert.deepEqual(copiedTexts, ['Mode?']);
  currentPhase = 'render';
  tree = mod.askPopup(view, theme, 'ko', cx);
  currentPhase = 'idle';
  assert.match(collectText(findById(tree, 'sf-ask-copy-q-custom')).join(''), /복사됨/);

  // Click custom option, type text, verify snapshot survives handle release during async send
  const customRow = findById(tree, 'sf-ask-q-custom-q0-custom');
  assert.ok(customRow, 'custom option row present');
  customRow.clickHandler({ stop_propagation() {} }, cx);
  handles[0].set('Custom strategy B');

  currentPhase = 'render';
  tree = mod.askPopup(view, theme, 'ko', cx);
  currentPhase = 'idle';
  const sendBtn = findById(tree, 'sf-ask-q-custom-action-0');
  assert.ok(sendBtn, 'Send button present');
  sendBtn.clickHandler({ stop_propagation() {} }, cx);
  await cx.settle();

  assert.equal(sentRequests.length, 1);
  assert.deepEqual(sentRequests[0].customAnswers, { q0: 'Custom strategy B' });

  // Simulate handle release & automatic out-of-render recovery via AskInputHost.update()
  view.asks = cards;
  view.askPage = 0;
  view.askInputs.sync(cards[0], 'ko');
  const liveHandle = handles.at(-1);
  liveHandle.release();
  const countBeforeAutoRepair = handles.length;
  currentPhase = 'render';
  const elWhileReleased = view.askInputs.element('custom:q0', cards[0], 'ko');
  const treeWhileReleased = mod.askPopup(view, theme, 'ko', cx);
  currentPhase = 'idle';
  assert.equal(elWhileReleased, null, 'released handle never passed to Input.new');
  assert.ok(treeWhileReleased);
  assert.equal(handles.length, countBeforeAutoRepair, 'render never creates InputState even when repairing');
  await cx.settle();
  assert.equal(handles.length, countBeforeAutoRepair + 1, 'scheduled repair recreates released handle without feed change');
  assert.equal(createdIn.at(-1), 'update');

  // Dispose releases all handles and invalidates stale callbacks
  mod.disposeAskPopup(view);
  assert.ok(handles.every(h => h.released), 'all handles released on dispose');
  const beforeNotify = cx.notifications;
  handles.at(-1).set('late write');
  assert.equal(cx.notifications, beforeNotify, 'stale change callback after dispose ignored');
  assert.equal(closedOverlay, null);
});

test('card switch, delayed refresh, in-flight send, and released reply input isolate state and auto-recover', async () => {
  const createdIn = [];
  let currentPhase = 'idle';
  const handles = [];
  class FakeView {
    set_props(p) {
      const prev = currentPhase;
      currentPhase = 'update';
      try { this.update?.(p); } finally { currentPhase = prev; }
    }
  }
  const InputState = {
    new(opts) {
      createdIn.push(currentPhase);
      let val = opts.value ?? '';
      let released = false;
      const listeners = [];
      const h = {
        placeholder: opts.placeholder,
        value() { if (released) throw Error('released'); return val; },
        set(next) { val = next; for (const fn of listeners) fn(); },
        on(ev, fn) { if (ev === 'change') listeners.push(fn); },
        release() { released = true; },
        get released() { return released; },
      };
      handles.push(h);
      return h;
    },
  };
  const Input = { new(h) { h.value(); return node('input', { handle: h }); } };

  const mkReply = (id, title) => ({
    id, revision: `rev-${id}`, kind: 'question', terminal: 't1', title,
    answerable: true, canReply: true, dismissible: true,
    actions: [{ id: 'reply', label: '보내기', primary: true, requiresText: true }, { id: 'dismiss', label: '확인함' }],
  });
  let diskCards = [mkReply('reply-a', 'Card A'), mkReply('reply-b', 'Card B'), mkReply('reply-c', 'Card C')];
  const files = new Map([['/demo/data/sixfold/bridge.json', JSON.stringify(bridge)]]);
  const sentRequests = [];
  let holdExec = null;
  let holdRead = null;

  const host = {
    div: () => node('div'),
    h_flex: () => node('h_flex'),
    v_flex: () => node('v_flex'),
    View: FakeView,
    InputState,
    Input,
    appHome: () => '/demo',
    shared: () => ({ v: 'v1' }),
    setShared() {},
    openOverlay() {},
    closeOverlay() {},
    props: () => ({ role: 'ask', terminal: 't1', name: 'Pane 1', overlay: 'ov-2' }),
    panes: () => [{ terminal: 't1', pane: 'p1', tab: 'tab1' }],
    spaces: () => [],
    focused: () => null,
    run() {},
    subscribeJsonFile() { return () => {}; },
    readJsonSnapshot: async path => {
      if (path.endsWith('cards.json') && holdRead) await holdRead;
      if (path.endsWith('cards.json')) return { status: 'ready', value: { schema: 1, cards: diskCards } };
      const raw = files.get(path);
      return raw ? { status: 'ready', value: JSON.parse(raw) } : { status: 'missing' };
    },
    writeTextFile: async (path, body) => { files.set(path, body); sentRequests.push(JSON.parse(body)); },
    exec: async (_py, args) => {
      const req = JSON.parse(files.get(args.at(-1)));
      if (holdExec) await holdExec;
      diskCards = diskCards.filter(c => c.id !== req.cardId || c.revision !== req.revision);
      return { code: 0, stdout: JSON.stringify({ schema: 1, id: req.id, status: 'accepted' }) };
    },
  };

  const mod = await loadAsksWithInputs(host);
  const tasks = [];
  const copiedTexts = [];
  const cx = {
    notifications: 0,
    notify() { this.notifications++; },
    stop_propagation() {},
    write_to_clipboard(text) { copiedTexts.push(text); },
    spawn(fn) { const p = fn(cx); tasks.push(p); return p; },
    new(Cls, p) {
      const inst = new Cls();
      const prev = currentPhase;
      currentPhase = 'init';
      try { inst.init?.(p); } finally { currentPhase = prev; }
      return inst;
    },
    async settle() { while (tasks.length) await tasks.shift(); },
  };
  const view = {};
  mod.initAskPopup(view, cx, 'ko');
  await cx.settle();

  // Case 1: Send Card A while post-send refresh is delayed — Card B must NEVER receive Card A's text
  handles.at(-1).set('PRIVATE answer for A');
  let releaseRead;
  holdRead = new Promise(r => { releaseRead = r; });
  currentPhase = 'render';
  let tree = mod.askPopup(view, theme, 'ko', cx);
  currentPhase = 'idle';
  // Allow sendAction's pre-send read to complete, then delay refreshAsks read
  releaseRead();
  holdRead = null;
  const origRefresh = view.refreshAsks;
  let releaseRefreshRead;
  view.refreshAsks = () => { holdRead = new Promise(r => { releaseRefreshRead = r; }); };
  findById(tree, 'sf-ask-reply-a-action-0').clickHandler({ stop_propagation() {} }, cx);
  await cx.settle();

  assert.equal(sentRequests.length, 1);
  assert.equal(sentRequests[0].cardId, 'reply-a');
  assert.equal(sentRequests[0].text, 'PRIVATE answer for A');
  assert.equal(view.asks[view.askPage].id, 'reply-b', 'active card moved to reply-b');
  assert.equal(view.askInputs.scope, JSON.stringify(['reply-b', 'rev-reply-b']), 'input owner synced atomically to reply-b');
  assert.equal(view.askInputs.snapshot('reply', view.asks[view.askPage]), '', 'reply-b input is empty');
  currentPhase = 'render';
  tree = mod.askPopup(view, theme, 'ko', cx);
  currentPhase = 'idle';
  // Clicking reply-b send button while empty does nothing
  findById(tree, 'sf-ask-reply-b-action-0').clickHandler({ stop_propagation() {} }, cx);
  await cx.settle();
  assert.equal(sentRequests.length, 1, 'Card A answer must never be sent to Card B');

  // Restore refreshAsks
  view.refreshAsks = origRefresh;
  releaseRefreshRead?.();
  holdRead = null;

  // Case 2: Released reply handle recovers automatically on next tick without summary/feed change
  const bHandle = handles.at(-1);
  bHandle.set('Keep my draft');
  bHandle.release();
  const beforeRepair = handles.length;
  currentPhase = 'render';
  tree = mod.askPopup(view, theme, 'ko', cx);
  currentPhase = 'idle';
  assert.equal(findById(tree, 'sf-ask-reply-wrap-reply-b'), null, 'released reply handle hidden during render');
  assert.equal(handles.length, beforeRepair, 'render never creates InputState');
  await cx.settle();
  assert.equal(handles.length, beforeRepair + 1, 'out-of-render repair recreated reply handle');
  assert.equal(createdIn.at(-1), 'update');
  currentPhase = 'render';
  tree = mod.askPopup(view, theme, 'ko', cx);
  currentPhase = 'idle';
  assert.ok(findById(tree, 'sf-ask-reply-wrap-reply-b'), 'reply input recovered on next render');
  assert.equal(handles.at(-1).value(), 'Keep my draft', 'recovered reply input preserved cached draft');

  // Case 3: Start sending Card B, switch to Card C while B is in flight — B completion keeps C active & intact
  let releaseExec;
  holdExec = new Promise(r => { releaseExec = r; });
  findById(tree, 'sf-ask-reply-b-action-0').clickHandler({ stop_propagation() {} }, cx);
  // Let sendAction reach exec
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  // User navigates to Card C and types a draft
  findById(tree, 'sf-ask-next').clickHandler({ stop_propagation() {} }, cx);
  assert.equal(view.asks[view.askPage].id, 'reply-c');
  handles.at(-1).set('Draft for C');
  // Now Card B finishes
  releaseExec();
  holdExec = null;
  await cx.settle();
  assert.equal(view.asks[view.askPage].id, 'reply-c', 'completing B must keep user on C');
  assert.equal(view.askInputs.snapshot('reply', view.asks[view.askPage]), 'Draft for C', 'C draft preserved untouched');

  // Case 4: Colon-containing id/revision pairs ("reply"+"a:b" vs "reply:a"+"b") never collide in scope
  const colA = { ...mkReply('reply', 'Colon A'), revision: 'a:b' };
  const colB = { ...mkReply('reply:a', 'Colon B'), revision: 'b' };
  view.asks = [colA, colB];
  view.askPage = 0;
  view.askInputs.sync(colA, 'ko');
  handles.at(-1).set('PRIVATE answer for first card');
  currentPhase = 'render';
  tree = mod.askPopup(view, theme, 'ko', cx);
  currentPhase = 'idle';
  findById(tree, 'sf-ask-next').clickHandler({ stop_propagation() {} }, cx);
  assert.equal(view.asks[view.askPage].id, 'reply:a');
  assert.equal(view.askInputs.snapshot('reply', colB), '', 'colon-delimiter pair never leaks across cards');

  // Case 5: Stale revision r1 send completion does not clear custom mode started on newer revision r2
  const qR1 = {
    id: 'q-rev', revision: 'r1', kind: 'question', terminal: 't1', title: 'Q r1', allowCustom: true,
    questions: [{ id: 'q0', title: 'Mode?', multi: false, options: [{ id: 'o0', label: 'A' }] }],
    actions: [{ id: 'submit', label: 'Send', requiresAnswers: true, primary: true }],
  };
  const qR2 = { ...qR1, revision: 'r2', title: 'Q r2' };
  diskCards = [qR1];
  view.asks = [qR1];
  view.askPage = 0;
  view.askInputs.sync(qR1, 'ko');
  let releaseR1;
  holdExec = new Promise(r => { releaseR1 = r; });
  mod.sendAction(view, qR1, 'submit', cx, { custom: { q0: 'from r1' } });
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  // Revision updates to r2 and user enables custom mode on r2 while r1 exec is still in flight
  diskCards = [qR2];
  view.asks = [qR2];
  view.askCustomMode['q-rev'] = { q0: true };
  view.askInputs.sync(qR2, 'ko');
  releaseR1();
  holdExec = null;
  await cx.settle();
  assert.deepEqual(view.askCustomMode['q-rev'], { q0: true }, 'r1 completion must not wipe r2 custom mode');

  mod.disposeAskPopup(view);
});
