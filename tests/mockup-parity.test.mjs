import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {makePanelFixture, makePanelLoadFixture} from './panel-fixtures.mjs';
import {cleanPanelFeed, agentRowState, agentReason} from '../mods/sixfold-desk/panel-model.js';
import {hostedTaskLayout, TITLE_MIN} from '../mods/sixfold-desk/panel-host.js';

function element(kind = 'div', value = null) {
  const data = { kind, value, nodes: [], calls: [] };
  let proxy;
  proxy = new Proxy(data, {
    get(target, key) {
      if (key === 'then') return undefined;
      if (key in target) return target[key];
      if (key === 'child') return child => { if (child != null) data.nodes.push(child); return proxy; };
      if (key === 'children') return children => { data.nodes.push(...children.filter(Boolean)); return proxy; };
      if (key === 'trigger') return child => { if (child != null) data.nodes.push(child); return proxy; };
      if (key === 'when') return (cond, fn) => { if (cond) fn(proxy); return proxy; };
      return (...args) => { data.calls.push([key, ...args]); return proxy; };
    },
  });
  return proxy;
}

const walk = tree => tree && typeof tree === 'object' ? [tree, ...(tree.nodes || []).flatMap(walk)] : [];
const call = (node, name) => node?.calls?.find(c => c[0] === name);
const byId = (tree, id) => walk(tree).find(n => call(n, 'id')?.[1] === id);
const words = tree => walk(tree).flatMap(n => (n.nodes || []).filter(x => typeof x === 'string'));

const THEME = {
  background: '#101318', chrome: '#14191f', surface: '#1b232d', border: '#39434f',
  selected: '#253249', foreground: '#e5edf5', muted: '#a6b0bf', dim: '#788594',
  accent: '#a9b8ff', working: '#6ea8fe', done: '#8fe3b0', ansi6: '#68c9bc',
  ansi5: '#c3a6ff', ansi4: '#8caaf8', ansi3: '#e7c988', ansi2: '#8cc38c',
  blocked: '#edac67', hover: '#253249',
};

let loadSeq = 0;
async function loadDesk(runtime) {
  const tag = ++loadSeq;
  globalThis.__parityTest = runtime;
  globalThis.window = { paint_path: () => element('path') };
  const modules = new Map();
  async function load(name) {
    if (modules.has(name)) return modules.get(name);
    let source = await readFile(new URL(`../mods/sixfold-desk/${name}.js`, import.meta.url), 'utf8');
    source = source.replace(/import \{([^}]+)\} from '(?:gpui-kit|gpui-base|herdr)';/g, 'const {$1}=globalThis.__parityTest;')
      .replace(/import \* as (\w+) from 'herdr';/g, 'const $1=globalThis.__parityTest;');
    for (const match of [...source.matchAll(/from '(\.\/([^']+)\.js)'/g)]) {
      source = source.replaceAll(`'${match[1]}'`, JSON.stringify(await load(match[2])));
    }
    const url = `data:text/javascript;base64,${Buffer.from(source + `\n// parity=${tag}`).toString('base64')}`;
    modules.set(name, url);
    return url;
  }
  const main = await import(await load('main'));
  const retained = await import(await load('panel-retained'));
  const view = await import(await load('panel-view'));
  return { ...main, ...retained, ...view };
}

function makeRuntime({ role = 'pane', pane = 'p1', space = 'sp1', machine = null, panesList = null, spacesList = null, store = new Map() } = {}) {
  const path = () => new Proxy({}, { get: (_t, k) => k === 'build' ? () => [] : () => path() });
  const state = {
    role, pane,
    spaces: spacesList ?? [{ id: space, name: 'Hub', machine, active: true, tabs: [{ id: 'tab1', name: 'Main' }] }],
    panes: panesList ?? [{ pane, tab: 'tab1', terminal: 'term1', title: 'Checkout API', status: 'working', focused: false }],
  };
  return {
    _state: state,
    View: class {},
    div: () => element('div'), svg: v => element('svg', v), image: v => element('image', v),
    h_flex: () => element('row'), v_flex: () => element('column'),
    PathBuilder: { stroke: path }, Input: { new: () => element('input') },
    InputState: { new: () => ({ on() {}, value() { return ''; } }) }, Popover: { new: () => element('popover') },
    props: () => ({ role: state.role, pane: state.pane }), theme: () => THEME, window: () => ({ platform: 'windows', visible: true }),
    layout: () => ({}), settings: () => ({ zoom: 1, slimV2: false }),
    shared: key => store.get(key), setShared: (k, v) => store.set(k, v),
    spaces: () => state.spaces, panes: () => state.panes, agents: () => [], terminals: () => [],
    focused: () => ({ space: state.spaces[0].id, tab: state.spaces[0].tabs[0].id, pane: state.pane }),
    machines: () => [{ name: null, layout: 'ready' }, { name: 'worker', layout: 'ready' }],
    run() {}, setAgentOrder() {}, appHome: () => '/demo',
  };
}

