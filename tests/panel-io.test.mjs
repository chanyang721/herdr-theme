import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {filePathKey} from '../mods/sixfold-desk/file-feed.js';
import {touchesCards} from '../mods/sixfold-desk/ask-model.js';
import {subscribeLiveEvents} from '../mods/sixfold-desk/live-events.js';

const tick=()=>new Promise(resolve=>setImmediate(resolve)),nativeParse=JSON.parse;let serial=0;

test('a failed wake scheduling attempt rearms the latest queued delivery on retry',async()=>{
  const f=await fixture(),cx=f.context(),receiver=f.io.fileDelivery(cx),values=[];
  const schedule=cx.timer.after;let fail=true;
  cx.timer.after=(...args)=>{if(fail){fail=false;throw Error('fixture schedule failure');}return schedule(...args);};
  const deliver=value=>values.push(value);
  assert.throws(()=>receiver.enqueue(deliver,'old'),/fixture schedule failure/);
  receiver.enqueue(deliver,'latest');await f.pump();
  assert.deepEqual(values,['latest']);assert.equal(f.commands.length,1);
});

test('delivery acknowledgements wait for the owned flush and explicit removal rejects only the removed callback',async()=>{
  const f=await fixture(),cx=f.context(),receiver=f.io.fileDelivery(cx),values=[];
  const retired=value=>values.push(value),active=value=>values.push(value);
  const cancelled=assert.rejects(receiver.enqueue(retired,'retired',{awaitDelivery:true}),/file_delivery_cancelled/);
  let delivered=false;
  const completed=receiver.enqueue(active,'active',{awaitDelivery:true}).then(()=>{delivered=true;});
  receiver.remove(retired);await cancelled;assert.equal(delivered,false);
  await f.wakeOnly();assert.equal(delivered,false,'posting a native command is not the owned callback delivery');
  receiver.flush();await completed;
  assert.equal(delivered,true);assert.deepEqual(values,['active']);
});

test('the existing I/O diagnostics expose safe live-event delivery state',async()=>{
  const f=await fixture(),cx=f.context();
  cx.timer.every=()=>({cancel(){},is_done(){return false;}});
  const stop=subscribeLiveEvents({key:'diagnostic-fixture',cx,read:()=>[],onChange:()=>{throw Error('private fixture text');}});
  try{
    const diagnostics=f.io.panelIoDiagnostics();
    assert(diagnostics.liveEvents.some(item=>item.deliveryFailures===1&&item.subscribers===1&&item.sampling));
    assert(!JSON.stringify(diagnostics.liveEvents).includes('private fixture text'));
  }finally{stop();}
});
async function fixture({home=`/panel-io-${serial}/app`,nativeJson=true}={}){
  const key=`__panelIoRuntime${serial++}`,reads=[],watchCalls=[],waiting=new Map(),contexts=[],starts=[],commands=[],raw=new Map(),opens=[],writes=[];
  let reader=async path=>({status:'ok',hash:`hash:${path}`,changed:true,value:{path}});
  const runtime={appHome:()=>home,watchFolder:root=>{watchCalls.push(root);const wait=new Promise(resolve=>{const list=waiting.get(filePathKey(root))??[];list.push(resolve);waiting.set(filePathKey(root),list);});return wait;},
    run:command=>{assert.equal(command,'sixfold-desk.file-feed-changed');commands.push(command);},
    readTextFile:async path=>raw.get(path)??null,
    writeTextFile:async(path,value,expected)=>{if((raw.get(path)??null)!==expected)throw Error('CAS conflict');raw.set(path,value);writes.push({path,value,expected});},
    setShared(){},openOverlay:value=>opens.push(value),exec:async()=>({code:0,stdout:''}),
    ...(nativeJson?{readJsonFile:async(path,options)=>{reads.push({path,options});return reader(path,options);}}:{}),
  };
  globalThis[key]=runtime;
  let source=(await readFile(new URL('../mods/sixfold-desk/panel-io.js',import.meta.url),'utf8'))
    .replace(/import \* as native from 'herdr';/,`const native=globalThis[${JSON.stringify(key)}];`)
    .replace("'./file-feed.js'",JSON.stringify(new URL('../mods/sixfold-desk/file-feed.js',import.meta.url).href));
  source+=`\n// ${key}`;
  const ioUrl='data:text/javascript;base64,'+Buffer.from(source).toString('base64');
  const io=await import(ioUrl);delete globalThis[key];let copies=0;
  const copy=async()=>{globalThis[key]=runtime;try{return await import('data:text/javascript;base64,'+Buffer.from(source+`\n// copy ${++copies}`).toString('base64'));}finally{delete globalThis[key];}};
  const context=()=>{
    const immediate=[];
    const cx={notifications:0,notify(){this.notifications++;},timer:{after(ms,callback){const task={cancelled:false,cancel(){this.cancelled=true;}};if(ms<=20)immediate.push({task,callback});return task;}},
      spawn(body,options){const task={cancelled:false,done:false,cancel(){this.cancelled=true;this.done=true;},is_done(){return this.done;}};starts.push({task,options,cx});Promise.resolve(body(cx)).finally(()=>{task.done=true;});return task;},
    };
    contexts.push({cx,immediate});return cx;
  };
  const loadConsumer=async name=>{
    globalThis[key]=runtime;
    let body=(await readFile(new URL(`../mods/sixfold-desk/${name}.js`,import.meta.url),'utf8')).replace(/^import .* from 'gpui-kit';\r?\n/m,'').replace(/^import .* from 'gpui-base';\r?\n/m,'')
      .replace(/import \{([^}]+)\} from 'herdr';/,`const {$1}=globalThis[${JSON.stringify(key)}];`)
      .replace("'./panel-io.js'",JSON.stringify(ioUrl)).replace("'./ask-model.js'",JSON.stringify(new URL('../mods/sixfold-desk/ask-model.js',import.meta.url).href))
      .replace("'./arrival-store.js'",JSON.stringify(new URL('../mods/sixfold-desk/arrival-store.js',import.meta.url).href))
      .replace("'./arrival-model.js'",JSON.stringify(new URL('../mods/sixfold-desk/arrival-model.js',import.meta.url).href))
      .replace("'./watch-guard.js'",JSON.stringify(new URL('../mods/sixfold-desk/watch-guard.js',import.meta.url).href))
      .replace("'./alert-mentions.js'",JSON.stringify(new URL('../mods/sixfold-desk/alert-mentions.js',import.meta.url).href))
      .replace("'./shared-publish.js'",JSON.stringify(new URL('../mods/sixfold-desk/shared-publish.js',import.meta.url).href));
    try{return await import('data:text/javascript;base64,'+Buffer.from(body).toString('base64'));}finally{delete globalThis[key];}
  };
  const wakeOnly=async()=>{await tick();for(const {cx,immediate} of contexts)for(const {task,callback} of immediate.splice(0))if(!task.cancelled)callback(cx);await tick();};
  const pump=async()=>{for(let count=0;count<20;count++){await tick();const before=commands.length;for(const {cx,immediate} of contexts)for(const {task,callback} of immediate.splice(0))if(!task.cancelled)callback(cx);if(commands.length>before)for(const {cx} of contexts)io.fileDelivery(cx).flush();await tick();if(contexts.every(item=>!item.immediate.length))return;}assert.fail('Owned command delivery did not settle');};
  return {io,copy,loadConsumer,runtime,home,context,pump,wakeOnly,reads,watchCalls,starts,commands,raw,opens,writes,reader:next=>{reader=next;},async batch(root,paths,{hidden=false}={}){const callbacks=waiting.get(filePathKey(root));assert.ok(callbacks?.length,`Missing native wait for ${root}`);callbacks.shift()(paths);await (hidden?wakeOnly():pump());}};
}

