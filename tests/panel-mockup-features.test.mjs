import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {cleanPanelFeed, projectPanelFeed, agentGroups, agentParked, agentRowState, panelEventStates, ROW_STATES} from '../mods/sixfold-desk/panel-model.js';
import {makePanelFixture} from './panel-fixtures.mjs';
import {validate} from './schema-subset-validate.mjs';

// Mockup ㉑ remaining features: split memory badge, knowledge pill, parked rows with reopen,
// and the role-view mini bar width. All fixtures are neutral display data.

function node(kind = 'div', value = null) {
  const data = { kind, value, nodes: [], calls: [] };
  let proxy;
  proxy = new Proxy(data, {
    get(target, key) {
      if (key === 'then') return undefined;
      if (key in target) return target[key];
      if (key === 'child') return child => { if (child !== null && child !== undefined) data.nodes.push(child); return proxy; };
      if (key === 'children') return children => { data.nodes.push(...children.filter(x => x !== null && x !== undefined)); return proxy; };
      if (key === 'when') return (condition, fn) => { if (condition) fn(proxy); return proxy; };
      return (...args) => { data.calls.push([key, ...args]); return proxy; };
    },
  });
  return proxy;
}
const all = tree => [tree, ...(tree.nodes || []).flatMap(n => typeof n === 'object' ? all(n) : [])];
const call = (tree, name) => tree.calls?.find(c => c[0] === name);
const byId = (tree, id) => all(tree).find(n => call(n, 'id')?.[1] === id);
const words = tree => all(tree).flatMap(n => n.nodes?.filter(x => typeof x === 'string') || []);
const THEME = {
  background: '#101318', chrome: '#14191f', surface: '#1b232d', border: '#39434f',
  selected: '#253249', foreground: '#e5edf5', muted: '#a6b0bf', dim: '#788594',
  accent: '#a9b8ff', ansi5: '#c3a6ff', ansi6: '#68c9bc', ansi4: '#8caaf8',
  blocked: '#edac67', hover: '#253249',
};
const EMPTY_STATE = { packets: [], spawning: new Set(), active: [], tags: new Map() };
const stopEvent = () => { const cx = { stopped: 0, stop_propagation() { this.stopped++; } }; return cx; };

let serial = 0;
async function loadPanelView() {
  const store = new Map([['sixfold.motion', false]]);
  const path = (steps = []) => new Proxy({}, { get: (_t, key) => key === 'build' ? () => steps : (...args) => { steps.push([key, ...args]); return path(steps); } });
  globalThis.__mockupView = {
    div: () => node(), svg: value => node('svg', value), image: value => node('image', value),
    h_flex: () => node('row'), v_flex: () => node('column'), PathBuilder: { stroke: () => path() },
    spaces: () => [], panes: () => [], settings: () => ({ zoom: 1 }),
    shared: key => store.get(key), setShared: (k, v) => store.set(k, v), run: () => {},
  };
  globalThis.window = { paint_path: (...args) => node('path', args[0]) };
  const inline = async (name, rewrite) => {
    const text = rewrite((await readFile(new URL(`../mods/sixfold-desk/${name}.js`, import.meta.url), 'utf8'))
      .replace(/import \{([^}]+)\} from 'gpui-kit';/, 'const {$1}=globalThis.__mockupView;'));
    return JSON.stringify(`data:text/javascript;base64,${Buffer.from(text).toString('base64')}#${serial}`);
  };
  let source = await readFile(new URL('../mods/sixfold-desk/panel-view.js', import.meta.url), 'utf8');
  source = source.replace(/import \{([^}]+)\} from '(?:gpui-kit|gpui-base|herdr)';/g, 'const {$1}=globalThis.__mockupView;');
  for (const name of ['panel-model', 'collab-flow', 'panel-host', 'motion']) {
    source = source.replace(`'./${name}.js'`, JSON.stringify(new URL(`../mods/sixfold-desk/${name}.js`, import.meta.url).href));
  }
  const collab = JSON.stringify(new URL('../mods/sixfold-desk/collab-flow.js', import.meta.url).href);
  source = source.replace("'./task-row-details.js'", await inline('task-row-details', s => s));
  source = source.replace("'./pixel.js'", await inline('pixel', s => s));
  source = source.replace("'./session-status.js'", await inline('session-status', s => s.replace("'./collab-flow.js'", collab)));
  return import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}#${serial++}`);
}