const fakeCx = (timers = []) => ({
  notify() {},
  timer: { after(ms, fn) { const t = { ms, fn, cancelled: false, cancel() { this.cancelled = true; } }; timers.push(t); return t; } },
  new(Class, p) { const view = new Class(); view.init?.(p, this); return { view, release() {} }; },
});

test('paneHeader renders 7-state reason before glyph and localized label from feed or shared snapshot, with machine isolation and fallback', async () => {
  const store = new Map([['sixfold.motion', false]]);
  const runtime = makeRuntime({ role: 'pane', pane: 'p1', store });
  const mod = await loadDesk(runtime);
  const { default: Desk, PANE_STATUS_KEY, paneStatusSnapshot } = mod;

  const feed = cleanPanelFeed({
    v: 1, at: '2026-12-06T10:00:00Z',
    computers: [{ id: 'c1', name: 'Local', linked: true }, { id: 'c2', name: 'Worker', linked: true }],
    spaces: [
      { id: 's1', name: 'Hub', computer: 'c1', nav: { space_id: 'sp1', machine: null }, agents: [
        { id: 'a1', family: 'claude', title: 'Checkout API', stage: 2, status: 'working', state: 'working', keep_reason: '하위 작업 2개 있어 유지', nav: { pane_id: 'p1', machine: null } },
        { id: 'a2', family: 'codex', title: 'Deploy check', stage: 2, status: 'blocked', state: 'needs_human', keep_reason: '사람 확인 기다림 · 닫지 않음', nav: { pane_id: 'p2', machine: null } },
      ] },
      { id: 's2', name: 'Remote', computer: 'c2', nav: { space_id: 'sp2', machine: 'worker' }, agents: [
        { id: 'a3', family: 'claude', title: 'Remote pane', stage: 2, status: 'idle', state: 'cleanup_wait', keep_reason: '원격 정리 대기', nav: { pane_id: 'p1', machine: 'worker' } },
      ] },
    ],
    links: [], events: [],
  });

  // 1) Separate pane-header instance (no this.panelState) reads published shared snapshot.
  store.set(PANE_STATUS_KEY, paneStatusSnapshot(feed));
  const desk = new Desk();
  desk.site = {};
  const tree = desk.render(fakeCx());
  const head = byId(tree, 'sixfold-head-p1');
  assert(head);
  assert(call(head, 'overflow_hidden'), 'pane header clips overflow');
  const reason = byId(head, 'pane-reason-p1');
  const status = byId(head, 'pane-status-p1');
  assert(reason, 'reason renders before status');
  assert(status, 'status glyph and label render');
  assert.deepEqual(words(reason), ['작업 중 · 하위 작업 2개 있어 유지']);
  assert.deepEqual(words(status), ['작업 중']);
  const glyph = walk(status).find(n => n.kind === 'image');
  assert(glyph && glyph.value.endsWith('working-12-dark.png'));
  const headIds = head.nodes.map(n => call(n, 'id')?.[1]);
  assert(headIds.indexOf('pane-reason-p1') < headIds.indexOf('pane-status-p1'), 'reason sits before status glyph and label');

  // 2) Direct panelState.feed lookup works too (including needs_human styling).
  runtime._state.pane = 'p2';
  runtime._state.panes = [{ pane: 'p2', tab: 'tab1', terminal: 'term2', title: 'Deploy check', status: 'idle', focused: false }];
  store.delete(PANE_STATUS_KEY);
  desk.panelState = { feed };
  const humanTree = desk.render(fakeCx());
  assert.deepEqual(words(byId(humanTree, 'pane-reason-p2')), ['확인 필요 · 사람 확인 기다림 · 닫지 않음']);
  assert.deepEqual(words(byId(humanTree, 'pane-status-p2')), ['확인 필요']);
  assert.equal(call(byId(humanTree, 'sixfold-head-p2'), 'border_color')[1], THEME.blocked, 'needs_human keeps blocked header border');

  // 3) Narrow pane header hides inline reason while keeping tooltip and status glyph+label.
  desk.headWidth = 260;
  const narrowTree = desk.render(fakeCx());
  assert.equal(byId(narrowTree, 'pane-reason-p2'), undefined);
  assert(byId(narrowTree, 'pane-status-p2'));
  assert.match(call(byId(narrowTree, 'pane-status-p2'), 'tooltip')[1], /사람 확인 기다림/);

  // 4) Unmatched pane falls back gracefully to existing panePet + badge.
  desk.headWidth = 600;
  runtime._state.pane = 'p-unmatched';
  runtime._state.panes = [{ pane: 'p-unmatched', tab: 'tab1', terminal: 'term3', title: 'Shell', status: 'idle', focused: false }];
  const fallbackTree = desk.render(fakeCx());
  assert.equal(byId(fallbackTree, 'pane-status-p-unmatched'), undefined);
  assert.equal(byId(fallbackTree, 'pane-reason-p-unmatched'), undefined);
  assert(words(fallbackTree).includes('대기'), 'fallback badge still renders');

  // 5) Machine isolation: a local pane 'p1' never picks up a remote 'worker/p1' entry.
  const remoteOnlyFeed = cleanPanelFeed({ ...feed, spaces: [feed.spaces[1]] });
  store.set(PANE_STATUS_KEY, paneStatusSnapshot(remoteOnlyFeed));
  desk.panelState = null;
  runtime._state.pane = 'p1';
  runtime._state.panes = [{ pane: 'p1', tab: 'tab1', terminal: 'term1', title: 'Local shell', status: 'idle', focused: false }];
  const isolatedTree = desk.render(fakeCx());
  assert.equal(byId(isolatedTree, 'pane-status-p1'), undefined, 'remote pane entry never leaks onto local pane');

  // 6) Working glyph playback is bounded strictly to the brief window even when motion is enabled.
  store.set('sixfold.motion', true);
  store.set(PANE_STATUS_KEY, paneStatusSnapshot(feed));
  const briefDesk = new Desk();
  briefDesk.site = {};
  const settledTree = briefDesk.render(fakeCx());
  const settledGlyph = walk(byId(settledTree, 'pane-status-p1')).find(n => n.kind === 'image');
  assert(settledGlyph && settledGlyph.value.endsWith('working-12-dark.png'), 'working glyph does not loop forever outside the brief window');

  // 7) English mode localizes 7-state pane header labels.
  store.set('sixfold.language', 'en');
  const enTree = briefDesk.render(fakeCx());
  assert.deepEqual(words(byId(enTree, 'pane-status-p1')), ['Working']);
  assert.deepEqual(words(byId(enTree, 'pane-reason-p1')), ['Working · 하위 작업 2개 있어 유지']);
  store.set('sixfold.language', 'ko');

  // 8) Separate pane view schedules a single minute-boundary wake for cleanup countdowns even with motion off.
  store.set('sixfold.motion', false);
  const now = Date.now();
  const timerFeed = cleanPanelFeed({
    v: 1, at: new Date(now).toISOString(),
    computers: [{ id: 'c1', name: 'Local', linked: true }],
    spaces: [{ id: 's1', name: 'Hub', computer: 'c1', nav: { space_id: 'sp1', machine: null }, agents: [
      { id: 'a-clean', family: 'claude', title: 'Cleanup', stage: 2, status: 'idle', state: 'cleanup_wait',
        cleanup: { idle_since: new Date(now - 60000).toISOString(), limit_s: 1800, due_at: new Date(now + 90500).toISOString() },
        nav: { pane_id: 'p1', machine: null } },
    ] }],
    links: [], events: [],
  });
  store.set(PANE_STATUS_KEY, paneStatusSnapshot(timerFeed));
  const timers = [];
  const wakeDesk = new Desk();
  wakeDesk.site = {};
  const wakeTree = wakeDesk.render(fakeCx(timers));
  assert.match(words(byId(wakeTree, 'pane-reason-p1'))[0], /남은 2분/);
  assert.equal(timers.length, 1, 'schedules one countdown wake');
  assert(timers[0].ms > 25000 && timers[0].ms <= 31500, `wakes near minute boundary, got ${timers[0].ms}`);
  delete globalThis.__parityTest;
});