test('default and explicitly configured external roots share one service per root across copies',async()=>{
  const f=await fixture(),copy=await f.copy(),a=f.context(),b=f.context(),local=[],external=[],peer=[],json=[];
  const outside=f.home.replace(/\/app$/,'/cards');
  const stopLocal=f.io.subscribeJsonFile(a,`${f.home}/config.json`,snapshot=>local.push(snapshot));
  const stopInside=copy.subscribeFileChanges(b,`${f.home}/cards`,()=>{});
  const stopExternal=f.io.subscribeFileChanges(a,outside,paths=>external.push(paths));
  const stopPeer=copy.subscribeFileChanges(b,`${outside}/`,paths=>peer.push(paths));
  const stopJson=copy.subscribeJsonFile(b,`${outside}/card.json`,snapshot=>json.push(snapshot));
  try{
    await f.pump();assert.equal(local.length,1);assert.equal(json.length,1);
    assert.deepEqual(f.watchCalls,[f.home,outside]);assert.equal(f.starts.length,2,'copies do not start their own OS wait');
    await f.batch(f.home,[`${f.home}/unrelated.json`]);assert.equal(external.length,0);
    await f.batch(outside,[`${outside}/new-card.json`]);assert.equal(external.length,1);assert.equal(peer.length,1);
    assert.equal(f.reads.length,2,'change-only card events do not read unrelated JSON');
    stopExternal();stopPeer();stopJson();await f.pump();
    assert.equal(f.starts.filter(item=>!item.task.cancelled&&!item.task.done).length,1,'closing external consumers leaves only appHome running');
    await f.batch(f.home,[`${f.home}/config.json`]);assert.equal(local.length,1,'unchanged hashes stay quiet');
  }finally{stopLocal();stopInside();stopExternal();stopPeer();stopJson();}
});

test('unknown external JSON paths and filesystem-wide roots never create watches',async()=>{
  const f=await fixture(),cx=f.context();
  assert.throws(()=>f.io.subscribeJsonFile(cx,'/outside/unregistered/file.json',()=>{}),/explicit directory/);
  for(const root of ['/','C:/',String.raw`\\server\share`,'relative/cards','/outside/../cards'])assert.throws(()=>f.io.subscribeFileChanges(cx,root,()=>{}),/specific absolute/);
  assert.deepEqual(f.watchCalls,[]);
});

test('Windows drive, case, slash and extended-path variants share their external root',async()=>{
  const f=await fixture({home:`C:/PanelIo-${serial}/App`}),a=f.context(),b=f.context(),rows=[];
  const first=f.io.subscribeFileChanges(a,String.raw`D:\DemoCards`,paths=>rows.push(paths));
  const second=f.io.subscribeFileChanges(b,String.raw`\\?\d:\democards`+'/',()=>{});
  try{await f.pump();assert.equal(f.starts.length,1);await f.batch('d:/democards',['D:/DemoCards/card.json']);assert.equal(rows.length,1);}finally{first();second();}
});

test('native statuses normalize errors without resetting last valid data and recover once',async()=>{
  const f=await fixture(),cx=f.context(),rows=[],path=`${f.home}/feed.json`;
  let result={status:'ok',hash:'first',changed:true,value:{title:'First'}};f.reader(async()=>result);
  const stop=f.io.subscribeJsonFile(cx,path,snapshot=>rows.push(snapshot));
  try{
    await f.pump();const original=rows[0].value;assert.equal(rows[0].status,'ready');
    result={status:'ok',hash:'first',changed:false,value:null};await f.batch(f.home,[path]);assert.equal(rows.length,1);
    const unchanged=await f.io.readJsonSnapshot(path,{hash:'first'});assert.equal(unchanged.status,'ready');assert.equal(Object.hasOwn(unchanged,'value'),false);
    for(const status of ['parse_error','read_error','too_large']){
      result={status,hash:null,changed:false,value:null};
      const normalized=await f.io.readJsonSnapshot(path,{hash:'first'});assert.equal(normalized.status,'invalid');assert.equal(normalized.changed,true);
      await f.batch(f.home,[path]);assert.equal(rows.at(-1).status,'invalid');assert.equal(rows.at(-1).value,original);
    }
    result={status:'ok',hash:'recovered',changed:true,value:{title:'Recovered'}};await f.batch(f.home,[path]);assert.equal(rows.at(-1).value.title,'Recovered');
    const count=rows.length;result={status:'ok',hash:'recovered',changed:false,value:null};await f.batch(f.home,[path]);assert.equal(rows.length,count);
    result={status:'ok',hash:'json-null',changed:true,value:null};await f.batch(f.home,[path]);assert.equal(rows.at(-1).status,'ready');assert.equal(rows.at(-1).value,null,'changed JSON null is not the unchanged sentinel');
    assert.ok(f.reads.every(read=>read.options.maxBytes===2*1024*1024));
  }finally{stop();}
});

test('older hosts keep explicit text compatibility semantics and diagnostics',async()=>{
  const f=await fixture({nativeJson:false}),path=`${f.home}/compat.json`;
  assert.equal(f.io.typedFileReadsAvailable(),false);
  assert.equal((await f.io.readJsonSnapshot(path)).status,'missing');
  f.raw.set(path,'{"title":"Compatibility"}');
  const first=await f.io.readJsonSnapshot(path);assert.equal(first.status,'ready');assert.equal(first.value.title,'Compatibility');
  assert.equal(first.hash,createHash('sha256').update(f.raw.get(path)).digest('hex'));
  const same=await f.io.readJsonSnapshot(path,{hash:first.hash});assert.equal(same.changed,false);assert.equal(Object.hasOwn(same,'value'),false);
  f.raw.set(path,'{partial');assert.equal((await f.io.readJsonSnapshot(path)).status,'invalid');
  assert.equal(f.io.panelIoDiagnostics().backgroundJson,false);
});

