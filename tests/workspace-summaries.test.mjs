import test from 'node:test';
import assert from 'node:assert/strict';
import {loadSidebar} from './live-sidebar-loader.mjs';

const site='site.local.json',file='workspace-summaries.json';
const enabled={workspace_summaries:true};
const counts={active:2,attention:1,finished:3,unknown:0};
const time='2024-02-29T01:02:03.456Z';
const row=(id='one',fields={})=>({id,work_summary:{state:'ready',actionable:false,counts,updated_at:time,...fields}});
const feed=(...spaces)=>({v:1,spaces});

// Capture the existing name element and retained-card signatures in the live sidebar fixture.
let sequence=0;
async function sidebar(t,slimV2){
  const callbacks=new Map(),opened=[],timers=[],store=new Map(),nodes=new Map(),keys=new Map();
  const spaces=['one','two'].map(id=>({id,name:'Demo',machine:null,tabs:[]}));
  let redraws=0;
  function element(){
    const data={text:[]};
    const proxy=new Proxy(data,{get:(_,key)=>(...args)=>{
      if(key==='when'&&args[0])args[1](proxy);
      if(key==='id')nodes.set(args[0],data);
      if(key==='tooltip')data.tip=args[0];
      if(key==='child'&&typeof args[0]==='string')data.text.push(args[0]);
      return proxy;
    }});
    return proxy;
  }
  const cx={notify(){redraws++;},spawn:fn=>fn(cx),timer:{
    every(ms){timers.push(ms);return {cancel(){}};},after(){return {cancel(){}};},
  }};
  const runtime={
    appHome:()=>'.',props:()=>({role:'sidebar'}),settings:()=>({slimV2,zoom:1}),
    theme:()=>({background:'#111111'}),window:()=>({visible:true}),nextCommand:()=>new Promise(()=>{}),
    agents:()=>[],panes:()=>[],terminals:()=>[],spaces:()=>spaces,focused:()=>null,setAgentOrder(){},
    shared:key=>store.get(key),setShared:(key,value)=>store.set(key,value),
    subscribeJsonFile(context,path,callback){
      assert.equal(context,cx);
      const name=path.split('/').at(-1);
      if(name===file)assert.equal(path,`./data/sixfold/${file}`);
      opened.push(name);callbacks.set(name,callback);
      return ()=>{assert.ok(callbacks.delete(name));};
    },
  };
  const {default:Desk}=await loadSidebar(runtime,`summaries-${++sequence}`);
  const view=new Desk();
  const ui=['div','svg','image','h_flex','v_flex'];
  for(const name of ui)globalThis[name]=element;
  t.after(()=>{view.close();for(const name of ui)delete globalThis[name];delete globalThis.__sixfoldTest;});
  view.init({},cx);
  view.classicCards.card=(id,key,build)=>{keys.set(id,key);return build();};
  const render=(id='one')=>{
    nodes.clear();view.render(cx);
    return nodes.get(`sf-space-name-${id}`);
  };
  return {view,render,spaces,store,callbacks,opened,timers,keys,nodes,redraws:()=>redraws,
    send:(name,value,status='ready')=>callbacks.get(name)({status,value})};
}