test('single-line agent rows keep reasons in tooltip and keep panelLayout and hostedTaskLayout anchors aligned', async () => {
  const store = new Map([['sixfold.motion', false]]);
  const mod = await loadDesk(makeRuntime({ role: 'sidebar', store }));
  const { panelLayout, agentRow, PANEL_GEOMETRY } = mod;

  assert.equal(PANEL_GEOMETRY.reason, 0, 'compact final-overview sidebar rows stay single-line');
  const raw = makePanelFixture({ tool: 'linear', slack: true });
  const [a1, a2, a3] = raw.spaces[0].agents;
  Object.assign(a1, { state: 'working', keep_reason: '하위 작업 2개 있어 유지' });
  Object.assign(a2, { state: 'idle', closing: { step: 2, blocked_reason: '승인 대기' } });
  Object.assign(a3, { parent_id: a2.id, state: 'idle', keep_reason: 'child reason ignored' });
  const feed = cleanPanelFeed(raw);
  const layout = panelLayout(feed, { tags: new Map(), packets: [] });
  const card = layout.cards[0];
  const agentRows = card.rows.filter(r => r.kind === 'agent');
  assert.equal(agentRows.length, 3);

  const byAgent = id => agentRows.find(r => r.agent.id === id);
  assert.equal(byAgent(a1.id).height, PANEL_GEOMETRY.row);
  assert.equal(byAgent(a2.id).height, PANEL_GEOMETRY.row);
  assert.equal(byAgent(a3.id).height, PANEL_GEOMETRY.child, 'child rows stay 20px');

  // Verify every rendered row stays 1 line, omits panel-reason-*, keeps reason in tooltip, and aligns anchors.
  const view = { panelWidth: 320, rowMeta: card.groups.rowMeta, now: Date.now() };
  for (const row of agentRows) {
    const rendered = agentRow(view, row.agent, feed.spaces[0], null, { packets: [], spawning: new Set(), active: [] }, THEME.accent, THEME, false);
    assert.equal(call(rendered, 'h')[1], row.height, `rendered height agrees with layout for ${row.agent.id}`);
    assert.equal(byId(rendered, `panel-reason-${row.agent.id}`), undefined, `no second reason row for ${row.agent.id}`);
    const isChild = Boolean(card.groups.rowMeta.get(row.agent.id)?.parent);
    if (!isChild) assert(call(rendered, 'tooltip')[1].includes(row.agent.id === a1.id ? '하위 작업 2개 있어 유지' : '승인 대기'));
    const expectedAnchor = row.y + (isChild ? PANEL_GEOMETRY.child : PANEL_GEOMETRY.row) / 2;
    assert.equal(layout.anchors.get(row.agent.id).y, expectedAnchor);
  }
  assert.equal(byAgent(a3.id).y, byAgent(a2.id).y + byAgent(a2.id).height);

  // Verify hostedTaskLayout preserves the exact row-center offset.
  const hosted = hostedTaskLayout(layout, [{ task: feed.spaces[0], height: card.height + 9, alertHeight: 0 }]);
  for (const row of hosted.cards[0].rows.filter(r => r.kind === 'agent')) {
    const isChild = Boolean(card.groups.rowMeta.get(row.agent.id)?.parent);
    assert.equal(hosted.anchors.get(row.agent.id).y, row.y + (isChild ? PANEL_GEOMETRY.child : PANEL_GEOMETRY.row) / 2);
  }
  delete globalThis.__parityTest;
});