test('compatibility bounds ASCII and multibyte UTF-8 before parsing and recovers without losing cached data',async()=>{
  const f=await fixture({nativeJson:false}),path=`${f.home}/bounded.json`,rows=[];
  const limit=2*1024*1024;
  const sized=character=>{
    const width=Buffer.byteLength(character),count=Math.floor((limit-2)/width);
    return '"'+character.repeat(count)+'"'+' '.repeat(limit-2-count*width);
  };
  f.raw.set(path,'{"title":"Last valid"}');
  const stop=f.io.subscribeJsonFile(f.context(),path,snapshot=>rows.push(snapshot));
  try{
    await f.pump();const original=rows.at(-1).value;
    for(const raw of [sized('a'),sized('é'),sized('😀')]){
      assert.equal(Buffer.byteLength(raw),limit);
      f.raw.set(path,raw);const boundary=await f.io.readJsonSnapshot(path);
      assert.equal(boundary.status,'ready');assert.equal(boundary.value,nativeParse(raw));
    }
    for(const raw of [sized('a')+' ',sized('é')+' ',sized('😀')+' ']){
      f.raw.set(path,raw);let parsed=0;const parse=JSON.parse;
      JSON.parse=()=>{parsed++;throw Error('Oversized text must never be parsed');};
      try{
        const tooLarge=await f.io.readJsonSnapshot(path);
        assert.equal(tooLarge.status,'invalid');assert.equal(tooLarge.hash,null);
        await f.batch(f.home,[path]);assert.equal(rows.at(-1).status,'invalid');
        assert.equal(rows.at(-1).value,original);assert.equal(parsed,0);
      }finally{JSON.parse=parse;}
    }
    f.raw.set(path,'{"title":"Recovered"}');await f.batch(f.home,[path]);
    const recovered=rows.at(-1);assert.equal(recovered.status,'ready');assert.equal(recovered.value.title,'Recovered');
    const count=rows.length;await f.batch(f.home,[path]);assert.equal(rows.length,count,'unchanged hash retains the valid cache silently');
    const unchanged=await f.io.readJsonSnapshot(path,{hash:recovered.hash});
    assert.equal(unchanged.changed,false);assert.equal(Object.hasOwn(unchanged,'value'),false);
  }finally{stop();}
});

test('only explicit read_error not_found metadata maps to missing',async()=>{
  const f=await fixture(),path=`${f.home}/optional.json`;
  for(const [status,errorKind,expected] of [['read_error','not_found','missing'],['read_error','io','invalid'],['read_error',undefined,'invalid'],['read_error','NOT_FOUND','invalid'],['parse_error','not_found','invalid']]){
    f.reader(async()=>({status,errorKind,hash:null,changed:false,value:null}));
    const snapshot=await f.io.readJsonSnapshot(path);
    assert.equal(snapshot.status,expected);assert.equal(snapshot.hash,null);assert.equal(snapshot.changed,true);
  }
});

function fileReader(f){
  return async(path,{hash}={})=>{
    const raw=f.raw.get(path);
    if(raw===undefined)return {status:'read_error',errorKind:'not_found',hash:null,changed:false,value:null};
    const digest=createHash('sha256').update(raw).digest('hex');
    if(digest===hash)return {status:'ok',hash:digest,changed:false,value:null};
    try{return {status:'ok',hash:digest,changed:true,value:nativeParse(raw)};}catch{return {status:'parse_error',hash:null,changed:false,value:null};}
  };
}

test('real alert consumer seeds absent optional inputs and later opens a new mention with native metadata',async()=>{
  const f=await fixture();f.reader(fileReader(f));
  const {watchAlerts}=await f.loadConsumer('alerts'),cx=f.context(),view={alerts:[]},stop=watchAlerts(view,cx);
  try{
    const parse=JSON.parse;JSON.parse=()=>{throw Error('UI parsed an alert file');};
    try{await f.pump();}finally{JSON.parse=parse;}
    assert.deepEqual(view.alerts,[]);assert.equal(cx.notifications,1);
    const ledger=`${f.home}/data/sixfold/slack-popup-events.json`;
    assert.deepEqual(nativeParse(f.raw.get(ledger)),{schema:1,seen:[]});
    const mention=`${f.home}/data/sixfold/slack-mentions.json`;
    f.raw.set(mention,'{"items":[{"id":"demo-new-mention"}]}');await f.batch(f.home,[mention]);
    assert.equal(f.opens.length,1);assert.deepEqual(nativeParse(f.raw.get(ledger)).seen,['mention:demo-new-mention']);
  }finally{stop();}
});

test('real ask consumer preserves an io error but disables only a metadata-confirmed deletion',async()=>{
  const f=await fixture(),config=`${f.home}/data/sixfold/bridge.json`,cards=`${f.home}/data/sixfold/cards.json`;
  const source='{"python":"demo-python","script":"/demo/bridge/provider.py","args":[]}';f.raw.set(config,source);
  f.raw.set(cards,JSON.stringify({schema:1,cards:[{id:'demo-card',revision:'v1',kind:'permission',title:'Demo confirmation',questions:[],actions:[{id:'allow',label:'Allow'},{id:'deny',label:'Deny'}]}]}));
  const read=fileReader(f);let failure=false,calls=0;
  f.reader((path,options)=>failure&&path===config?{status:'read_error',errorKind:'io',hash:null,changed:false,value:null}:read(path,options));
  f.runtime.exec=async()=>{calls++;throw Error('Reading cards must not execute a command');};
  const {watchAsks}=await f.loadConsumer('asks'),cx=f.context(),view={},stop=watchAsks(view,cx);
  try{
    await f.pump();assert.equal(view.asks.length,1);assert.equal(calls,0);
    failure=true;await f.batch(f.home,[config]);assert.equal(view.asks.length,1);assert.ok(view.askBridge);
    failure=false;f.raw.delete(config);await f.batch(f.home,[config]);assert.equal(view.asks,null);assert.equal(view.askBridge,null);
    f.raw.set(config,source);await f.batch(f.home,[config]);assert.equal(view.asks.length,1);assert.equal(calls,0,'byte-identical restored connection redisplays cards without executing anything');
  }finally{stop();}
});

test('hidden delivery keeps the latest value per stable callback and only one outstanding wake',async()=>{
  const f=await fixture(),cx=f.context(),receiver=f.io.fileDelivery(cx),rows=[],peer=[];
  const deliver=value=>rows.push(value),other=value=>peer.push(value);
  for(let index=0;index<1000;index++)receiver.enqueue(deliver,index);
  receiver.enqueue(other,'first');receiver.enqueue(other,'latest');
  const state=globalThis.__sixfoldFileDeliveries.get(cx);
  assert.equal(state.queue.length,2);await f.wakeOnly();assert.equal(f.commands.length,1);assert.deepEqual(rows,[]);
  for(let index=1000;index<2000;index++)receiver.enqueue(deliver,index);
  await f.wakeOnly();assert.equal(f.commands.length,1,'a hidden receiver does not keep sending zero-timer wakes');assert.equal(state.queue.length,2);
  receiver.flush();assert.deepEqual(rows,[1999]);assert.deepEqual(peer,['latest']);assert.equal(state.queue.length,0);
  receiver.enqueue(deliver,'resumed');await f.pump();assert.deepEqual(rows,[1999,'resumed']);assert.equal(f.commands.length,2);
});