const schemaFile = async () => JSON.parse(await readFile(new URL('../schemas/herdr/panel-feed.schema.json', import.meta.url), 'utf8'));
const feedWith = (agentExtras = {}, memory = { proposals: 0 }) => {
  const feed = makePanelFixture();
  feed.spaces[0].memory = memory;
  Object.assign(feed.spaces[0].agents[1], agentExtras);
  return feed;
};

test('schema accepts memory split, knowledge and parked, and rejects malformed values', async () => {
  const schema = await schemaFile();
  assert.equal(schema.$defs.agent.properties.knowledge.$ref, '#/$defs/knowledge');
  assert.equal(schema.$defs.agent.properties.parked.$ref, '#/$defs/parked');
  assert.equal(schema.$defs.knowledge.additionalProperties, false);
  assert.deepEqual(schema.$defs.knowledge.required, ['count']);
  assert.equal(schema.$defs.parked.additionalProperties, false);
  assert.deepEqual(schema.$defs.parked.required, ['reopen_id']);

  const ok = feedWith({ knowledge: { count: 3, label: '지식 3' }, parked: { reopen_id: 'demo_1-a', reason: '보관 요청', reopenable: true }, state: 'parked', family: 'antigravity' },
    { proposals: 5, space: 2, role: 3 });
  assert.deepEqual(validate(schema, ok), []);
  assert.deepEqual(validate(schema, feedWith({}, { proposals: 1 })), [], 'memory without a split stays valid');

  const bad = [
    [{ knowledge: { count: 0 } }, 'minimum'], [{ knowledge: { count: 1000 } }, 'maximum'], [{ knowledge: { count: 1.5 } }, 'type'],
    [{ knowledge: {} }, 'required count'], [{ knowledge: { count: 1, label: '' } }, 'minLength'],
    [{ knowledge: { count: 1, label: 'x'.repeat(33) } }, 'maxLength'], [{ knowledge: { count: 1, extra: 1 } }, 'extra extra'],
    [{ parked: {} }, 'required reopen_id'], [{ parked: { reopen_id: '-starts-with-dash' } }, 'pattern'],
    [{ parked: { reopen_id: 'has space' } }, 'pattern'], [{ parked: { reopen_id: 'x'.repeat(121) } }, 'maxLength'],
    [{ parked: { reopen_id: 'ok', reopenable: 'yes' } }, 'type'], [{ parked: { reopen_id: 'ok', reason: 'r'.repeat(121) } }, 'maxLength'],
    [{ parked: { reopen_id: 'ok', other: 1 } }, 'extra other'],
  ];
  for (const [extras, message] of bad) {
    const errors = validate(schema, feedWith(extras));
    assert.ok(errors.some(error => error.includes(message)), `${JSON.stringify(extras)} → ${errors.join('; ')}`);
  }
  for (const memory of [{ proposals: 1, space: -1 }, { proposals: 1, role: 1.5 }]) {
    assert.ok(validate(schema, feedWith({}, memory)).length > 0, JSON.stringify(memory));
  }
});

