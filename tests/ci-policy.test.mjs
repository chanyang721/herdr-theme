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

// The rust matrix as GitHub expands it here: every include row sets a different
// lane, so it cannot merge into an existing combination and is appended.
const list=key=>rust.match(new RegExp(`\n {8}${key}: \\[(.+)\\]\n`))[1].split(', ');
const included=[...rust.match(/\n {8}include:\n((?: {10}.+\n)+)/)[1].matchAll(/ {10}- os: (.+)\n {12}lane: (.+)\n/g)]
  .map(([,os,lane])=>({os,lane}));
const rows=[...list('os').flatMap(os=>list('lane').map(lane=>({os,lane}))),...included];
const label=({os,lane})=>`${os}/${lane}`;
const runnerOs=os=>os.startsWith('macos')?'macOS':os.startsWith('windows')?'Windows':'Linux';
// Treat workflow text as data. Unknown expressions require an explicit test update.
const evaluate=(expression,{matrix,runner,github,steps})=>{
  switch(expression){
    case 'matrix.os':return matrix.os;
    case 'matrix.lane':return matrix.lane;
    case 'steps.image.outputs.os':return steps.image.outputs.os;
    case 'runner.arch':return runner.arch;
    case 'steps.toolchain.outputs.cachekey':return steps.toolchain.outputs.cachekey;
    case "matrix.lane == 'test' && ', test' || ''":return matrix.lane==='test'?', test':'';
    case "matrix.os != 'macos-15-intel' || matrix.lane == 'test'":
      return matrix.os!=='macos-15-intel'||matrix.lane==='test';
    case "matrix.lane == 'standard'":return matrix.lane==='standard';
    case "runner.os == 'macOS' && matrix.lane == 'standard'":
      return runner.os==='macOS'&&matrix.lane==='standard';
    case "github.event_name == 'push' && github.ref == 'refs/heads/main' && steps.cache.outputs.cache-hit != 'true'":
      return github.event_name==='push'&&github.ref==='refs/heads/main'&&steps.cache.outputs['cache-hit']!=='true';
    default:assert.fail('Unknown workflow expression: '+expression);
  }
};
const context=(row,{event='push',ref='refs/heads/main',hit=''}={})=>({
  matrix:row,runner:{os:runnerOs(row.os),arch:'X64'},github:{event_name:event,ref},
  steps:{cache:{outputs:{'cache-hit':hit}},image:{outputs:{os:'image'}},toolchain:{outputs:{cachekey:'tool'}}},
});
const runs=(body,row,event)=>{
  const condition=body.match(/(?:^| {8})if: (.+)/m);
  return !condition||Boolean(evaluate(condition[1],context(row,event)));
};

test('checks run on main and stage pushes and on pull requests',()=>{
  assert.match(checks,/\non:\n {2}push:\n {4}branches: \[main, stage\]\n {2}pull_request:\n\n/);
});

test('the full matrix, every check and the required contexts stay',()=>{
  assert.match(checks,/os: \[ubuntu-latest, windows-latest\]\n/);
  assert.match(rust,/os: \[ubuntu-latest, windows-latest, macos-15, macos-15-intel\]\n/);
  for(const command of ['npm test','node --check mods/sixfold-desk/main.js','node --check mods/sixfold-new-space/main.js'])
    assert.ok(checks.includes(`- run: ${command}\n`),command);
  for(const command of ['cargo fmt ','cargo test ','cargo build ','node --test voice/tests/native-install.test.mjs',
    'node scripts/check-native.mjs','node scripts/package-native.mjs','actions/upload-artifact@'])step(command);
  for(const job of ['python','workflow-windows'])
    assert.ok(checks.includes(`\n  ${job}:\n    if: always()\n    needs: rust\n    runs-on: ubuntu-latest\n`+
      '    timeout-minutes: 5\n    steps:\n      - run: test "$RESULT" = success\n        env:\n'+
      '          RESULT: ${{ needs.rust.result }}\n'),job);
});