test('owned typed file subscriptions use one stable hidden callback for successive writes',async()=>{
  const f=await fixture(),cx=f.context(),rows=[],path=`${f.home}/feed.json`;let version=0;
  f.reader(async()=>({status:'ok',hash:`version-${version}`,changed:true,value:{version}}));
  const stop=f.io.subscribeJsonFile(cx,path,snapshot=>rows.push(snapshot));
  try{
    await f.wakeOnly();
    for(version=1;version<=20;version++)await f.batch(f.home,[path],{hidden:true});
    const state=globalThis.__sixfoldFileDeliveries.get(cx);assert.equal(state.queue.length,1);assert.equal(f.commands.length,1);assert.deepEqual(rows,[]);
    f.io.fileDelivery(cx).flush();assert.equal(rows.length,1);assert.equal(rows[0].value.version,20);
  }finally{stop();}
});

test('removing the last hidden callback rearms delivery after an unconsumed wake',async()=>{
  const f=await fixture(),cx=f.context(),receiver=f.io.fileDelivery(cx),rows=[];
  const retired=value=>rows.push(['retired',value]),active=value=>rows.push(['active',value]);
  receiver.enqueue(retired,'old');await f.wakeOnly();assert.equal(f.commands.length,1);
  receiver.remove(retired);assert.equal(globalThis.__sixfoldFileDeliveries.get(cx).queue.length,0);
  receiver.enqueue(active,'first');receiver.enqueue(active,'latest');await f.wakeOnly();
  assert.equal(f.commands.length,2,'a new subscription can wake without a window visibility transition');
  assert.deepEqual(rows,[]);receiver.flush();assert.deepEqual(rows,[['active','latest']]);
});

test('hidden directory delivery unions deltas and replaces overflow with one prefix invalidation',async()=>{
  const f=await fixture(),cx=f.context(),rows=[],prefix=`${f.home}/cards`;
  const stop=f.io.subscribeFileChanges(cx,prefix,batch=>rows.push(batch));
  try{
    await f.pump();
    const card=`${prefix}/cards.json`;
    await f.batch(f.home,[card],{hidden:true});
    await f.batch(f.home,[`${prefix}/demo.lease`,`${prefix}/temporary.tmp`],{hidden:true});
    f.io.fileDelivery(cx).flush();assert.equal(rows.length,1);assert.ok(rows[0].includes(card));assert.equal(touchesCards(rows[0],prefix),true);
    await f.batch(f.home,Array.from({length:513},(_,index)=>`${prefix}/file-${index}.json`),{hidden:true});
    await f.batch(f.home,Array.from({length:2000},(_,index)=>`${prefix}/extra-${index}.tmp`),{hidden:true});
    assert.equal(globalThis.__sixfoldFileDeliveries.get(cx).queue.length,1);
    f.io.fileDelivery(cx).flush();assert.deepEqual(rows[1],[prefix]);assert.equal(touchesCards(rows[1],prefix),true);
    await f.batch(f.home,[card]);assert.deepEqual(rows[2],[card],'overflow state clears after owned delivery');
  }finally{stop();}
});

test('hidden subscription churn removes queued dead callbacks without losing a live peer',async()=>{
  const f=await fixture(),cx=f.context(),rows=[],dead=[],live=f.io.subscribeJsonFile(cx,`${f.home}/live.json`,snapshot=>rows.push(snapshot));
  await f.wakeOnly();const receiver=f.io.fileDelivery(cx),state=globalThis.__sixfoldFileDeliveries.get(cx);
  assert.equal(state.queue.length,1);
  for(let index=0;index<50;index++){
    const stop=f.io.subscribeJsonFile(cx,`${f.home}/temporary.json`,snapshot=>dead.push(snapshot));
    await f.wakeOnly();assert.equal(state.queue.length,2);stop();assert.equal(state.queue.length,1,'release immediately drops the dead pending payload');
  }
  // Keep the shared OS watch alive while temporary directory subscribers churn.
  // Its unrelated prefix must not receive or retain their pending changes.
  const peer=f.io.subscribeFileChanges(cx,`${f.home}/peer`,batch=>rows.push(batch));
  receiver.flush();assert.equal(rows.length,1);assert.equal(dead.length,0);live();assert.equal(state.queue.length,0);
  const before=f.commands.length;
  for(let index=0;index<50;index++){
    const stop=f.io.subscribeFileChanges(cx,`${f.home}/cards`,batch=>dead.push(batch));
    await f.batch(f.home,[`${f.home}/cards/temporary-${index}.json`],{hidden:true});
    assert.equal(state.queue.length,1);stop();assert.equal(state.queue.length,0);
  }
  assert.equal(f.commands.length,before+50,'each new subscription lifetime can wake after its predecessor is released');
  receiver.flush();assert.equal(dead.length,0);assert.equal(rows.length,1);peer();
});

