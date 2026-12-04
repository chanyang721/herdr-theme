import * as native from 'herdr';
import {createHash} from 'crypto';
import {Buffer} from 'buffer';
import {getSharedFileHub,filePathKey,immutable} from './file-feed.js';

const previousText=globalThis.__sixfoldJsonCompatibility??=new Map();
const metrics=globalThis.__sixfoldJsonMetrics??={nativeReads:0,compatibilityReads:0,errors:0};
metrics.staleFlushes??=0;metrics.verifyReads??=0;metrics.verifyRepairs??=0;metrics.watchRestarts??=0;metrics.enqueueFailures??=0;
const deliveries=globalThis.__sixfoldFileDeliveries??=new WeakMap();
const externalRoots=globalThis.__sixfoldExternalFileRoots??=new Map();
export const FILE_CHANGED_COMMAND='file-feed-changed';

// AsyncContext methods resolve ambient native application ownership. A saved
// context or a plain JS promise cannot switch to a different mod copy. The
// existing native command channel resumes each shown receiver in its own scope.
export function fileDelivery(cx){
  let state=deliveries.get(cx);
  if(!state){state={queue:[],wake:null,signaled:false};deliveries.set(cx,state);}
  else if(typeof state.signaled!=='boolean')state.signaled=Boolean(state.queue.length||state.wake);
  state.acks??=[];
  const finish=(waiter,error)=>{waiter.active=false;error?waiter.reject(new Error(error)):waiter.resolve();};
  const rejectWake=()=>{for(const waiter of state.acks.splice(0))finish(waiter,'file_delivery_wake_failed');};
  const removeQueued=callback=>{
    const pending=state.queue.findIndex(([deliver])=>deliver===callback);
    if(pending>=0)state.queue.splice(pending,1);
    if(!state.queue.length){
      try{state.wake?.cancel?.();}catch{/* A retired generation may have released it. */}
      state.wake=null;state.signaled=false;
    }
  };
  const signal=()=>{
    if(state.signaled)return;
    state.signaled=true;state.lastSignalAt=Date.now();
    try{
      state.wake=cx.timer.after(0,()=>{
        state.wake=null;
        try{native.run(`sixfold-desk.${FILE_CHANGED_COMMAND}`);}
        catch{state.signaled=false;metrics.errors++;metrics.lastErrorKind='delivery_command_failed';rejectWake();}
      },{owner:null});
    }catch(error){
      // Keep the latest queued value, but allow the subscriber's next bounded
      // delivery attempt to schedule a wake rather than remaining signaled forever.
      state.wake=null;state.signaled=false;metrics.errors++;metrics.lastErrorKind='delivery_schedule_failed';rejectWake();
      throw error;
    }
  };
  const api={
    diagnostics(){return {queued:state.queue.length,acknowledgements:state.acks.length,signaled:state.signaled,wakeScheduled:Boolean(state.wake),
      pendingMs:state.queue.length&&state.pendingSince?Date.now()-state.pendingSince:0};},
    // Called from the owning copy's own timer, which already runs in its scope.
    // A wake command that went to a retired copy, a wake timer that never fired
    // or a failed schedule all leave the queue waiting; after maxAge the owner
    // drains it itself instead of waiting for another signal.
    recoverStale(maxAge=5000){
      if(!state.queue.length){
        if(state.signaled&&!state.wake)state.signaled=false;
        return false;
      }
      const at=Date.now();
      state.pendingSince??=at;
      if(at-state.pendingSince<maxAge)return false;
      metrics.staleFlushes++;
      api.flush();
      return true;
    },
    recoverVisible(){
      // run() posts a command and gives no delivery result. A copy which was
      // not shown at that instant could miss it without throwing.
      if(!state.queue.length||state.wake||Date.now()-(state.lastSignalAt??0)<2000)return;
      state.signaled=false;
      try{signal();}catch{/* A later visible tick can retry. */}
    },
    enqueue(callback,value,{awaitDelivery=false}={}){
      const pending=state.queue.findIndex(([deliver])=>deliver===callback);
      if(!state.queue.length)state.pendingSince=Date.now();
      if(pending<0)state.queue.push([callback,value]);else state.queue[pending][1]=value;
      // A hidden receiver may not consume a native command until it resumes.
      // Keep one signal outstanding and only the latest value per subscriber.
      signal();
      // Only callers needing delivery acknowledgement opt in. Their existing
      // sampler owns retries; the file receiver creates no retry timer itself.
      if(awaitDelivery){
        const waiter={callback,active:true};
        const promise=new Promise((resolve,reject)=>{waiter.resolve=resolve;waiter.reject=reject;state.acks.push(waiter);});
        promise.is_pending=()=>waiter.active&&state.acks.includes(waiter);
        promise.cancel=()=>{
          if(!promise.is_pending())return;
          state.acks=state.acks.filter(item=>item!==waiter);finish(waiter,'file_delivery_cancelled');
          if(!state.acks.some(item=>item.callback===callback))removeQueued(callback);
        };
        return promise;
      }
    },
    remove(callback){
      removeQueued(callback);
      for(const waiter of state.acks.filter(item=>item.callback===callback))finish(waiter,'file_delivery_cancelled');
      state.acks=state.acks.filter(item=>item.callback!==callback);
      if(!state.queue.length){
        try{state.wake?.cancel?.();}catch{/* The source generation may already be gone. */}
        state.wake=null;state.signaled=false;
      }
    },
    flush(){
      try{state.wake?.cancel?.();}catch{/* An already retired generation may have released its timer. */}
      state.wake=null;
      const queued=state.queue.splice(0);
      const acknowledgements=state.acks.splice(0);
      state.signaled=false;state.pendingSince=null;
      for(const [callback,value] of queued){
        const waiters=acknowledgements.filter(item=>item.callback===callback);
        try{callback(value);for(const waiter of waiters)finish(waiter);}
        catch(error){metrics.errors++;metrics.lastError=String(error?.stack||error);for(const waiter of waiters)finish(waiter,'file_delivery_callback_failed');}
      }
    },
  };
  return api;
}