test('hosted 320px sidebar prevents card header overflow, protects space title, supports 3-digit memory, and compacts top chrome', async () => {
  const store = new Map([['sixfold.panel.enabled', true], ['sixfold.motion', false], ['sixfold.language', 'ko']]);
  const raw = makePanelLoadFixture({ spaces: 2, agentsPerSpace: 2, now: Date.now() });
  const [hub, proj] = raw.spaces;
  hub.name = 'Hub';
  hub.nav = { space_id: 'sp-hub', machine: null };
  hub.role_group = { id: 'coord', label: 'Coordinator Space' };
  hub.memory = { proposals: 125 };
  proj.name = 'App';
  proj.nav = { space_id: 'sp-app', machine: null };
  proj.memory = { proposals: 5, space: 2, role: 3 };
  raw.links = [{ a: hub.id, b: proj.id, kind: 'collaboration' }];

  const native = [
    { id: 'sp-hub', name: 'Hub', machine: null, active: true, tabs: [{ id: 't1', name: 'Main' }] },
    { id: 'sp-app', name: 'App', machine: null, active: false, tabs: [{ id: 't2', name: 'Main' }] },
  ];
  const runtime = makeRuntime({ role: 'sidebar', spacesList: native, panesList: [], store });
  const mod = await loadDesk(runtime);
  const { default: Desk, createRetainedPanel } = mod;
  const cx = fakeCx();
  const c = createRetainedPanel(cx, { embedded: true });
  c.resize(320);
  c.apply(cleanPanelFeed(raw), 'ready');

  const desk = new Desk();
  Object.assign(desk, {
    panelRetained: c, panelTrackingActive: true, panelState: { feed: c.feed },
    computers: { local: { label: 'Local' } }, site: {}, messageEvents: [],
    workflowNodes: [], workflowEvents: [], activeFlows: [], pendingFlows: [],
    sidebarNotices: [], expandedAgents: new Set(), readMessages: {},
    workspaceIcons: {}, workspacePins: { spaces: [] }, docsSpaces: new Set(),
    docsHeights: {}, alerts: [], asks: [], askChoices: {}, askBusy: {},
    askErrors: {}, sessionReports: [],
  });

  const tree = desk.render(cx);

  // Compact top chrome (Mockup 21): 52px height, 'Herdr', inline counters, localized tracking toggle.
  const topChrome = byId(tree, 'sf-top-chrome');
  assert(topChrome);
  assert.equal(call(topChrome, 'h')[1], 52);
  assert(words(topChrome).includes('Herdr'));
  assert(!words(topChrome).includes('Herdr Theme'));
  assert(byId(topChrome, 'sf-header-counts'));
  assert.deepEqual(words(byId(topChrome, 'sf-tracking')), ['작업 켜짐']);

  // English localization of tracking toggle.
  store.set('sixfold.language', 'en');
  const enTree = desk.render(cx);
  assert.deepEqual(words(byId(enTree, 'sf-tracking')), ['Tasks on']);
  store.set('sixfold.language', 'ko');

  // Crowded Hub card at 320px: inner clip & header clip overflow (without clipping top-edge collaboration badges), protected TITLE_MIN, shrinkable role & partner chips, non-clipping 3-digit memory pill.
  const hubCard = byId(tree, 'sf-space-sp-hub');
  const hubClip = byId(tree, 'sf-space-clip-sp-hub');
  const hubHead = byId(tree, 'sf-space-head-sp-hub');
  const hubName = byId(tree, 'sf-space-name-sp-hub');
  const hubRole = byId(tree, 'sf-space-role-sp-hub');
  const hubPartner = byId(tree, 'sf-local-partner-sp-hub');
  const hubMemory = byId(tree, 'sf-task-memory-sp-hub');
  assert.equal(call(hubCard, 'overflow_hidden'), undefined, 'card outer frame stays unclipped so top-edge collaboration badges stay visible');
  assert(call(hubClip, 'overflow_hidden'), 'card inner container clips body/header overflow');
  assert(call(hubHead, 'overflow_hidden'), 'card header clips overflow');
  assert.equal(call(hubName, 'min_w')[1], TITLE_MIN, 'space title cannot collapse to 0px');
  assert.equal(call(hubRole, 'flex_none'), undefined, 'role chip is shrinkable');
  assert.equal(call(hubRole, 'min_w')[1], 0);
  assert.equal(call(hubPartner, 'flex_none'), undefined, 'partner chip is shrinkable');
  assert.equal(call(hubMemory, 'w')[1], 40, '3-digit memory count gets 40px without clipping');
  assert.deepEqual(words(hubMemory), ['◈ 125']);

  // Uncrowded App card at 320px (with no collaboration link): shows split memory label.
  raw.links = [];
  c.apply(cleanPanelFeed(raw), 'ready');
  desk.panelState = { feed: c.feed };
  const uncrowdedTree = desk.render(cx);
  const appMemory = byId(uncrowdedTree, 'sf-task-memory-sp-app');
  assert.deepEqual(words(appMemory), ['공간 2 · 직군 +3']);
  assert.equal(call(appMemory, 'w')[1], 84);

  // Hosted header measures the trailing container (count + badges + docsButton) and feeds exact memoryAnchorX to flow layer.
  const tail = byId(tree, 'sf-header-tail-sp-hub');
  assert(tail, 'trailing header container exists for exact width measurement');
  call(tail, 'on_size_change')[1]({ width: 64 }, cx);
  assert.equal(desk.headerTailWidths['sp-hub'], 64);
  const memoryPacket = { id: 'mem-1', kind: 'memory', from: c.feed.spaces[0].agents[0].id, to: c.feed.spaces[0].id, phase: 'ping', elapsed: 2000 };
  const expectedAnchorX = -(9 + 64 + 4 + 40 / 2);
  const flowLayer = mod.panelFlowLayer(c.feed, hostedTaskLayout(c.layout, [{ task: c.feed.spaces[0], height: 120, alertHeight: 0, memoryAnchorX: expectedAnchorX }]),
    { packets: [memoryPacket], connections: [], spawning: new Set(), active: [], tags: new Map() }, () => THEME.accent, THEME, true, 320);
  const receiver = byId(flowLayer, 'panel-receiver-mem-1');
  assert(receiver);
  assert.equal(call(receiver, 'left')[1], expectedAnchorX - 7, 'memory arrival ring centers on the measured hosted memoryAnchorX');

  c.dispose();
  delete globalThis.__parityTest;
});