for(const slim of [true,false])test(`${slim?'slim':'classic'} watches only while opted in and changes only the local name tooltip`,async t=>{
  const s=await sidebar(t,slim);
  const {send,render,opened,callbacks,view}=s;
  const original={text:['Demo'],tip:'Demo'};
  const baseline=[...opened],timers=[...s.timers];
  assert.equal(opened.includes(file),false);
  assert.equal(opened.includes('task-feed.json'),!slim);
  for(const flag of [undefined,false,1,'true'])send(site,{workspace_summaries:flag});
  assert.deepEqual(opened,baseline);
  assert.deepEqual(render(),original);
  const initialKeys=new Map(s.keys),layout=new Map(s.nodes);
  const empty=s.redraws();
  send(site,enabled);send(site,enabled);
  assert.deepEqual(opened,[...baseline,file]);
  assert.deepEqual(s.timers,timers);
  assert.deepEqual(render(),original);
  assert.equal(s.redraws(),empty);
  const unused='untrusted text';
  send(file,feed({...row('one',{extra:unused,counts:{...counts,extra:unused}}),name:unused},row('Demo')));
  assert.equal(s.redraws(),empty+1);
  const ko=`Demo\n기록된 스냅샷 · ${time} · 진행 중 2 · 확인 필요 1 · 완료 3 · 상태 미상 0`;
  assert.deepEqual(render(),{text:['Demo'],tip:ko});
  layout.get('sf-space-name-one').tip=ko;
  assert.deepEqual(s.nodes,layout);
  assert.notEqual(s.keys.get('one'),initialKeys.get('one'));
  assert.equal(s.keys.get('two'),initialKeys.get('two'));
  assert.deepEqual(render('two'),original,'no matching by name');
  assert.ok(!JSON.stringify(view.sidebarFiles).includes(unused)&&!view.messageSnapshot.includes(unused));
  assert.equal(view.panelTrackingActive,false);
  const before=s.redraws();
  send(file,feed(row('Demo'),row()));
  assert.equal(s.redraws(),before,'reordering and unused fields do not redraw');
  send(file,feed(row('Demo'),row('one',{counts:{...counts,active:4}})));
  assert.equal(s.redraws(),before+1);
  assert.match(render().tip,/진행 중 4/);
  send(file,feed(row()));
  s.store.set('sixfold.language','en');
  assert.equal(render().tip,`Demo\nRecorded snapshot · ${time} · Active 2 · Attention 1 · Finished 3 · Unknown 0`);
  send(file,feed(row('one',{updated_at:null})));
  assert.match(render().tip,/Recorded snapshot · Time unknown/);
  s.spaces[0].machine='remote';
  s.store.set('sixfold.computing.selected','remote:remote');
  assert.deepEqual(render(),original,'even an equal remote ID is not local');
  s.spaces[0].machine=null;
  s.store.delete('sixfold.computing.selected');

  for(const status of ['invalid','missing']){
    send(file,feed(row()),status); // The hub may carry the last good value.
    assert.deepEqual(render(),original);
    const cleared=s.redraws();
    send(file,feed(row()),status);
    assert.equal(s.redraws(),cleared);
    send(file,feed(row()));
  }
  for(const [value,status] of [[{},'ready'],[{workspace_summaries:false},'ready'],[enabled,'invalid'],[enabled,'missing']]){
    const old=callbacks.get(file);
    send(site,value,status);
    assert.ok(!callbacks.has(file));
    assert.deepEqual(render(),original);
    send(site,enabled);
    old({status:'ready',value:feed(row())});
    assert.deepEqual(render(),original,'a retired subscription cannot restore old data');
    send(file,feed(row()));
    assert.match(render().tip,/Recorded snapshot/);
  }
  const lateSite=callbacks.get(site),lateFile=callbacks.get(file);
  view.close();
  lateSite({status:'ready',value:enabled});lateFile({status:'ready',value:feed(row())});
  assert.equal(callbacks.size,0);
  assert.equal(view.sidebarFiles.workspaceSummaries,undefined);
});

test('each snapshot replaces the previous one and rejects invalid or ambiguous records',async t=>{
  const {send,view,render}=await sidebar(t,true);
  send(site,enabled);
  const invalid=[
    null,{}, {v:'1',spaces:[row()]},{v:1,spaces:{}},feed(),feed(null),feed(row('two')),
    feed(row(' one')),feed(row('ONE')),feed(row('remote/one')),feed(row(1)),
    feed(row(),row()),feed(row(),{id:'one'},row()),feed({id:'one'},row()),
    ...[{state:'pending'},{actionable:true},{actionable:undefined},{counts:null},
      {counts:{...counts,active:-1}},{counts:{...counts,attention:0.25}},
      {counts:{...counts,finished:'3'}},{counts:{...counts,unknown:undefined}},
      {counts:{...counts,active:Number.MAX_SAFE_INTEGER+1}},
      ...[undefined,0,'','2024-02-29','2023-02-29T00:00:00Z','2024-02-29T24:00:00Z',
        '2024-02-29T00:00:60Z','2024-02-29T00:00:00+00:00',time+'\ntext'].map(updated_at=>({updated_at})),
    ].map(fields=>feed(row('one',fields))),
  ];
  for(const value of invalid){
    send(file,feed(row()));
    assert.match(render().tip,/기록된 스냅샷/);
    send(file,value);
    assert.equal(render().tip,'Demo',JSON.stringify(value));
  }
  send(file,feed(row(),row('two',{updated_at:null}),row()));
  assert.equal(render().tip,'Demo');
  assert.match(render('two').tip,/기록된 스냅샷 · 시각 미상/);
  const full=Array.from({length:63},(_,i)=>row(String(i)));
  send(file,feed(...full,row('one',{updated_at:'2024-01-01T00:00:00Z'})));
  assert.equal(Object.keys(view.sidebarFiles.workspaceSummaries).length,64);
  assert.match(render().tip,/2024-01-01T00:00:00Z/);
  send(file,feed(row(),...full,row()));
  assert.equal(render().tip,'Demo','a duplicate beyond the limit cannot make a match');
  assert.equal(view.sidebarFiles.workspaceSummaries,undefined);
});

test('hidden updates replace or clear the cache without repainting',async t=>{
  const {view,redraws,send,render}=await sidebar(t,false);
  const preferences={hub_space_ids:['two']};
  send(site,Object.freeze({...preferences,...enabled}));
  assert.deepEqual(view.site,preferences);
  view.sidebarVisible=false;
  const before=redraws();
  send(file,feed(row()));
  assert.equal(view.sidebarFiles.workspaceSummaries.one.updated_at,time);
  send(file,feed(row()),'missing');
  assert.equal(redraws(),before);
  view.sidebarVisible=true;
  assert.equal(render().tip,'Demo');
});