test('the model keeps the memory split, knowledge and parked through cleaning and projection', () => {
  const feed = feedWith({ knowledge: { count: 4, label: '  지식 4  ' }, parked: { reopen_id: 'demo-7', reason: '보관됨' } }, { proposals: 5, space: 2, role: 3 });
  const clean = cleanPanelFeed(feed);
  assert.deepEqual(clean.spaces[0].memory, { proposals: 5, space: 2, role: 3 });
  const agent = clean.spaces[0].agents[1];
  assert.deepEqual(agent.knowledge, { count: 4, label: '지식 4' });
  assert.deepEqual(agent.parked, { reopen_id: 'demo-7', reopenable: true, reason: '보관됨' }, 'reopenable defaults to true');
  const projected = projectPanelFeed(clean);
  const copy = projected.agents.get(agent.id);
  assert.deepEqual(copy.knowledge, agent.knowledge);
  assert.deepEqual(copy.parked, agent.parked);
  assert.deepEqual(projected.feed.spaces[0].memory, { proposals: 5, space: 2, role: 3 });

  // Backward compatible: no split, no knowledge, no parked.
  const plain = cleanPanelFeed(makePanelFixture());
  assert.deepEqual(plain.spaces[0].memory, { proposals: 0 });
  assert.equal(Object.hasOwn(plain.spaces[0].agents[1], 'knowledge'), false);
  assert.equal(Object.hasOwn(plain.spaces[0].agents[1], 'parked'), false);

  // Malformed values are dropped, never guessed.
  const messy = cleanPanelFeed(feedWith({ knowledge: { count: 0 }, parked: { reopen_id: '../escape' } }, { proposals: 2, space: -1, role: 'x' }));
  assert.deepEqual(messy.spaces[0].memory, { proposals: 2 });
  assert.equal(Object.hasOwn(messy.spaces[0].agents[1], 'knowledge'), false);
  assert.equal(Object.hasOwn(messy.spaces[0].agents[1], 'parked'), false);
  const labelled = cleanPanelFeed(feedWith({ knowledge: { count: 2, label: 'x'.repeat(40) }, parked: { reopen_id: 'ok', reopenable: false } }));
  assert.equal(Object.hasOwn(labelled.spaces[0].agents[1], 'knowledge'), false, 'an invalid label drops the pill');
  assert.equal(labelled.spaces[0].agents[1].parked.reopenable, false);
  assert.equal(cleanPanelFeed(feedWith({ parked: { reopen_id: 'ok', reopenable: 'no' } })).spaces[0].agents[1].parked, undefined);

  // Antigravity rows keep their family.
  assert.equal(cleanPanelFeed(feedWith({ family: 'antigravity' })).spaces[0].agents[1].family, 'antigravity');
});

test('parked rows are a contract state, never folded away as closed, and group at the card bottom', () => {
  assert.ok(ROW_STATES.includes('parked'));
  const feed = makePanelFixture({ tool: 'linear' });
  const [planner, builder, checker] = feed.spaces[0].agents;
  Object.assign(builder, { state: 'parked', status: 'done', stage: 5 });
  Object.assign(checker, { parked: { reopen_id: 'demo-9' }, closing: { step: 4 }, status: 'done', stage: 5 });
  const clean = cleanPanelFeed(feed);
  const agents = clean.spaces[0].agents;
  assert.equal(agentRowState(agents.find(a => a.id === builder.id)), 'parked');
  assert.equal(agentParked(agents.find(a => a.id === builder.id)), true);
  assert.equal(agentParked(agents.find(a => a.id === checker.id)), true);
  assert.equal(agentParked(agents.find(a => a.id === planner.id)), false);
  const groups = agentGroups(clean.spaces[0]);
  assert.deepEqual(groups.parked.map(a => a.id), [builder.id, checker.id]);
  const grouped = groups.groups.flatMap(group => group.agents.map(a => a.id));
  assert.equal(grouped.includes(builder.id), false);
  assert.equal(grouped.includes(checker.id), false);
});

test('panelLayout puts parked rows after every issue block, flat and with anchors', async () => {
  const { panelLayout } = await loadPanelView();
  const feed = makePanelFixture({ tool: 'linear' });
  Object.assign(feed.spaces[0].agents[2], { parked: { reopen_id: 'demo-3' } });
  const clean = cleanPanelFeed(feed);
  const layout = panelLayout(clean, panelEventStates(clean, Date.now(), { motion: false }));
  const rows = layout.cards[0].rows;
  const parkedAt = rows.findIndex(row => row.parked);
  assert.ok(parkedAt > 0);
  assert.equal(rows[parkedAt].agent.id, feed.spaces[0].agents[2].id);
  assert.equal(rows[parkedAt - 1].kind, 'issue-gap');
  assert.ok(rows.slice(parkedAt + 1).every(row => row.parked), 'nothing follows the parked block');
  assert.ok(layout.anchors.has(feed.spaces[0].agents[2].id));
});

