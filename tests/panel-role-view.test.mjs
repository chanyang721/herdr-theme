import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {cleanPanelFeed, agentWaitLabel, panelEventStates} from '../mods/sixfold-desk/panel-model.js';
import {makePanelFixture} from './panel-fixtures.mjs';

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

let serial = 0;
async function loadPanelView() {
  const store = new Map([['sixfold.motion', false]]);
  const path = (steps = []) => new Proxy({}, { get: (_t, key) => key === 'build' ? () => steps : (...args) => { steps.push([key, ...args]); return path(steps); } });
  globalThis.__panelView = {
    div: () => node(), svg: value => node('svg', value), image: value => node('image', value),
    h_flex: () => node('row'), v_flex: () => node('column'), PathBuilder: { stroke: () => path() },
    spaces: () => [], panes: () => [], settings: () => ({ zoom: 1 }),
    shared: key => store.get(key), setShared: (k, v) => store.set(k, v), run: () => {},
  };
  globalThis.window = { paint_path: (...args) => node('path', args[0]) };
  let source = await readFile(new URL('../mods/sixfold-desk/panel-view.js', import.meta.url), 'utf8');
  source = source.replace(/import \{([^}]+)\} from '(?:gpui-kit|gpui-base|herdr)';/g, 'const {$1}=globalThis.__panelView;');
  for (const name of ['panel-model', 'collab-flow', 'panel-host', 'motion']) {
    source = source.replace(`'./${name}.js'`, JSON.stringify(new URL(`../mods/sixfold-desk/${name}.js`, import.meta.url).href));
  }
  const details = (await readFile(new URL('../mods/sixfold-desk/task-row-details.js', import.meta.url), 'utf8'))
    .replace(/import \{([^}]+)\} from 'gpui-kit';/, 'const {$1}=globalThis.__panelView;');
  source = source.replace("'./task-row-details.js'", JSON.stringify(`data:text/javascript;base64,${Buffer.from(details).toString('base64')}#${serial}`));
  const pixel = (await readFile(new URL('../mods/sixfold-desk/pixel.js', import.meta.url), 'utf8'))
    .replace(/import \{([^}]+)\} from 'gpui-kit';/, 'const {$1}=globalThis.__panelView;');
  source = source.replace("'./pixel.js'", JSON.stringify(`data:text/javascript;base64,${Buffer.from(pixel).toString('base64')}#${serial}`));
  const status = (await readFile(new URL('../mods/sixfold-desk/session-status.js', import.meta.url), 'utf8'))
    .replace(/import \{([^}]+)\} from 'gpui-kit';/, 'const {$1}=globalThis.__panelView;')
    .replace("'./collab-flow.js'", JSON.stringify(new URL('../mods/sixfold-desk/collab-flow.js', import.meta.url).href));
  source = source.replace("'./session-status.js'", JSON.stringify(`data:text/javascript;base64,${Buffer.from(status).toString('base64')}#${serial}`));
  return import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}#${serial++}`);
}