test('a receiver that never gets its command keeps one entry per callback, and the sidebar passes fixed callbacks',async()=>{
  // A hidden or retired receiver never consumes FILE_CHANGED, so nothing flushes the queue.
  const f=await fixture(),cx=f.context(),receiver=f.io.fileDelivery(cx),state=globalThis.__sixfoldFileDeliveries.get(cx);
  const fixed=()=>{};
  for(let i=0;i<1000;i++)receiver.enqueue(fixed,i);
  assert.equal(state.queue.length,1);assert.equal(state.queue[0][1],999);
  for(let i=0;i<10;i++)receiver.enqueue(()=>{},i);
  assert.equal(state.queue.length,11,'a fresh arrow per call adds an entry each time');
  receiver.flush();assert.equal(state.queue.length,0);
  const main=await readFile(new URL('../mods/sixfold-desk/main.js',import.meta.url),'utf8');
  assert.doesNotMatch(main,/fileReceiver\.enqueue\(\(\)=>/,'main.js must not enqueue a new arrow per call');
});

test('a queued delivery whose wake never reached this copy is drained by its own timer after the bound',async()=>{
  const f=await fixture(),cx=f.context(),receiver=f.io.fileDelivery(cx),values=[];
  const deliver=value=>values.push(value);
  receiver.enqueue(deliver,'first');await f.wakeOnly();
  assert.equal(f.commands.length,1,'the wake command was posted');
  assert.equal(receiver.diagnostics().signaled,true,'but no copy consumed it');
  receiver.enqueue(deliver,'latest');await f.wakeOnly();
  assert.equal(f.commands.length,1,'one signal stays outstanding, so no new wake is scheduled');
  const before=f.io.panelIoDiagnostics().staleFlushes;
  assert.equal(receiver.recoverStale(60000),false,'inside the bound nothing happens');
  assert.deepEqual(values,[]);
  assert.equal(receiver.recoverStale(0),true);
  assert.deepEqual(values,['latest']);assert.equal(receiver.diagnostics().signaled,false);
  assert.equal(f.io.panelIoDiagnostics().staleFlushes,before+1);
  receiver.enqueue(deliver,'next');await f.wakeOnly();
  assert.equal(f.commands.length,2,'a later change can signal again');
  assert.equal(receiver.recoverStale(0),true);assert.deepEqual(values,['latest','next']);
  assert.equal(receiver.recoverStale(0),false,'an empty queue does nothing');
});

test('a failed wake schedule does not cost the subscription its place in the shared hub',async()=>{
  const f=await fixture(),cx=f.context(),rows=[];
  const schedule=cx.timer.after;let fail=true;
  cx.timer.after=(...args)=>{if(fail){fail=false;throw Error('fixture schedule failure');}return schedule.apply(cx.timer,args);};
  const stop=f.io.subscribeJsonFile(cx,`${f.home}/task-feed.json`,snapshot=>rows.push(snapshot));
  try{
    await f.wakeOnly();assert.equal(rows.length,0);
    assert.equal(f.io.fileDelivery(cx).recoverStale(0),true);
    assert.equal(rows.length,1,'the queued value survived the failed wake');
    f.reader(async path=>({status:'ok',hash:'two',changed:true,value:{path,n:2}}));
    await f.batch(f.home,[`${f.home}/task-feed.json`]);
    assert.equal(rows.length,2,'the hub still delivers to this subscriber');assert.equal(rows[1].value.n,2);
  }finally{stop();}
});

test('verify delivers a task feed the shared watch missed and restarts a watch that stays behind',async()=>{
  const f=await fixture(),cx=f.context(),rows=[],path=`${f.home}/task-feed.json`;
  const stop=f.io.subscribeJsonFile(cx,path,snapshot=>rows.push(snapshot));
  try{
    await f.pump();assert.equal(rows.length,1);
    const first=rows[0].hash;
    // Unchanged on disk: one hash-only native read, nothing delivered.
    f.reader(async(_path,options)=>({status:'ok',hash:options.hash,changed:false,value:null}));
    const reads=f.reads.length;
    assert.equal(stop.verify(cx),true);await f.pump();
    assert.equal(f.reads.length,reads+1);assert.deepEqual(f.reads.at(-1).options,{hash:first,maxBytes:2*1024*1024});
    assert.equal(rows.length,1);
    // The file changes but no watch batch arrives (the watch belongs to a retired copy).
    f.reader(async(_path,options)=>options.hash==='v2'?{status:'ok',hash:'v2',changed:false,value:null}:{status:'ok',hash:'v2',changed:true,value:{n:2}});
    const before=f.io.panelIoDiagnostics(),watches=f.watchCalls.length;
    stop.verify(cx);await f.pump();
    assert.equal(rows.length,2,'the freshness check delivers without a watch batch');
    assert.equal(rows[1].hash,'v2');assert.equal(rows[1].value.n,2);assert(Object.isFrozen(rows[1].value));
    assert.equal(f.io.panelIoDiagnostics().verifyRepairs,before.verifyRepairs+1);
    assert.equal(f.watchCalls.length,watches,'one miss does not restart the shared watch');
    f.reader(async(_path,options)=>options.hash==='v3'?{status:'ok',hash:'v3',changed:false,value:null}:{status:'ok',hash:'v3',changed:true,value:{n:3}});
    stop.verify(cx);await f.pump();
    assert.equal(rows.at(-1).value.n,3);
    assert.equal(f.io.panelIoDiagnostics().watchRestarts,before.watchRestarts+1,'a second miss restarts the watch under this copy');
    assert.equal(f.watchCalls.length,watches+1);assert.equal(f.starts.at(-1).cx,cx);
    const count=rows.length;
    stop.verify(cx);await f.pump();assert.equal(rows.length,count,'caught up: nothing more is delivered');
    assert.equal(f.io.panelIoDiagnostics().watchRestarts,before.watchRestarts+1,'a hub that caught up is not restarted');
  }finally{stop();}
  assert.equal(stop.verify(cx),false,'a released subscription does not read');
});

test('the sidebar drains stale deliveries and verifies the task feed only from a visible bounded poll',async()=>{
  const main=await readFile(new URL('../mods/sixfold-desk/main.js',import.meta.url),'utf8');
  const block=main.match(/this\.feedHealth=createPoll\(cx,\{[\s\S]*?\n      \}\}\);/)?.[0];
  assert.ok(block,'main.js keeps one feed health poll');
  assert.match(block,/every:FEED_STALE_MS/);assert.match(block,/visible:\(\)=>this\.sidebarVisible!==false/);
  assert.match(block,/fileReceiver\.recoverStale\?\.\(FEED_STALE_MS\)/);assert.match(block,/taskFeed\.verify\?\.\(context\)/);
  assert.equal(Number(main.match(/const FEED_STALE_MS=(\d+);/)[1]),5000);
  assert(Number(main.match(/const FEED_VERIFY_MS=(\d+);/)[1])>=30000);
});

test('a repair brings the hub up to date, so an unchanged file causes no needless watch restart',async()=>{
  const f=await fixture(),cx=f.context(),rows=[],path=`${f.home}/task-feed.json`;
  const stop=f.io.subscribeJsonFile(cx,path,snapshot=>rows.push(snapshot));
  try{
    await f.pump();
    f.reader(async(_path,options)=>options.hash==='v2'?{status:'ok',hash:'v2',changed:false,value:null}:{status:'ok',hash:'v2',changed:true,value:{n:2}});
    const before=f.io.panelIoDiagnostics().watchRestarts,watches=f.watchCalls.length;
    stop.verify(cx);await f.pump();assert.equal(rows.at(-1).hash,'v2');
    stop.verify(cx);await f.pump();stop.verify(cx);await f.pump();
    assert.equal(rows.length,2,'the unchanged file is not delivered again');
    assert.equal(f.io.panelIoDiagnostics().watchRestarts,before,'the hub took the repaired value, so it is not behind');
    assert.equal(f.watchCalls.length,watches);
  }finally{stop();}
});

test('a hub left by an older copy without heal/peek is replaced on hot reload, not reused',async()=>{
  const {createFileHub}=await import(new URL('../mods/sixfold-desk/file-feed.js',import.meta.url).href);
  const f=await fixture(),cx=f.context(),rows=[],path=`${f.home}/task-feed.json`;
  // The shape origin/main registered: generation v2, no heal or peek, and a watch that never wakes.
  const old=createFileHub({root:f.home,readJson:async()=>({status:'ready',hash:'stale',value:{n:0}}),watch:()=>new Promise(()=>{}),start:(body)=>{body();return {cancel(){},is_done(){return false;}};}});
  delete old.heal;delete old.peek;
  const registry=globalThis.__sixfoldFileFeedHubsV1??=new Map();
  registry.set(filePathKey(f.home),{generation:'panel-files-v2',hubs:new Map([[filePathKey(f.home),old]]),hub:old});
  const stop=f.io.subscribeJsonFile(cx,path,snapshot=>rows.push(snapshot));
  try{
    await f.pump();
    assert.equal(old.disposed,true,'the older hub is retired');
    assert.deepEqual(f.watchCalls,[f.home],'the new hub starts its own watch');
    assert.equal(rows.at(-1).hash,`hash:${path}`);
    f.reader(async(_path,options)=>options.hash==='v2'?{status:'ok',hash:'v2',changed:false,value:null}:{status:'ok',hash:'v2',changed:true,value:{n:2}});
    stop.verify(cx);await f.pump();
    assert.equal(rows.at(-1).value.n,2,'verify reaches the latest file through the new hub');
    assert.notEqual(f.io.panelIoDiagnostics().lastErrorKind,'hub_without_heal');
  }finally{stop();}
});