test('memory badge metrics: split labels, widths and tooltips; old feeds keep the plain badge', async () => {
  const { panelHeaderMetrics } = await loadPanelView();
  const space = memory => ({ agents: [], memory });
  const wide = 480, narrow = 224;
  let m = panelHeaderMetrics(space({ proposals: 5, space: 2, role: 3 }), wide);
  assert.deepEqual([m.memoryLabel, m.memoryWidth, m.memoryTooltip], ['공간 2 · 직군 +3', 96, '기억 제안 · 공간 2건 · 직군 3건']);
  m = panelHeaderMetrics(space({ proposals: 2, space: 2 }), wide);
  assert.deepEqual([m.memoryLabel, m.memoryWidth, m.memoryTooltip], ['공간 +2', 68, '기억 제안 · 공간 2건']);
  m = panelHeaderMetrics(space({ proposals: 3, role: 3 }), wide);
  assert.deepEqual([m.memoryLabel, m.memoryWidth, m.memoryTooltip], ['직군 +3', 68, '기억 제안 · 직군 3건']);
  m = panelHeaderMetrics(space({ proposals: 4 }), wide);
  assert.deepEqual([m.memoryLabel, m.memoryWidth, m.memoryTooltip], ['기억 제안 4', 64, '기억 제안 4']);
  m = panelHeaderMetrics(space({ proposals: 5, space: 2, role: 3 }), narrow);
  assert.deepEqual([m.memoryLabel, m.memoryWidth, m.memoryTextSize], ['◈ 5', 22, 9]);
  m = panelHeaderMetrics(space({ proposals: 12, space: 4, role: 8 }), narrow);
  assert.deepEqual([m.memoryLabel, m.memoryWidth, m.memoryTextSize], ['◈ 12', 32, 8]);
  // Three- and four-digit counts expand so digits never clip; 320px shows split counts when uncrowded.
  m = panelHeaderMetrics(space({ proposals: 125 }), 320);
  assert.deepEqual([m.memoryLabel, m.memoryWidth, m.memoryTextSize], ['◈ 125', 40, 8]);
  m = panelHeaderMetrics(space({ proposals: 387 }), 224);
  assert.deepEqual([m.memoryLabel, m.memoryWidth, m.memoryTextSize], ['◈ 387', 40, 8]);
  m = panelHeaderMetrics(space({ proposals: 1200 }), 320);
  assert.deepEqual([m.memoryLabel, m.memoryWidth, m.memoryTextSize], ['◈ 1200', 46, 8]);
  m = panelHeaderMetrics(space({ proposals: 5, space: 2, role: 3 }), 320);
  assert.deepEqual([m.memoryLabel, m.memoryWidth, m.memoryTextSize], ['공간 2 · 직군 +3', 84, 8]);
  m = panelHeaderMetrics(space({ proposals: 5, space: 2, role: 3 }), 320, { crowded: true });
  assert.deepEqual([m.memoryLabel, m.memoryWidth, m.memoryTextSize], ['◈ 5', 22, 9]);
  m = panelHeaderMetrics(space({ proposals: 0, space: 1, role: 1 }), wide);
  assert.equal(m.hasMemory, true, 'a split without a total still shows');
  assert.equal(panelHeaderMetrics(space({ proposals: 0 }), wide).hasMemory, false);
  assert.equal(panelHeaderMetrics({ agents: [] }, wide).memoryWidth, 0);
});