export function typedFileReadsAvailable(){return typeof native.readJsonFile==='function';}

async function readJson(path,{hash}={}){
  if(typedFileReadsAvailable()){
    metrics.nativeReads++;
    const result=await native.readJsonFile(path,{hash,maxBytes:2*1024*1024});
    const status=typeof result?.status==='string'?result.status:'unknown';
    const statuses=metrics.nativeStatuses??={};statuses[status]=(statuses[status]??0)+1;
    if(status==='read_error'&&result.errorKind==='not_found')return {status:'missing',hash:null,changed:true,nativeStatus:status};
    if(status!=='ok'||typeof result.hash!=='string'||!result.hash)return {status:'invalid',hash:null,changed:true,nativeStatus:status};
    // A native hash hit omits its typed payload as null. Do not replace the
    // shared cache with that sentinel; a changed JSON null is still real data.
    const unchanged=result.changed===false&&result.value===null;
    return {status:'ready',hash:result.hash,changed:result.changed===true,nativeStatus:status,...(!unchanged?{value:result.value}:{})};
  }
  // Compatibility with an older host. This path is deliberately reported by
  // diagnostics: its parsing is NOT a background native JSON read. New hosts
  // use the API above and never enter JSON.parse on the UI thread here.
  metrics.compatibilityReads++;
  const raw=await native.readTextFile(path);
  if(raw===null)return {status:'missing',hash:null,changed:hash!==null};
  const previous=previousText.get(path);
  if(previous?.raw===raw&&typeof previous.hash==='string'){
    return {status:previous.status,hash:previous.hash,changed:previous.hash!==hash,
      ...(previous.hash!==hash&&previous.status==='ready'?{value:previous.value}:{})};
  }
  // Old readTextFile cannot bound disk I/O. Bound UTF-8 bytes before hashing
  // or UI-thread JSON parsing; Buffer.from is supported by the older SDK.
  // The UTF-16 length check avoids allocating an encoding for huge ASCII files.
  const maxBytes=2*1024*1024;
  if(raw.length>maxBytes||Buffer.from(raw,'utf8').length>maxBytes)
    return {status:'invalid',hash:null,changed:true};
  const digest=createHash('sha256').update(raw).digest('hex');
  try{
    const value=JSON.parse(raw);previousText.set(path,{raw,hash:digest,status:'ready',value});
    return {status:'ready',hash:digest,changed:digest!==hash,value};
  }catch{
    previousText.set(path,{raw,hash:digest,status:'invalid'});
    return {status:'invalid',hash:digest,changed:digest!==hash};
  }
}