test('a late verify answer never replaces newer data delivered meanwhile, nor does an overlapped older check',async()=>{
  const f=await fixture(),cx=f.context(),rows=[],path=`${f.home}/task-feed.json`;
  const stop=f.io.subscribeJsonFile(cx,path,snapshot=>rows.push(snapshot));
  const realNow=Date.now;let clock=realNow();Date.now=()=>clock;
  try{
    await f.pump();
    const held=[];let hold=true;
    f.reader(async(_path,options)=>{
      if(hold){hold=false;return new Promise(resolve=>held.push(resolve));}
      return options.hash==='v3'?{status:'ok',hash:'v3',changed:false,value:null}:{status:'ok',hash:'v3',changed:true,value:{n:3}};
    });
    stop.verify(cx);await f.pump();assert.equal(held.length,1,'the verify read is outstanding');
    await f.batch(f.home,[path]);
    assert.equal(rows.at(-1).value.n,3,'the watch delivered v3 first');
    held.shift()({status:'ok',hash:'v2',changed:true,value:{n:2}});await f.pump();
    assert.equal(rows.at(-1).value.n,3,'the late v2 answer is discarded');
    // Overlap: a check stuck past 60 s lets a new one start; the old answer is then ignored.
    hold=true;stop.verify(cx);await f.pump();assert.equal(held.length,1);
    assert.equal(stop.verify(cx),false,'a second check waits for the first inside 60 s');
    clock+=61000;
    f.reader(async(_path,options)=>{
      if(hold){hold=false;return new Promise(resolve=>held.push(resolve));}
      return options.hash==='v4'?{status:'ok',hash:'v4',changed:false,value:null}:{status:'ok',hash:'v4',changed:true,value:{n:4}};
    });
    hold=false;assert.equal(stop.verify(cx),true);await f.pump();
    assert.equal(rows.at(-1).value.n,4);
    held.shift()({status:'ok',hash:'v2b',changed:true,value:{n:'old'}});await f.pump();
    assert.equal(rows.at(-1).value.n,4,'the overlapped older check is ignored');
    assert(rows.every((row,index)=>index===0||row.hash!==rows[index-1].hash),'no duplicate deliveries');
  }finally{Date.now=realNow;stop();}
});

test('a hub read outstanding past the bound restarts the hub and every subscription is reread',async()=>{
  const f=await fixture(),cx=f.context(),feed=[],other=[],path=`${f.home}/task-feed.json`,otherPath=`${f.home}/other.json`;
  const stopFeed=f.io.subscribeJsonFile(cx,path,snapshot=>feed.push(snapshot));
  const stopOther=f.io.subscribeJsonFile(cx,otherPath,snapshot=>other.push(snapshot));
  const realNow=Date.now;let clock=realNow();Date.now=()=>clock;
  try{
    await f.pump();assert.equal(feed.length,1);assert.equal(other.length,1);
    let hang=true;
    f.reader(async(p,options)=>{
      if(p===path&&hang){hang=false;return new Promise(()=>{});}   // an orphaned native read
      const hash=p===path?'feed-2':'other-2';
      return options.hash===hash?{status:'ok',hash,changed:false,value:null}:{status:'ok',hash,changed:true,value:{p,n:2}};
    });
    await f.batch(f.home,[path]);
    const before=f.io.panelIoDiagnostics().watchRestarts,watches=f.watchCalls.length;
    clock+=21000;stopFeed.verify(cx);await f.pump();
    assert.equal(f.io.panelIoDiagnostics().watchRestarts,before+1,'a read outstanding past the bound restarts the hub at once');
    assert.equal(feed.at(-1).hash,'feed-2','this subscriber is repaired');
    assert.equal(f.watchCalls.length,watches+1);
    assert.equal(other.at(-1).hash,'other-2','other subscriptions are reread too');
    assert(feed.every((row,index)=>index===0||row.hash!==feed[index-1].hash),'no duplicate deliveries');
  }finally{Date.now=realNow;stopFeed();stopOther();}
});

test('a hub read that started before a verify cannot bring its older value back afterwards',async()=>{
  const f=await fixture(),cx=f.context(),rows=[],peer=[],path=`${f.home}/task-feed.json`;
  const stop=f.io.subscribeJsonFile(cx,path,snapshot=>rows.push(snapshot));
  const other=f.io.subscribeJsonFile(f.context(),path,snapshot=>peer.push(snapshot));
  try{
    await f.pump();
    const held=[];let hold=true;
    f.reader(async(_path,options)=>{
      if(hold){hold=false;return new Promise(resolve=>held.push(resolve));}
      return options.hash==='v3'?{status:'ok',hash:'v3',changed:false,value:null}:{status:'ok',hash:'v3',changed:true,value:{n:3}};
    });
    await f.batch(f.home,[path]);assert.equal(held.length,1,'the hub read of v2 is in flight');
    stop.verify(cx);await f.pump();
    assert.equal(rows.at(-1).value.n,3,'verify delivered v3');
    assert.equal(peer.at(-1).value.n,3,'the hub cache moved to v3 for its other subscribers too');
    held.shift()({status:'ok',hash:'v2',changed:true,value:{n:2}});await f.pump();
    assert.equal(rows.at(-1).value.n,3,'the earlier hub read is dropped, not published after v3');
    assert.equal(peer.at(-1).value.n,3);
    assert(rows.every((row,index)=>index===0||row.hash!==rows[index-1].hash),'no duplicate deliveries');
    f.reader(async()=>({status:'ok',hash:'v4',changed:true,value:{n:4}}));
    await f.batch(f.home,[path]);assert.equal(rows.at(-1).value.n,4,'the hub keeps working afterwards');
  }finally{stop();other();}
});


test('a hub read in flight only briefly is left alone while the check repairs the subscriber itself',async()=>{
  const f=await fixture(),cx=f.context(),rows=[],path=`${f.home}/task-feed.json`;
  const stop=f.io.subscribeJsonFile(cx,path,snapshot=>rows.push(snapshot));
  const realNow=Date.now;let clock=realNow();Date.now=()=>clock;
  try{
    await f.pump();let hang=true;
    f.reader(async(_path,options)=>{
      if(hang){hang=false;return new Promise(()=>{});}
      return options.hash==='v2'?{status:'ok',hash:'v2',changed:false,value:null}:{status:'ok',hash:'v2',changed:true,value:{n:2}};
    });
    await f.batch(f.home,[path]);
    const before=f.io.panelIoDiagnostics().watchRestarts;
    clock+=5000;stop.verify(cx);await f.pump();
    assert.equal(rows.at(-1).hash,'v2','the check does not wait for the hub read');
    assert.equal(f.io.panelIoDiagnostics().watchRestarts,before,'a 5 s read is not treated as stuck');
  }finally{Date.now=realNow;stop();}
});