test('memory badge opens the space workspace badge and stops the header click', async () => {
  const { cardView, panelLayout } = await loadPanelView();
  const feed = makePanelFixture({ nav: { space_id: 'native-1', machine: null } });
  feed.spaces[0].memory = { proposals: 5, space: 2, role: 3 };
  const clean = cleanPanelFeed(feed);
  const card = panelLayout(clean, EMPTY_STATE).cards[0];
  const badge = { id: 'memory', text: '기억', open: { mod: 'demo-memory', kind: 'window' } };
  const opened = [], asked = [];
  const view = { panelWidth: 480, feed: clean, memoryBadge: s => { asked.push(s.id); return badge; }, activateBadge: b => opened.push(b) };
  const tree = cardView(view, card, EMPTY_STATE, '#6ea8fe', new Map(), THEME, false);
  const pill = byId(tree, `panel-memory-${clean.spaces[0].id}`);
  assert.ok(pill);
  assert.ok(words(pill).includes('공간 2 · 직군 +3'));
  assert.equal(call(pill, 'w')[1], 96);
  assert.equal(call(pill, 'tooltip')[1], '기억 제안 · 공간 2건 · 직군 3건');
  assert.ok(call(pill, 'cursor_pointer'));
  const cx = stopEvent();
  call(pill, 'on_click')[1](null, cx);
  assert.equal(cx.stopped, 1);
  assert.deepEqual(opened, [badge]);
  assert.deepEqual(asked, [clean.spaces[0].id]);

  // Without a matching badge the count is display-only.
  const still = byId(cardView({ panelWidth: 480, feed: clean, memoryBadge: () => null }, card, EMPTY_STATE, '#6ea8fe', new Map(), THEME, false), `panel-memory-${clean.spaces[0].id}`);
  assert.equal(call(still, 'on_click'), undefined);
  assert.equal(call(still, 'cursor_pointer'), undefined);
});

test('knowledge pill sits after the title on wide rows and in the tooltip at every width', async () => {
  const { agentRow } = await loadPanelView();
  const clean = cleanPanelFeed(feedWith({ knowledge: { count: 3 } }));
  const space = clean.spaces[0], agent = space.agents[1];
  const wide = agentRow({ panelWidth: 420 }, { ...agent, issues: ['DEMO-1', 'DEMO-2'], issue: 'DEMO-1' }, space, null, EMPTY_STATE, '#6ea8fe', THEME, false);
  const pill = byId(wide, `panel-knowledge-${agent.id}`);
  assert.ok(pill);
  assert.ok(words(pill).includes('지식 3'));
  assert.equal(call(pill, 'tooltip')[1], '지식 3건 실림');
  assert.equal(call(pill, 'border_color')[1], THEME.ansi6);
  assert.equal(call(pill, 'text_size')[1], 8);
  const content = byId(wide, `panel-agent-content-${agent.id}`);
  const ids = content.nodes.map(n => call(n, 'id')?.[1]);
  const title = ids.indexOf(`panel-title-${agent.id}`), at = ids.indexOf(`panel-knowledge-${agent.id}`);
  assert.equal(at, title + 1, 'right after the title');
  const issues = ids.indexOf(`panel-issues-${agent.id}`);
  if (issues >= 0) assert.ok(issues > at, 'before the +N 이슈 chip');
  assert.match(call(wide, 'tooltip')[1], /지식 3건 실림/);

  const labelled = agentRow({ panelWidth: 420 }, { ...agent, knowledge: { count: 3, label: '참고 3' } }, space, null, EMPTY_STATE, '#6ea8fe', THEME, false);
  assert.ok(words(byId(labelled, `panel-knowledge-${agent.id}`)).includes('참고 3'));

  const narrow = agentRow({ panelWidth: 224 }, agent, space, null, EMPTY_STATE, '#6ea8fe', THEME, false);
  assert.equal(byId(narrow, `panel-knowledge-${agent.id}`), undefined);
  assert.match(call(narrow, 'tooltip')[1], /지식 3건 실림/);

  const none = agentRow({ panelWidth: 420 }, { ...agent, knowledge: undefined }, space, null, EMPTY_STATE, '#6ea8fe', THEME, false);
  assert.equal(byId(none, `panel-knowledge-${agent.id}`), undefined);
});