test('role_view schema and sanitization accept valid CEO/CoS/CLO entries and drop malformed ones', async () => {
  const schema = JSON.parse(await readFile(new URL('../schemas/herdr/panel-feed.schema.json', import.meta.url), 'utf8'));
  assert.equal(schema.$defs.agent.properties.role_view.$ref, '#/$defs/role_view');
  assert.equal(schema.$defs.role_view.additionalProperties, false);

  const validPayloads = [
    { kind: 'ceo', mode: 'resident', state: 'decision_wait', short_label: '! 결정 2', label: '! 결정 대기 2건', tone: 'warn', detail: '상주 CEO · 결정 대기 2' },
    { kind: 'cos', mode: 'resident', state: 'review_queue', short_label: '◎ 검수 1', label: '◎ 검수 조율 1건', tone: 'review' },
    { kind: 'clo', mode: 'learning', state: 'consolidating', short_label: '◈ 통합 4', label: '◈ 통합 4건', tone: 'teal', steps: { current: 2, total: 3, labels: ['평가', '통합', '비준'] } },
    { kind: 'clo', mode: 'learning', state: 'family_wait', short_label: '◈ Codex?', label: '◈ Codex 대기', tone: 'warn', needed_family: 'codex' },
    { kind: 'ceo', mode: 'resident', state: 'idle', short_label: '😀'.repeat(24), label: '○ 상주 · 대기', tone: 'muted' },
  ];
  for (const rv of validPayloads) {
    const feed = makePanelFixture();
    feed.spaces[0].agents[0].role_view = rv;
    const cleaned = cleanPanelFeed(feed);
    assert.deepEqual(cleaned.spaces[0].agents[0].role_view, rv);
  }

  const invalidPayloads = [
    null,
    {},
    { kind: 'worker', mode: 'resident', state: 'idle', short_label: 'x', label: 'x', tone: 'muted' },
    { kind: 'ceo', mode: 'resident', state: 'idle', short_label: 'x', label: 'x', tone: 'muted', extra: 'no' },
    { kind: 'ceo', mode: 'resident', state: 'idle', short_label: ' x ', label: 'x', tone: 'muted' },
    { kind: 'ceo', mode: 'resident', state: 'idle', short_label: '\ufeffx', label: 'x', tone: 'muted' },
    { kind: 'ceo', mode: 'resident', state: 'idle', short_label: '\u0085x', label: 'x', tone: 'muted' },
    { kind: 'ceo', mode: 'resident', state: 'idle', short_label: '😀'.repeat(25), label: 'x', tone: 'muted' },
    { kind: 'ceo', mode: 'resident', state: 'idle', short_label: 'x', label: 'x', tone: 'muted', detail: '' },
    { kind: 'clo', mode: 'learning', state: 'consolidating', short_label: 'x', label: 'x', tone: 'teal', steps: { current: 4, total: 1 } },
    { kind: 'clo', mode: 'learning', state: 'consolidating', short_label: 'x', label: 'x', tone: 'teal', steps: { current: 4, total: 3 } },
    { kind: 'clo', mode: 'learning', state: 'family_wait', short_label: 'x', label: 'x', tone: 'warn', needed_family: 'bad' },
  ];
  const trimPattern = new RegExp(schema.$defs.role_view.properties.short_label.pattern, 'u');
  const schemaAccepts = rv => {
    if (!rv || typeof rv !== 'object' || Array.isArray(rv)) return false;
    const allowed = new Set(Object.keys(schema.$defs.role_view.properties));
    if (Object.keys(rv).some(k => !allowed.has(k))) return false;
    for (const req of schema.$defs.role_view.required) if (!Object.hasOwn(rv, req)) return false;
    if (!schema.$defs.role_view.properties.kind.enum.includes(rv.kind)) return false;
    if (!schema.$defs.role_view.properties.mode.enum.includes(rv.mode)) return false;
    if (!schema.$defs.role_view.properties.state.enum.includes(rv.state)) return false;
    if (!schema.$defs.role_view.properties.tone.enum.includes(rv.tone)) return false;
    if (typeof rv.short_label !== 'string' || [...rv.short_label].length < 1 || [...rv.short_label].length > 24 || !trimPattern.test(rv.short_label)) return false;
    if (typeof rv.label !== 'string' || [...rv.label].length < 1 || [...rv.label].length > 48 || !trimPattern.test(rv.label)) return false;
    if (Object.hasOwn(rv, 'detail') && (typeof rv.detail !== 'string' || [...rv.detail].length < 1 || [...rv.detail].length > 160 || !trimPattern.test(rv.detail))) return false;
    if (Object.hasOwn(rv, 'needed_family') && !schema.$defs.role_view.properties.needed_family.enum.includes(rv.needed_family)) return false;
    if (Object.hasOwn(rv, 'steps')) {
      const s = rv.steps;
      if (!s || typeof s !== 'object' || !Number.isInteger(s.current) || !Number.isInteger(s.total)) return false;
      if (s.total < 1 || s.total > 4 || s.current < 0 || s.current > s.total) return false;
    }
    return true;
  };
  for (const rv of validPayloads) assert.equal(schemaAccepts(rv), true, JSON.stringify(rv));
  for (const rv of invalidPayloads) {
    assert.equal(schemaAccepts(rv), false, JSON.stringify(rv));
    const feed = makePanelFixture();
    feed.spaces[0].agents[0].role_view = rv;
    const cleaned = cleanPanelFeed(feed);
    assert.equal(Object.hasOwn(cleaned.spaces[0].agents[0], 'role_view'), false, JSON.stringify(rv));
  }
});

