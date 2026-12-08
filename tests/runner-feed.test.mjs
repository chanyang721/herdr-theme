import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

let loadSeq = 0;
async function loadRunnerFeed(overrides = {}) {
  const mk = kind => {
    const node = { kind, idVal: null, items: [] };
    const p = new Proxy(node, {
      get(target, prop) {
        if (prop === 'kind' || prop === 'idVal' || prop === 'items') return target[prop];
        if (prop === 'id') return v => { target.idVal = v; return p; };
        if (prop === 'child') return c => { if (c != null) target.items.push(c); return p; };
        if (prop === 'children') return arr => { for (const c of (arr || [])) if (c != null) target.items.push(c); return p; };
        if (prop === 'when') return (cond, fn) => cond ? fn(p) : p;
        return () => p;
      },
    });
    return p;
  };
  globalThis.__runnerFeedTest = {
    div: () => mk('div'),
    h_flex: () => mk('h_flex'),
    v_flex: () => mk('v_flex'),
    appHome: () => '/tmp/fake-herdr',
    exec: () => {},
    subscribeJsonFile: (_cx, _path, _onChange) => () => {},
    ...overrides,
  };
  let src = await readFile(new URL('../mods/sixfold-desk/runner-feed.js', import.meta.url), 'utf8');
  src = src
    .replace(/import \{[^}]*\} from 'gpui-kit';/, 'const { div } = globalThis.__runnerFeedTest;')
    .replace(/import \{[^}]*\} from 'gpui-base';/, 'const { h_flex, v_flex } = globalThis.__runnerFeedTest;')
    .replace(/import \{[^}]*\} from 'herdr';/, 'const { appHome, exec } = globalThis.__runnerFeedTest;')
    .replace(/import \{[^}]*\} from '\.\/panel-io\.js';/, 'const { subscribeJsonFile } = globalThis.__runnerFeedTest;');
  return import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}#load=${++loadSeq}`);
}

test('runner-feed renders nothing when runs list is empty and renders section for active runs', async () => {
  const { runnerSection } = await loadRunnerFeed();
  const theme = { dim: '#888', muted: '#999', foreground: '#eee', surface: '#111', border: '#222', hover: '#333', working: '#4af', done: '#4f4', blocked: '#f44', accent: '#fa0' };
  assert.equal(runnerSection([], theme, 'ko'), null);
  const view = runnerSection([{ run_id: 'r1', repo: 'pmo', status: 'running', task: 'Fix query' }], theme, 'ko');
  assert.ok(view);
  assert.equal(view.idVal, 'sf-runner-v2');
  delete globalThis.__runnerFeedTest;
});

test('runner-feed subscribes inside appHome data/sixfold/runner-v2.json', async () => {
  const seen = [];
  const { watchRunnerFeed } = await loadRunnerFeed({
    subscribeJsonFile: (_cx, path, _opts) => { seen.push(path); return () => {}; },
  });
  const view = { fileSubscriptions: [] };
  watchRunnerFeed(view, {});
  assert.equal(seen.length, 1);
  assert.equal(seen[0], '/tmp/fake-herdr/data/sixfold/runner-v2.json');
  delete globalThis.__runnerFeedTest;
});

test('sixfold-desk main.js defaults slimV2 on when setting is unset', async () => {
  const src = await readFile(new URL('../mods/sixfold-desk/main.js', import.meta.url), 'utf8');
  assert.match(src, /const isSlimV2\s*=/);
  assert.match(src, /watchRunnerFeed\(this,cx\)/);
});