test('a parked row is dimmed with a dashed outline and its slot offers reopen', async () => {
  const { agentRow } = await loadPanelView();
  const clean = cleanPanelFeed(feedWith({ parked: { reopen_id: 'demo-5', reason: '오늘 보관' }, status: 'done', stage: 5, nav: { pane_id: 'p1', machine: null } }));
  const space = clean.spaces[0], agent = space.agents[1];
  const requests = [];
  const view = { panelWidth: 420, reopenBusy: {}, reopenParked: (id, cx) => requests.push([id, cx]) };
  const row = agentRow(view, agent, space, null, EMPTY_STATE, '#6ea8fe', THEME, false);
  assert.equal(call(row, 'opacity')[1], 0.72);
  assert.ok(call(row, 'border_dashed'));
  assert.equal(call(row, 'border_color')[1], THEME.border);
  const slot = byId(row, `panel-parked-${agent.id}`);
  assert.ok(words(slot).includes('보관됨 · 다시 열기'));
  assert.equal(call(slot, 'text_color')[1], THEME.ansi6);
  assert.equal(byId(row, `panel-stage-${agent.id}-0`), undefined, 'no stage bar on a parked row');
  assert.match(call(row, 'tooltip')[1], /오늘 보관/);

  // The click reopens (never focuses a pane) and stops propagation.
  const clicks = row.calls.filter(c => c[0] === 'on_click');
  assert.equal(clicks.length, 1);
  const cx = stopEvent();
  clicks[0][1](null, cx);
  assert.equal(cx.stopped, 1);
  assert.deepEqual(requests.map(r => r[0]), ['demo-5']);

  // While a request runs the slot says so and another click sends nothing.
  view.reopenBusy['demo-5'] = true;
  const busy = agentRow(view, agent, space, null, EMPTY_STATE, '#6ea8fe', THEME, false);
  assert.ok(words(byId(busy, `panel-parked-${agent.id}`)).includes('다시 여는 중…'));
  busy.calls.find(c => c[0] === 'on_click')[1](null, stopEvent());
  assert.equal(requests.length, 1);

  // Narrow panels and non-reopenable rows read 보관됨; a non-reopenable row has no click.
  const narrow = agentRow({ ...view, panelWidth: 224, reopenBusy: {} }, agent, space, null, EMPTY_STATE, '#6ea8fe', THEME, false);
  assert.ok(words(byId(narrow, `panel-parked-${agent.id}`)).includes('보관됨'));
  const fixed = { ...agent, parked: { ...agent.parked, reopenable: false } };
  const locked = agentRow({ ...view, reopenBusy: {} }, fixed, space, null, EMPTY_STATE, '#6ea8fe', THEME, false);
  const lockedSlot = byId(locked, `panel-parked-${agent.id}`);
  assert.ok(words(lockedSlot).includes('보관됨'));
  assert.equal(call(lockedSlot, 'text_color')[1], THEME.muted);
  assert.equal(locked.calls.filter(c => c[0] === 'on_click').length, 0);

  // A state-only parked row (no reopen id) shows the state without an action.
  const stateOnly = agentRow({ panelWidth: 420 }, { ...agent, parked: undefined, state: 'parked' }, space, null, EMPTY_STATE, '#6ea8fe', THEME, false);
  const stateOnlySlot = byId(stateOnly, `panel-parked-${agent.id}`);
  assert.ok(words(stateOnlySlot).includes('보관됨'));
  assert.ok(!words(stateOnlySlot).includes('보관됨 · 다시 열기'));
  assert.equal(call(stateOnlySlot, 'text_color')[1], THEME.muted);
  assert.equal(stateOnly.calls.filter(c => c[0] === 'on_click').length, 0);

  // A parked coordinator (even with closing.step 4) stays visible in groups.parked.
  const leadParkedSpace = {
    ...space,
    agents: [
      { ...agent, id: 'a-lead-parked', coordinator: true, closing: { step: 4 } },
    ],
  };
  const leadGroups = agentGroups(leadParkedSpace);
  assert.deepEqual(leadGroups.parked.map(a => a.id), ['a-lead-parked']);
  assert.deepEqual(leadGroups.coordinators.map(a => a.id), []);
});