test('resident role_view suppresses close-gate wait labels, emits role labels on change, and emits 닫힘 on unclosed termination', () => {
  const feed = makePanelFixture();
  const ceo = feed.spaces[0].agents[0];
  ceo.status = 'idle';
  ceo.stage = 2;
  ceo.wait_kind = 'status';
  ceo.role_view = { kind: 'ceo', mode: 'resident', state: 'idle', short_label: '○ 상주', label: '○ 상주 · 대기', tone: 'muted' };
  const cleaned1 = cleanPanelFeed(feed);
  assert.equal(agentWaitLabel(cleaned1.spaces[0].agents[0]), null);

  const s1 = panelEventStates(cleaned1, 1000, { motion: true });
  const feed2 = makePanelFixture();
  feed2.spaces[0].agents[0].stage = 2;
  feed2.spaces[0].agents[0].role_view = { kind: 'ceo', mode: 'resident', state: 'judgment_wait', short_label: '◆ 판정 1', label: '◆ 판정 대기 1건', tone: 'accent' };
  const cleaned2 = cleanPanelFeed(feed2);
  const s2 = panelEventStates(cleaned2, 2000, { previous: s1, motion: true });
  assert.equal(s2.tags.get(ceo.id)?.label, '◆ 판정 대기 1건');

  // Resident terminated via ended proof: state='closed', closing=null, role_view removed, stage=2.
  const feed3 = makePanelFixture();
  feed3.spaces[0].agents[0].stage = 2;
  feed3.spaces[0].agents[0].status = 'idle';
  feed3.spaces[0].agents[0].state = 'closed';
  feed3.spaces[0].agents[0].closing = null;
  const cleaned3 = cleanPanelFeed(feed3);
  const s3 = panelEventStates(cleaned3, 5000, { previous: s2, motion: true });
  assert.equal(s3.tags.get(ceo.id)?.label, '닫힘');
});

test('agentRow renders role_view instead of 4-stage bar, with 3-step CLO mini bar only on wide slots', async () => {
  const { agentRow } = await loadPanelView();
  const feed = makePanelFixture();
  const space = feed.spaces[0];
  const clo = {
    ...space.agents[0],
    id: 'a-clo',
    coordinator: true,
    profession: { id: 'clo', label: 'CLO' },
    title: '학습 루프 (CLO)',
    stage: 2,
    status: 'working',
    role_view: {
      kind: 'clo', mode: 'learning', state: 'consolidating',
      short_label: '◈ 통합 4', label: '◈ 통합 4건', tone: 'teal',
      detail: '학습 루프 (CLO) · 대기 후보 10건',
      steps: { current: 2, total: 3, labels: ['평가', '통합', '비준'] },
    },
  };
  const emptyState = { packets: [], spawning: new Set(), active: [], tags: new Map() };

  // Narrow (<300px, 64px slot): short_label only, NO 4-stage bar, NO 3-step mini bar.
  const narrowRow = agentRow({ panelWidth: 224 }, clo, space, null, emptyState, '#6ea8fe', THEME, false);
  assert.ok(byId(narrowRow, 'panel-role-view-a-clo'));
  assert.equal(byId(narrowRow, 'panel-stage-a-clo-0'), undefined);
  assert.equal(byId(narrowRow, 'panel-role-step-a-clo-0'), undefined);
  assert.ok(words(narrowRow).includes('◈ 통합 4'));

  // Wide (>=300px, 120px slot): full label + 3-step mini bar, still NO 4-stage bar.
  const wideRow = agentRow({ panelWidth: 420 }, clo, space, null, emptyState, '#6ea8fe', THEME, false);
  assert.ok(byId(wideRow, 'panel-role-view-a-clo'));
  assert.equal(byId(wideRow, 'panel-stage-a-clo-0'), undefined);
  assert.ok(byId(wideRow, 'panel-role-step-a-clo-0'));
  assert.ok(byId(wideRow, 'panel-role-step-a-clo-1'));
  assert.ok(byId(wideRow, 'panel-role-step-a-clo-2'));
  assert.equal(byId(wideRow, 'panel-role-step-a-clo-3'), undefined);
  assert.ok(words(wideRow).includes('◈ 통합 4건'));

  // Ordinary worker without role_view still draws the 4-stage bar.
  const worker = { ...space.agents[0], id: 'a-worker', stage: 2, status: 'working' };
  const workerRow = agentRow({ panelWidth: 420 }, worker, space, null, emptyState, '#6ea8fe', THEME, false);
  assert.ok(byId(workerRow, 'panel-stage-a-worker-0'));
  assert.ok(byId(workerRow, 'panel-stage-a-worker-3'));
  assert.equal(byId(workerRow, 'panel-role-view-a-worker'), undefined);
});
