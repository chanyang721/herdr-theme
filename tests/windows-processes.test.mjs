import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
function* sources(directory, suffix) {
  for (const entry of readdirSync(directory, {withFileTypes:true})) {
    const path = join(directory, entry.name);
    if (entry.isDirectory() && !['node_modules', 'target', 'vendor'].includes(entry.name)) {
      yield* sources(path, suffix);
    } else if (entry.isFile() && entry.name.endsWith(suffix)) {
      yield [relative(root, path).replaceAll('\\', '/'), readFileSync(path, 'utf8')];
    }
  }
}

test('all native child constructors use the same Windows console policy', () => {
  const sites = [];
  for (const dir of ['rust/src', 'rust/tests']) {
    for (const [name, text] of sources(join(root, dir), '.rs')) {
      for (const _ of text.matchAll(/\bCommand\s*::\s*new\s*\(/g)) sites.push(name);
      assert.doesNotMatch(text, /CREATE_NEW_CONSOLE|DETACHED_PROCESS/, name);
    }
  }
  assert.deepEqual(sites, ['rust/src/common.rs']);
  const helper = readFileSync(join(root, sites[0]), 'utf8');
  assert.match(helper, /CREATE_NO_WINDOW: u32 = 0x08000000;/);
  assert.match(helper, /creation_flags\(CREATE_NO_WINDOW\)/);
  for (const [name, text] of sources(join(root, 'rust/tests'), '.ps1')) {
    assert.doesNotMatch(text, /Start-Process|CreateNoWindow\s*=\s*\$false/i, name);
    if (text.includes('StartInfo')) assert.match(text, /CreateNoWindow\s*=\s*\$true/i, name);
  }
});

test('Node subprocess calls include a hidden console option', () => {
  for (const dir of ['scripts', 'tests', 'voice/tests']) {
    for (const [name, text] of sources(join(root, dir), '.mjs')) {
      if (!/from\s*['"](?:node:)?child_process['"]/.test(text)) continue;
      const calls = text.match(/\b(?:(?:spawn|execFile)(?:Sync)?|execSync|fork)\s*\(/g) || [];
      const flags = text.match(/\bwindowsHide\s*:\s*true\b/g) || [];
      assert.ok(calls.length && calls.length === flags.length, name);
    }
  }
});
