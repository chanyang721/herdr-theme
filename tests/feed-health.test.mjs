import test from 'node:test';
import assert from 'node:assert/strict';
import {loadSidebar} from './live-sidebar-loader.mjs';

// The real sidebar (main.js) with a fake host: its feed health poll must run only while shown,
// drain deliveries whose wake was lost, verify the task feed, and do nothing once closed.
let loads=0;
async function sidebar(){
  const state={visible:true,verifies:[]};
  const timers=[],commands=[];let waiting=null;
  const cx={notify(){},spawn(task){return task(cx);},
    timer:{every(ms,callback,options){const timer={ms,callback,options,cancelled:false,cancel(){this.cancelled=true;},is_done(){return this.cancelled;}};timers.push(timer);return timer;},
      after(){return {cancel(){}};}}};
  const runtime={
    messageEvents:()=>[],props:()=>({role:'sidebar'}),appHome:()=>`/feed-health-${loads}`,
    window:()=>({active:false,visible:state.visible}),terminals:()=>[],
    readTextFile:async()=>null,
    subscribeJsonFile:(_context,path)=>{const stop=()=>{};if(path.endsWith('/task-feed.json'))stop.verify=owner=>{state.verifies.push(owner);return true;};return stop;},
    readJsonSnapshot:async()=>({status:'missing',hash:null}),
    run:()=>{commands.push('file-feed-changed');},   // posted, never consumed: a lost wake
    nextCommand:()=>new Promise(resolve=>{waiting=resolve;}),
    focused:()=>null,panes:()=>[],agents:()=>[],spaces:()=>[],shared:()=>undefined,setShared(){},
  };
  const {default:Sidebar}=await loadSidebar(runtime,`feed-health-${++loads}`);
  const view=new Sidebar();view.init({},cx);
  const poll=timers.find(timer=>timer.ms===5000&&!timer.options);
  assert.ok(poll,'one 5 s feed health timer');
  return {state,view,cx,poll,receiver:runtime.fileDelivery(cx),tick:async()=>{poll.callback(cx);await new Promise(resolve=>setImmediate(resolve));},done(){delete globalThis.__sixfoldTest;}};
}

test('the feed health poll drains a lost wake and verifies the task feed only while shown, and stops on close',async()=>{
  const s=await sidebar(),realNow=Date.now;let clock=realNow();Date.now=()=>clock;
  try{
    const values=[],deliver=value=>values.push(value);
    s.receiver.enqueue(deliver,'feed');
    await s.tick();
    assert.equal(s.state.verifies.length,1,'the first visible tick verifies at once');
    assert.equal(s.state.verifies[0],s.cx,'in this copy\'s own timer context');
    assert.deepEqual(values,[],'a fresh queue is left to its wake');
    clock+=5000;await s.tick();
    assert.deepEqual(values,['feed'],'after 5 s the queue is drained here');
    assert.equal(s.state.verifies.length,1,'the next verify waits 30 s');
    clock+=30000;await s.tick();assert.equal(s.state.verifies.length,2);
    // Hidden: no verify, no drain.
    s.state.visible=false;s.view.sidebarVisible=false;
    s.receiver.enqueue(deliver,'hidden');clock+=60000;await s.tick();
    assert.equal(s.state.verifies.length,2);assert.deepEqual(values,['feed']);
    s.state.visible=true;s.view.sidebarVisible=true;
    s.view.close();
    assert.equal(s.poll.cancelled,true,'close cancels the feed health timer');
    clock+=60000;await s.tick();
    assert.equal(s.state.verifies.length,2,'a late host tick after close does nothing');
    assert.deepEqual(values,['feed']);
  }finally{Date.now=realNow;s.done();}
});