test('a hub read that started after a verify began is kept, so its newer value still arrives',async()=>{
  const f=await fixture(),cx=f.context(),rows=[],peer=[],path=`${f.home}/task-feed.json`;
  const stop=f.io.subscribeJsonFile(cx,path,snapshot=>rows.push(snapshot));
  const other=f.io.subscribeJsonFile(f.context(),path,snapshot=>peer.push(snapshot));
  try{
    await f.pump();
    const held=[];
    f.reader(()=>new Promise(resolve=>held.push(resolve)));
    stop.verify(cx);await f.pump();assert.equal(held.length,1,'the verify read (v2) is in flight');
    await f.batch(f.home,[path]);assert.equal(held.length,2,'then a change event starts a hub read (v3)');
    f.reader(async(_path,options)=>options.hash==='v3'?{status:'ok',hash:'v3',changed:false,value:null}:{status:'ok',hash:'v3',changed:true,value:{n:3}});
    held[0]({status:'ok',hash:'v2',changed:true,value:{n:2}});await f.pump();
    assert.equal(rows.at(-1).value.n,2);
    held[1]({status:'ok',hash:'v3',changed:true,value:{n:3}});await f.pump();
    assert.deepEqual(rows.map(row=>row.value.n??1),[1,2,3],'the later hub read is not retired');
    assert.deepEqual(peer.map(row=>row.value.n??1),[1,2,3]);
  }finally{stop();other();}
});

test('a same-generation hub from an older copy with a lower API number is replaced on hot reload',async()=>{
  const {createFileHub}=await import(new URL('../mods/sixfold-desk/file-feed.js',import.meta.url).href);
  const f=await fixture(),cx=f.context(),rows=[],path=`${f.home}/task-feed.json`;
  // The shape the previous branch head registered: generation v3, heal and peek, but no apiVersion or accept.
  const old=createFileHub({root:f.home,readJson:async()=>({status:'ready',hash:'stale',value:{n:0}}),watch:()=>new Promise(()=>{}),start:(body)=>{body();return {cancel(){},is_done(){return false;}};}});
  old.apiVersion=2;delete old.readNow;
  const registry=globalThis.__sixfoldFileFeedHubsV1??=new Map();
  registry.set(filePathKey(f.home),{generation:'panel-files-v3',hubs:new Map([[filePathKey(f.home),old]]),hub:old});
  const stop=f.io.subscribeJsonFile(cx,path,snapshot=>rows.push(snapshot));
  try{
    await f.pump();
    assert.equal(old.disposed,true,'the older hub is replaced');
    assert.deepEqual(f.watchCalls,[f.home]);
    assert.equal(rows.at(-1).hash,`hash:${path}`);
    const fresh=registry.get(filePathKey(f.home)).hubs.get(filePathKey(f.home));
    assert.notEqual(fresh,old);assert.equal(typeof fresh.readNow,'function');assert(fresh.apiVersion>=3);
  }finally{stop();}
});

// A native reader whose answers are released by the test. Each call sees the file as it is at the
// moment the read is issued, and answers a hash hit (no payload) when that equals the asked hash.
function controlledFile(f,initial=1){
  const file={content:initial},calls=[];
  const answer=(content,options)=>{const hash=`h${content}`;return options?.hash===hash?{status:'ok',hash,changed:false,value:null}:{status:'ok',hash,changed:true,value:{content}};};
  f.reader((_path,options)=>{const seen=file.content;return new Promise((resolve,reject)=>calls.push({options,seen,resolve:()=>resolve(answer(seen,options)),fail:()=>reject(Error('fixture read failure'))}));});
  return {file,calls,
    release(index=0){const [call]=calls.splice(index,1);call.resolve();},
    fail(index=0){const [call]=calls.splice(index,1);call.fail();},
    async drain(pump){for(let round=0;round<50&&calls.length;round++){while(calls.length)calls.shift().resolve();await pump();}assert.equal(calls.length,0,'reads settle');}};
}

test('a hash hit asked against a cache that has since moved is re-read, not applied',async()=>{
  const f=await fixture(),cx=f.context(),rows=[],path=`${f.home}/task-feed.json`,c=controlledFile(f);
  const stop=f.io.subscribeJsonFile(cx,path,snapshot=>rows.push(snapshot));
  try{
    await c.drain(f.pump);
    c.file.content=2;stop.verify(cx);await tick();assert.equal(c.calls.length,1,'verify read sees v2');
    c.file.content=1;await f.batch(f.home,[path],{hidden:true});assert.equal(c.calls.length,2,'hub read asks about h1 and will hit');
    c.release(0);await f.pump();assert.equal(rows.at(-1).hash,'h2');
    c.release(0);await f.pump();
    assert.equal(c.calls.length,1,'the stale hash hit causes one re-read');
    c.release(0);await f.pump();
    assert.deepEqual(rows.map(row=>row.hash),['h1','h2','h1']);
    assert.deepEqual(rows.at(-1).value,{content:1},'cache hash and value agree');
  }finally{stop();}
});

test('a check whose spawn is delayed issues its read late and still cannot be overtaken by an older hub read',async()=>{
  const f=await fixture(),cx=f.context(),rows=[],path=`${f.home}/task-feed.json`,delayed=[],c=controlledFile(f);
  const stop=f.io.subscribeJsonFile(cx,path,snapshot=>rows.push(snapshot));
  const owner=f.context(),spawn=owner.spawn;owner.spawn=(body,options)=>{delayed.push(()=>spawn.call(owner,body,options));return {cancel(){},is_done(){return false;}};};
  try{
    await c.drain(f.pump);
    stop.verify(owner);assert.equal(c.calls.length,0,'the check has not started');
    c.file.content=2;await f.batch(f.home,[path],{hidden:true});assert.equal(c.calls.length,1,'a hub read of v2 starts first');
    c.file.content=3;delayed.shift()();await tick();assert.equal(c.calls.length,2,'the check reads v3 when it actually runs');
    c.release(1);await f.pump();assert.equal(rows.at(-1).hash,'h3');
    c.release(0);await f.pump();
    assert.deepEqual(rows.map(row=>row.hash),['h1','h3'],'the older v2 answer is dropped');
  }finally{stop();}
});

