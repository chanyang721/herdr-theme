import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const read=name=>readFileSync(new URL(`../.github/workflows/${name}`,import.meta.url),'utf8').replace(/\r\n/g,'\n');
const checks=read('tests.yml');
const notify=read('notify-release.yml');
const rust=checks.slice(checks.indexOf('\n  rust:'),checks.indexOf('\n  python:'));
const steps=rust.split(/\n(?= {6}- )/).slice(1);
const step=text=>{
  const found=steps.filter(body=>body.includes(text));
  assert.equal(found.length,1,`one step with ${text}`);
  return found[0];
};
const cachePaths=body=>body.match(/ {10}path: \|\n((?: {12}.+(?:\n|$))+)/)[1].trim().split(/\n\s*/);

test('checks run on main pushes and on pull requests, once per change',()=>{
  assert.match(checks,/\non:\n {2}push:\n {4}branches: \[main\]\n {2}pull_request:\n\n/);
});

test('the full matrix, every check and the required contexts stay',()=>{
  assert.match(checks,/os: \[ubuntu-latest, windows-latest\]\n/);
  assert.match(rust,/os: \[ubuntu-latest, windows-latest, macos-15, macos-15-intel\]\n/);
  for(const command of ['npm test','node --check mods/sixfold-desk/main.js','node --check mods/sixfold-new-space/main.js'])
    assert.ok(checks.includes(`- run: ${command}\n`),command);
  for(const command of ['cargo fmt ','cargo test ','cargo build ','node --test voice/tests/native-install.test.mjs',
    'node scripts/check-native.mjs','node scripts/package-native.mjs','actions/upload-artifact@'])step(command);
  for(const job of ['python','workflow-windows'])
    assert.match(checks,new RegExp(`\\n  ${job}:\\n    if: always\\(\\)\\n    needs: rust\\n`));
});

test('builds use at most two jobs and native tests stay serialized',()=>{
  assert.match(rust,/CARGO_BUILD_JOBS: '2'/);
  assert.deepEqual(rust.match(/--jobs \d+/g),['--jobs 2','--jobs 2']);
  assert.match(step('cargo test '),/-- --test-threads=1$/);
});

test('the dependency cache is keyed by platform, toolchain and manifests without fallback',()=>{
  const key=step('actions/cache/restore@').match(/ key: (.+)/)[1];
  for(const part of ['matrix.os','steps.image.outputs.os','runner.arch','steps.toolchain.outputs.cachekey',
    "hashFiles('rust/Cargo.lock', 'rust/Cargo.toml')"])assert.ok(key.includes(`\${{ ${part} }}`),part);
  assert.doesNotMatch(checks,/restore-keys/);
  assert.match(step('actions/cache/save@'),/key: \$\{\{ steps\.cache\.outputs\.cache-primary-key \}\}/);
});

test('the cache holds dependencies only and is written by main alone',()=>{
  const save=step('actions/cache/save@'),clean=step('cargo clean ');
  const paths=cachePaths(save);
  assert.deepEqual(paths,cachePaths(step('actions/cache/restore@')));
  for(const path of paths)
    assert.match(path,/^(~\/\.cargo\/registry\/(index|cache)|rust\/target\/(debug|release)\/(\.fingerprint|build|deps))$/);
  const guard=/ if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/main' && steps\.cache\.outputs\.cache-hit != 'true'\n/;
  assert.match(save,guard);
  assert.match(clean,guard);
  // Both profiles drop the local crate, after packaging and right before the save.
  assert.match(clean,/-p herdr-theme\n.*-p herdr-theme --release$/);
  assert.equal(steps.indexOf(save),steps.indexOf(clean)+1);
  assert.ok(steps.indexOf(clean)>steps.indexOf(step('actions/upload-artifact@')));
});

test('release notification needs a successful main push from this repository',()=>{
  const condition=notify.match(/\n {4}if: >-\n((?: {6}.+\n)+)/)[1].trim().split(/\s*&&\s*/);
  assert.deepEqual(condition,[
    "github.event.workflow_run.conclusion == 'success'",
    "github.event.workflow_run.event == 'push'",
    "github.event.workflow_run.head_branch == 'main'",
    'github.event.workflow_run.head_repository.full_name == github.repository',
  ]);
});

// `bash` on Windows may resolve to WSL, and this step only runs on Linux.
test('a missing token is reported in the summary and a present one is never printed',{skip:process.platform==='win32'},()=>{
  const script=notify.match(/ {8}run: \|\n((?: {10}.*(?:\n|$))+)/)[1].replace(/^ {10}/gm,'');
  const run=token=>{
    const dir=mkdtempSync(join(tmpdir(),'ci-policy-'));
    try{
      const summary=join(dir,'summary.md');
      const result=spawnSync('bash',['-e','-c',`curl(){ echo dispatched; }\n: > "$GITHUB_STEP_SUMMARY"\n${script}`],{
        encoding:'utf8',env:{PATH:process.env.PATH,GITHUB_STEP_SUMMARY:summary,TOKEN:token,SHA:'abc123',CI_RUN_ID:'1'}});
      assert.equal(result.status,0,result.stderr);
      return {output:result.stdout+result.stderr,summary:readFileSync(summary,'utf8')};
    }finally{rmSync(dir,{recursive:true,force:true});}
  };
  const missing=run('');
  assert.match(missing.output,/^::warning /);
  assert.doesNotMatch(missing.output,/dispatched/);
  assert.match(missing.summary,/`RELEASE_DISPATCH_TOKEN` secret is not set.*`abc123`/);
  const present=run('placeholder-value');
  assert.match(present.output,/dispatched/);
  assert.doesNotMatch(present.output+present.summary,/placeholder-value/);
});