test('the role-view mini bar steps are 8px wide', async () => {
  const { agentRow } = await loadPanelView();
  const clean = cleanPanelFeed(makePanelFixture());
  const space = clean.spaces[0];
  const agent = { ...space.agents[0], id: 'a-clo', role_view: { kind: 'clo', mode: 'learning', state: 'evaluating', short_label: '◈ 평가', label: '◈ 평가 2건', tone: 'teal', steps: { current: 1, total: 3 } } };
  const row = agentRow({ panelWidth: 420 }, agent, space, null, EMPTY_STATE, '#6ea8fe', THEME, false);
  for (let index = 0; index < 3; index++) assert.equal(call(byId(row, `panel-role-step-a-clo-${index}`), 'w')[1], 8);
});

test('parked session status reuses the closed archive glyph without motion', async () => {
  globalThis.__mockupStatus = { div: () => node(), image: value => node('image', value) };
  const source = (await readFile(new URL('../mods/sixfold-desk/session-status.js', import.meta.url), 'utf8'))
    .replace("import {div,image} from 'gpui-kit';", 'const {div,image}=globalThis.__mockupStatus;')
    .replace("'./collab-flow.js'", JSON.stringify(new URL('../mods/sixfold-desk/collab-flow.js', import.meta.url).href));
  const { SESSION_STATES, sessionDisplay, sessionStatusAsset } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}#mockup`);
  assert.deepEqual(SESSION_STATES.parked, { label: '보관됨', shape: 'box', animated: false, asset: 'closed' });
  assert.equal(sessionDisplay({ state: 'parked' }).label, '보관됨');
  assert.match(sessionStatusAsset({ state: 'parked' }, THEME).path, /status\/closed-12-.*\.png$/);
});