test('randomized interleavings of watch reads, checks, delayed spawns and file changes keep every subscriber in order',async()=>{
  // Each seed is one interleaving: file writes (some restoring earlier contents, so hash hits happen),
  // the watch event each write raises, checks whose spawn may be delayed, and native answers released
  // in random order. Invariants: a subscriber never goes back to an older file state, hash and value
  // always agree, and once the last watch event has settled the cache equals the file without any
  // further check.
  const seeded=seed=>()=>{seed|=0;seed=seed+0x6D2B79F5|0;let t=Math.imul(seed^seed>>>15,1|seed);t=t+Math.imul(t^t>>>7,61|t)^t;return ((t^t>>>14)>>>0)/4294967296;};
  const only=Number(process.env.FEED_ORDER_SEED)||0;
  for(let seed=only||1;seed<=(only||500);seed++){
    const random=seeded(seed),pick=list=>list[Math.floor(random()*list.length)];
    const f=await fixture(),path=`${f.home}/task-feed.json`,a=f.context(),b=f.context(),delayed=[];
    const owner=f.context(),spawn=owner.spawn;
    owner.spawn=(body,options)=>{if(random()<0.5){delayed.push(()=>spawn.call(owner,body,options));return {cancel(){},is_done(){return false;}};}return spawn.call(owner,body,options);};
    const rows={a:[],b:[]},history=['h1'],c=controlledFile(f);
    const stopA=f.io.subscribeJsonFile(a,path,snapshot=>rows.a.push(snapshot)),stopB=f.io.subscribeJsonFile(b,path,snapshot=>rows.b.push(snapshot));
    let next=4,eventPending=false,failedLate=false;
    const hub=()=>globalThis.__sixfoldFileFeedHubsV1.get(filePathKey(f.home)).hubs.get(filePathKey(f.home));
    // One native event per write burst. A restarted watch can leave its retired wait first in line;
    // only when that wait ignored the event is it delivered again, to the live wait.
    // With no wait armed (a restarted watch whose spawn is still delayed) the event stays pending.
    const event=async()=>{
      for(let i=0;i<3;i++){
        const ignored=hub().diagnostics().ignoredBatches;
        try{await f.batch(f.home,[path],{hidden:true});}catch{return;}
        if(hub().diagnostics().ignoredBatches===ignored){eventPending=false;failedLate=false;return;}
      }
    };
    const settle=async()=>{for(let round=0;round<10;round++){while(delayed.length)delayed.shift()();await tick();await c.drain(f.pump);}await f.pump();};
    try{
      if(random()<0.5)await c.drain(f.pump);
      for(let step=0;step<40;step++){
        const action=pick(['write','write','event','event','verify','verify','spawn','release','release','release','pump']);
        if(action==='write'){c.file.content=random()<0.7?pick([1,2,3]):next++;history.push(`h${c.file.content}`);eventPending=true;}
        else if(action==='event'&&eventPending)await event();
        else if(action==='verify')(random()<0.5?stopA:stopB).verify(owner);
        else if(action==='spawn'&&delayed.length)delayed.splice(Math.floor(random()*delayed.length),1)[0]();
        else if(action==='release'&&c.calls.length){const index=Math.floor(random()*c.calls.length);if(random()<0.15){c.fail(index);failedLate=true;}else c.release(index);}
        else if(action==='pump')await f.wakeOnly();
        if(process.env.FEED_ORDER_TRACE)console.error(step,action,'file',c.file.content,'cache',hub().snapshot(path)?.hash,hub().snapshot(path)?.status,'calls',c.calls.map(x=>`${x.seen}/${x.options?.hash}`).join(' '),'delayed',delayed.length,'pending',eventPending,failedLate);
        await tick();
      }
      await settle();
      if(eventPending)await event();
      await settle();
      const current=`h${c.file.content}`;
      const matches=label=>{
        const cached=hub().snapshot(path);
        assert.equal(cached.hash,current,`seed ${seed}: hub cache hash matches the file ${label}`);
        assert.equal(cached.status,'ready',`seed ${seed}: hub cache is ready ${label}`);
        assert.deepEqual(cached.value,{content:c.file.content},`seed ${seed}: hub cache value matches the file ${label}`);
      };
      // A read that failed after the last event leaves the cache invalid until the next read; the
      // check below is that next read.
      if(!failedLate)matches('after the last event');
      stopA.verify(owner);stopB.verify(owner);await settle();
      matches('after the checks');
      for(const [name,list] of Object.entries(rows)){
        let position=0;
        for(const row of list){
          // A first read that failed before any good one carries no file state.
          if(row.hash===null){assert.equal(row.status,'invalid');assert.equal(row.value,null);continue;}
          const found=history.indexOf(row.hash,position);
          assert(found>=0,`seed ${seed}: subscriber ${name} went back to ${row.hash} after position ${position} (${list.map(item=>item.hash).join(',')} | ${history.join(',')})`);
          position=found;
          assert.deepEqual(row.value,{content:Number(row.hash.slice(1))},`seed ${seed}: hash and value agree`);
        }
        assert.equal(list.at(-1)?.hash,current,`seed ${seed}: subscriber ${name} ends at the file`);
        assert.equal(list.at(-1)?.status,'ready',`seed ${seed}: subscriber ${name} ends ready`);
      }
    }finally{stopA();stopB();}
  }
});

test('after a failed read the same unchanged file brings the subscriber back to ready',async()=>{
  const f=await fixture(),cx=f.context(),rows=[],path=`${f.home}/task-feed.json`,c=controlledFile(f);
  const stop=f.io.subscribeJsonFile(cx,path,snapshot=>rows.push(snapshot));
  try{
    await c.drain(f.pump);assert.equal(rows.at(-1).status,'ready');
    await f.batch(f.home,[path],{hidden:true});c.fail(0);await f.pump();
    assert.equal(rows.at(-1).status,'invalid');assert.equal(rows.at(-1).hash,'h1');assert.deepEqual(rows.at(-1).value,{content:1},'the last good value is kept');
    await f.batch(f.home,[path],{hidden:true});
    assert.equal(c.calls[0].options.hash,null,'a cache that is not ready asks for the payload, not a hash hit');
    await c.drain(f.pump);
    assert.deepEqual(rows.map(row=>row.status),['ready','invalid','ready']);
    assert.equal(rows.at(-1).hash,'h1');assert.deepEqual(rows.at(-1).value,{content:1});
  }finally{stop();}
});

test('two subscriptions that both stayed behind restart the shared watch once, not once each',async()=>{
  const f=await fixture(),cx=f.context(),a=[],b=[],pathA=`${f.home}/cards.json`,pathB=`${f.home}/bridge.json`;
  const stopA=f.io.subscribeJsonFile(cx,pathA,snapshot=>a.push(snapshot)),stopB=f.io.subscribeJsonFile(cx,pathB,snapshot=>b.push(snapshot));
  try{
    await f.pump();
    let round=2;
    f.reader(async(p,options)=>{const hash=`${p===pathA?'a':'b'}-${round}`;return options.hash===hash?{status:'ok',hash,changed:false,value:null}:{status:'ok',hash,changed:true,value:{round}};});
    stopA.verify(cx);stopB.verify(cx);await f.pump();
    assert.equal(a.at(-1).hash,'a-2');assert.equal(b.at(-1).hash,'b-2');
    const before=f.io.panelIoDiagnostics().watchRestarts,watches=f.watchCalls.length;
    round=3;stopA.verify(cx);stopB.verify(cx);await f.pump();
    assert.equal(a.at(-1).hash,'a-3');assert.equal(b.at(-1).hash,'b-3');
    assert.equal(f.io.panelIoDiagnostics().watchRestarts,before+1,'the second miss of both files restarts the watch once');
    assert.equal(f.watchCalls.length,watches+1);
    assert(a.every((row,index)=>index===0||row.hash!==a[index-1].hash)&&b.every((row,index)=>index===0||row.hash!==b[index-1].hash),'no duplicate deliveries');
  }finally{stopA();stopB();}
});