function under(path,root){return path===root||path.startsWith(root+'/');}
function externalRoot(prefix){
  const key=filePathKey(prefix);
  const pieces=key.split('/').filter(Boolean);
  if(!(/^[a-z]:\//i.test(key)||key.startsWith('/'))||key==='/'||/^[a-z]:\/?$/i.test(key)
    ||(key.startsWith('//')&&pieces.length<=2)||pieces.some(piece=>piece==='.'||piece==='..')||/[\u0000-\u001f\u007f]/.test(key))throw new RangeError('A specific absolute external directory is required');
  return key;
}
function rootFor(path,directory=false){
  const home=native.appHome(),key=filePathKey(path),homeKey=filePathKey(home);
  if(under(key,homeKey))return home;
  const roots=externalRoots.get(homeKey)??new Map();
  if(directory){const root=externalRoot(path);roots.set(root,path);externalRoots.set(homeKey,roots);return path;}
  const match=[...roots].filter(([root])=>under(key,root)).sort((a,b)=>b[0].length-a[0].length)[0];
  if(match)return match[1];
  throw new RangeError('External JSON subscriptions require an explicit directory subscription');
}
// App-home folders whose paths never reach subscribers: settings `sixfold.watchIgnore`, a list of
// folders relative to the app home, for local tools that rewrite their state many times a minute.
// The watch itself stays on the app home because shared.json and settings.json live at its root
// and a folder watch is always recursive.
export function ignoredFolders(){
  const list=native.settings?.()?.['sixfold.watchIgnore'];
  return Array.isArray(list)?list.filter(folder=>typeof folder==='string'&&folder&&!folder.includes('..')):[];
}
function hubFor(root=native.appHome()){
  externalRoot(root); // Never turn a malformed configuration into a volume watch.
  const home=native.appHome();
  return getSharedFileHub({
    root,appHome:home,readJson,watch:folder=>native.watchFolder(folder),
    ignore:root===home?ignoredFolders().map(folder=>`${home}/${folder}`):[],
    start:(body,options,owner)=>owner.spawn(body,options),
    schedule:(ms,fn,owner)=>owner.timer.after(ms,fn,{owner:null}),
    onError:()=>{metrics.errors++;},
  // v3: hubs gained heal/peek, so a v2 hub is replaced. Within a generation a
  // hub older than FILE_HUB_API (file-feed.js) is replaced as well.
  },{appHome:home,generation:'panel-files-v3'});
}

export const readJsonSnapshot=readJson;
function ownedSubscription(cx,subscribe,callback,prefix=null){
  const receiver=fileDelivery(cx);let live=true;
  const paths=new Map();let invalidated=false;
  const prefixKey=prefix===null?null:filePathKey(prefix);
  const state={hash:null,status:null,revision:0};
  // The hub drops a subscriber whose callback throws. A failed wake schedule
  // must not do that: the value stays queued and recoverStale drains it.
  const enqueue=value=>{
    state.revision++;
    try{receiver.enqueue(deliver,value);}catch{metrics.enqueueFailures++;}
  };
  const deliver=value=>{
    if(!live)return;
    if(prefix===null){
      const hash=typeof value?.hash==='string'?value.hash:null;
      // The freshness check may deliver a file before the shared hub does; the
      // hub's later snapshot with the same hash and status is the same data.
      if(hash!==null&&hash===state.hash&&value.status===state.status)return;
      state.hash=hash;state.status=value?.status??null;callback(value);return;
    }
    const batch=invalidated?[prefix]:[...paths.values()];paths.clear();invalidated=false;
    callback(batch);
  };
  const release=subscribe(value=>{
    if(prefix===null){enqueue(value);return;}
    if(!invalidated)for(const path of Array.isArray(value)?value:[]){
      if(typeof path!=='string'||!path)continue;
      const key=filePathKey(path);
      if(key===prefixKey||prefixKey.startsWith(key+'/')){invalidated=true;paths.clear();break;}
      paths.set(key,path);
      if(paths.size>512){invalidated=true;paths.clear();break;}
    }
    enqueue(null);
  });
  const stop=()=>{live=false;paths.clear();receiver.remove(deliver);release();};
  return {stop,receiver,deliver,state,live:()=>live};
}
// A bounded freshness check for one JSON subscription, independent of the
// shared watch and the wake command. It runs in the owner's spawned task, reads
// with the hash this copy last received (a native hash hit returns no value and
// parses nothing), and only acts when the file differs from what was delivered.
// An answer is dropped when anything reached this subscription during the read
// or a newer check started. A hub read outstanding for STUCK_READ_MS restarts
// the hub's watch at once (dropping stuck reads and rereading every subscribed
// file); a hub whose cached hash differs from disk with no read running on two
// checks in a row is restarted too. Otherwise a repair hands the value to the
// hub (accept), which retires any older read still in flight for the path.
const STUCK_READ_MS=20000;
function verifier(owned,path,root){
  let checking=0,token=0,hubBehind=0;
  return owner=>{
    const at=Date.now();
    if(!owned.live()||!typedFileReadsAvailable()||(checking&&at-checking<60000))return false;
    checking=at;
    const mine=++token,revision=owned.state.revision,delivered=owned.state.hash;
    // Hub reads started up to now may finish with data older than this read.
    let started=Infinity;try{started=hubFor(root).peek?.(path)?.started??Infinity;}catch{/* checked again below */}
    const check=async()=>{
      try{
        metrics.verifyReads++;
        const result=await readJson(path,{hash:delivered});
        if(mine!==token||!owned.live()||result.status!=='ready')return;
        const hub=hubFor(root);
        let restarted=false;
        if(typeof hub.peek==='function'&&typeof hub.heal==='function'){
          const seen=hub.peek(path);
          // A read in flight for a moment is normal and counts neither way.
          if(seen?.pending)restarted=seen.age>=STUCK_READ_MS;
          else{hubBehind=seen&&seen.hash!==result.hash?hubBehind+1:0;restarted=hubBehind>=2;}
          if(restarted){hubBehind=0;metrics.watchRestarts++;hub.heal(owner,{force:true});}
          else hub.heal(owner);
        }else{metrics.errors++;metrics.lastErrorKind='hub_without_heal';}
        if(owned.state.revision!==revision){metrics.verifyDiscards=(metrics.verifyDiscards??0)+1;return;}
        if(result.hash===delivered||!Object.prototype.hasOwnProperty.call(result,'value'))return;
        metrics.verifyRepairs++;
        // Replace any older queued value for this subscriber, then drain in this scope.
        // Order against the hub: a hub read that started before this one is retired
        // so its older answer cannot follow this delivery.
        // A forced restart already started a newer read of its own, so it is left to finish.
        if(!restarted&&typeof hub.accept==='function')hub.accept(path,{status:'ready',hash:result.hash,value:result.value},{started});
        const snapshot=Object.freeze({status:'ready',hash:result.hash,value:immutable(result.value),changed:true});
        owned.state.revision++;
        try{owned.receiver.enqueue(owned.deliver,snapshot);}catch{metrics.enqueueFailures++;}
        owned.receiver.flush();
      }catch(error){metrics.errors++;metrics.lastError=String(error?.stack||error).slice(0,300);}
      finally{if(mine===token)checking=0;}
    };
    try{if(typeof owner?.spawn==='function')owner.spawn(check);else check();}catch{if(mine===token)checking=0;return false;}
    return true;
  };
}
export function refreshJsonFile(path){return hubFor(rootFor(path)).refresh(path);}
// Returns the release function. Its `verify(owner)` runs one freshness check
// (see verifier) for callers that own a bounded timer for it.
export function subscribeJsonFile(cx,path,callback){
  const root=rootFor(path),owned=ownedSubscription(cx,send=>hubFor(root).subscribe(path,send,cx),callback);
  const stop=()=>owned.stop();stop.verify=verifier(owned,path,root);return stop;
}
export function subscribeFileChanges(cx,prefix,callback){const root=rootFor(prefix,true);return ownedSubscription(cx,send=>hubFor(root).subscribeChanges(prefix,send,cx),callback,prefix).stop;}

export function panelIoDiagnostics(){return {...metrics,backgroundJson:typedFileReadsAvailable(),
  liveEvents:[...(globalThis.__sixfoldLiveEventSamplesV2?.values()??[])].map(service=>service.inspect())};}