async function loadModule(file, runtime, rewrite = s => s) {
  globalThis.__mockupRuntime = runtime;
  let source = (await readFile(new URL(`../mods/sixfold-desk/${file}`, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
  source = source.replace(/^import \{(.*)\} from '(?:gpui-kit|gpui-base|herdr)';$/gm, (_m, names) => `const {${names}} = globalThis.__mockupRuntime;`);
  source = rewrite(source);
  return import(`data:text/javascript;base64,${Buffer.from(source + `\n// ${++serial}`).toString('base64')}`);
}

test('activateBadge and launchBadge pick and open the window badge first', async () => {
  const overlays = [], runs = [];
  const mod = await loadModule('badges.js', { div: () => node(), h_flex: () => node('row'), appHome: () => '/demo', openOverlay: o => overlays.push(o), run: (n, a) => runs.push([n, a]), shared: () => null },
    s => s.replace(/^import .* from '.\/panel-io.js';$/m, 'const subscribeJsonFile=()=>()=>{};'));
  const command = { id: 'c', text: 'c', command: { name: 'demo.run', args: { a: 1 } } };
  const popup = { id: 'p', text: 'p', open: { mod: 'demo', kind: 'popup' } };
  const window = { id: 'w', text: 'w', open: { mod: 'demo', kind: 'window' } };
  assert.equal(mod.launchBadge([command, popup, window]), window);
  assert.equal(mod.launchBadge([command, popup]), command);
  assert.equal(mod.launchBadge([{ id: 'x', text: 'x' }]), null);
  mod.activateBadge(window); mod.activateBadge(command); mod.activateBadge(null);
  assert.deepEqual(overlays.map(o => [o.mod, o.kind]), [['demo', 'window']]);
  assert.deepEqual(runs, [['demo.run', { a: 1 }]]);
});

const bridge = { python: 'python3', script: '/demo/bridge/provider.py', args: ['--local'] };
function bridgeRuntime({ accept = true } = {}) {
  const files = new Map([['/demo/data/sixfold/bridge.json', JSON.stringify(bridge)]]);
  const calls = [];
  const snapshot = path => { const raw = files.get(path); if (raw === undefined) return { status: 'missing' }; try { return { status: 'ready', value: JSON.parse(raw) }; } catch { return { status: 'invalid' }; } };
  const host = {
    div: () => node(), View: class {}, h_flex: () => node('row'), v_flex: () => node('column'), InputState: undefined, Input: undefined,
    appHome: () => '/demo', shared: () => null, setShared() {}, openOverlay() {}, closeOverlay() {}, props: () => ({}), panes: () => [], spaces: () => [], focused: () => null, run() {},
    subscribeJsonFile: () => () => {}, readJsonSnapshot: async path => snapshot(path),
    writeTextFile: async (path, value, expected) => { calls.push(['write', path, expected]); if ((files.get(path) ?? null) !== expected) throw Error('File changed'); files.set(path, value); },
    exec: async (program, args) => {
      calls.push(['exec', program, args]);
      const request = JSON.parse(files.get(args.at(-1)));
      return { code: 0, stdout: JSON.stringify({ schema: 1, id: request.id, status: accept ? 'accepted' : 'stale' }) };
    },
  };
  return { files, calls, host };
}
const loadAsks = host => loadModule('asks.js', host, s => s
  .replace(/^import \{([^}]*)\} from '.\/panel-io.js';$/m, 'const {subscribeJsonFile,readJsonSnapshot}=globalThis.__mockupRuntime;')
  .replace("from './ask-model.js'", `from ${JSON.stringify(new URL('../mods/sixfold-desk/ask-model.js', import.meta.url).href)}`));
function context() {
  const tasks = [];
  const cx = { notifications: 0, notify() { this.notifications++; }, spawn(fn) { const p = fn(cx); tasks.push(p); return p; }, tasks };
  return cx;
}

test('sendReopenAction writes one reopen request and runs the configured bridge', async () => {
  const { files, calls, host } = bridgeRuntime();
  const mod = await loadAsks(host), cx = context(), view = { askBridge: bridge };
  assert.equal(mod.sendReopenAction(view, 'demo-5', cx), true);
  assert.equal(view.reopenBusy['demo-5'], true);
  assert.equal(mod.sendReopenAction(view, 'demo-5', cx), false, 'one request per id at a time');
  await Promise.all(cx.tasks);
  assert.equal(view.reopenBusy['demo-5'], undefined);
  assert.deepEqual(view.reopenErrors, {});
  const [write, exec] = calls;
  assert.equal(write[0], 'write');
  assert.match(write[1], /^\/demo\/data\/sixfold\/bridge-actions\/[A-Za-z0-9-]+\.json$/);
  assert.equal(write[2], null, 'created, never overwritten');
  const request = JSON.parse(files.get(write[1]));
  assert.deepEqual(Object.keys(request).sort(), ['action', 'createdAt', 'id', 'reopenId', 'schema']);
  assert.deepEqual([request.schema, request.action, request.reopenId], [1, 'reopen', 'demo-5']);
  assert.ok(write[1].endsWith(`/${request.id}.json`));
  assert.deepEqual(exec, ['exec', 'python3', ['/demo/bridge/provider.py', '--local', write[1]]]);
  assert.ok(cx.notifications >= 2);
});

test('sendReopenAction refuses bad ids and a missing bridge, and records a rejected receipt', async () => {
  const { calls, host } = bridgeRuntime({ accept: false });
  const mod = await loadAsks(host), cx = context();
  assert.equal(mod.sendReopenAction({ askBridge: bridge }, '../escape', cx), false);
  assert.equal(mod.sendReopenAction({ askBridge: bridge }, '', cx), false);
  assert.equal(mod.sendReopenAction({}, 'demo-5', cx), false);
  assert.deepEqual(calls, []);
  const view = {};
  assert.equal(mod.sendReopenAction(view, 'demo-6', cx, bridge), true, 'an explicit bridge works for a panel view');
  await Promise.all(cx.tasks);
  assert.equal(view.reopenBusy['demo-6'], undefined);
  assert.equal(typeof view.reopenErrors['demo-6'], 'string');
});
