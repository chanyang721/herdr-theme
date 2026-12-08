import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('sixfold-desk main.js defaults slimV2 on without runner-feed section', async () => {
  const src = await readFile(new URL('../mods/sixfold-desk/main.js', import.meta.url), 'utf8');
  assert.match(src, /const isSlimV2\s*=/);
  assert.doesNotMatch(src, /runner-feed\.js/);
});