test('Intel alone gains one test lane and no failure or permission is loosened',()=>{
  assert.deepEqual(list('lane'),['standard']);
  assert.deepEqual(included,[{os:'macos-15-intel',lane:'test'}]);
  assert.equal(rust.match(/\n {8}include:\n((?: {10}.+\n)+)/)[1],'          - os: macos-15-intel\n            lane: test\n');
  assert.doesNotMatch(rust,/\n {8}exclude:/);
  assert.match(rust,/\n {6}fail-fast: false\n/);
  assert.match(rust,/\n {4}runs-on: \$\{\{ matrix\.os \}\}\n/);
  assert.doesNotMatch(rust,/\n {4}(if|needs):/);
  assert.doesNotMatch(checks,/continue-on-error|secrets\./);
  assert.deepEqual(checks.match(/^ *permissions:.*(\n {2}.+)*/gm),['permissions:\n  contents: read']);
});

test('job names keep every rust (OS) context and name the test lane apart',()=>{
  const name=rust.match(/\n {4}name: (.+)\n/)[1];
  assert.deepEqual(rows.map(row=>name.replace(/\$\{\{ (.+?) \}\}/g,(_,expression)=>evaluate(expression,context(row)))),[
    'rust (ubuntu-latest)','rust (windows-latest)','rust (macos-15)','rust (macos-15-intel)','rust (macos-15-intel, test)',
  ]);
});

test('each lane runs exactly its own checks, and only Intel splits them',()=>{
  const setup=['actions/checkout@','dtolnay/rust-toolchain@','actions/setup-node@','cargo fmt ',
    'name: Identify the runner image','actions/cache/restore@'];
  const tests=['cargo test '];
  const release=['cargo build ','node scripts/check-native.mjs','node scripts/package-native.mjs','actions/upload-artifact@'];
  const voice='node --test voice/tests/native-install.test.mjs';
  const save=['cargo clean ','actions/cache/save@'];
  const all=[...setup,...tests,release[0],voice,...release.slice(1),...save];
  assert.equal(steps.length,all.length);
  all.forEach((text,index)=>assert.equal(steps.indexOf(step(text)),index,text));
  const expected={
    'ubuntu-latest/standard':all.filter(text=>text!==voice),
    'windows-latest/standard':all.filter(text=>text!==voice),
    'macos-15/standard':all,
    'macos-15-intel/standard':all.filter(text=>!tests.includes(text)),
    'macos-15-intel/test':[...setup,...tests,...save],
  };
  assert.deepEqual(rows.map(label),Object.keys(expected));
  for(const row of rows)
    assert.deepEqual(all.filter(text=>runs(step(text),row)),expected[label(row)],label(row));
});

test('artifact names are unchanged, one per OS, and the test lane uploads nothing',()=>{
  const upload=step('actions/upload-artifact@');
  const name=upload.match(/ {10}name: (.+)/)[1];
  assert.equal(name,'native-executable-${{ matrix.os }}');
  assert.deepEqual(rows.filter(row=>runs(upload,row)).map(row=>name.replace('${{ matrix.os }}',row.os)),
    list('os').map(os=>`native-executable-${os}`));
  assert.equal(checks.split('actions/upload-artifact@').length,2);
});

test('builds use at most two jobs and native tests stay serialized',()=>{
  assert.match(rust,/CARGO_BUILD_JOBS: '2'/);
  assert.deepEqual(rust.match(/--jobs \d+/g),['--jobs 2','--jobs 2']);
  assert.match(step('cargo test '),/-- --test-threads=1$/);
});

test('the dependency cache is keyed by platform, toolchain and manifests without fallback',()=>{
  const key=step('actions/cache/restore@').match(/ key: (.+)/)[1];
  for(const part of ['matrix.os','matrix.lane','steps.image.outputs.os','runner.arch','steps.toolchain.outputs.cachekey',
    "hashFiles('rust/Cargo.lock', 'rust/Cargo.toml')"])assert.ok(key.includes(`\${{ ${part} }}`),part);
  const keys=rows.map(row=>key.replace(/\$\{\{ (.+?) \}\}/g,(_,expression)=>
    expression.startsWith('hashFiles(')?'hash':evaluate(expression,context(row))));
  assert.equal(new Set(keys).size,rows.length);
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
  for(const row of rows)for(const body of [clean,save]){
    assert.ok(runs(body,row),label(row));
    for(const event of [{event:'pull_request'},{ref:'refs/heads/stage'},{ref:'refs/heads/other'},{hit:'true'}])
      assert.ok(!runs(body,row,event),label(row));
  }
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
        windowsHide:true,encoding:'utf8',env:{PATH:process.env.PATH,GITHUB_STEP_SUMMARY:summary,TOKEN:token,SHA:'abc123',CI_RUN_ID:'1'}});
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
