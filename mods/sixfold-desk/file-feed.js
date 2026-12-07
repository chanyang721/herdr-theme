// A data-only shared subscription hub. Native adapters own filesystem I/O,
// metadata/hash comparison and JSON parsing; no text is parsed in this module.
const REGISTRY='__sixfoldFileFeedHubsV1';
// Raised whenever a hub gains something callers rely on (heal, peek ages, the
// read ordering rule, readNow). A shared hub left by an older copy with a lower
// value is replaced, whatever its generation name says.
export const FILE_HUB_API=3;
const own=(value,key)=>Object.prototype.hasOwnProperty.call(value,key);
const keyOf=value=>{
  if(typeof value!=='string'||!value)throw new TypeError('A file path is required');
  let key=value.replace(/\\/g,'/');
  // Windows watchers return extended canonical paths while appHome and callers
  // commonly use ordinary drive/UNC paths. Compare the same namespace on both
  // sides; neither the drive letter nor server/share name is special here.
  if(/^\/\/\?\/unc\//i.test(key))key='//'+key.slice(8);
  else if(/^\/\/\?\/[a-z]:\//i.test(key))key=key.slice(4);
  key=key.replace(/\/+$/,'')||'/';
  return /^[a-z]:(?:\/|$)/i.test(key)||key.startsWith('//')?key.toLowerCase():key;
};
export const filePathKey=keyOf;
export function immutable(value,seen=new Set()){
  if(!value||typeof value!=='object'||seen.has(value))return value;
  seen.add(value);
  for(const key of Object.keys(value))immutable(value[key],seen);
  return Object.freeze(value);
}

export function createFileHub(adapter){
  if(typeof adapter?.readJson!=='function'||typeof adapter?.watch!=='function')throw new TypeError('readJson and watch adapters are required');
  const root=adapter.root,rootKey=keyOf(root),entries=new Map(),changes=new Set();
  let disposed=false,watchTask=null,retryTask=null,watchToken=0,waitingToken=null,context=null,sequence=0;
  const metrics={watchStarts:0,watchWaits:0,watchBatches:0,ignoredBatches:0,matchedFiles:0,nativeReads:0,readRequests:0,readCompletions:0,callbacks:0,fileCallbacks:0,changeCallbacks:0,rebinds:0,heals:0,staleAnswers:0,hashMismatches:0,errors:0,lastBatchAt:null,lastPaths:[],lastError:null,lastErrorPhase:null};
  const now=()=>typeof adapter.now==='function'?adapter.now():Date.now();
  const errors=(error,phase,path)=>{
    metrics.errors++;metrics.lastError=String(error?.message??error).slice(0,300);metrics.lastErrorPhase=phase;
    try{adapter.onError?.(error,{phase,path});}catch{/* Error reporting must not stop other subscribers. */}
  };
  const taskDone=task=>{try{return !task||(typeof task.is_done==='function'&&task.is_done());}catch{return true;}};
  const cancel=task=>{try{task?.cancel?.();}catch{/* A retired source may already have released its task handle. */}};
  const retireReads=()=>{for(const entry of entries.values()){entry.epoch++;entry.reading=null;entry.dirty=false;}};
  const subscribed=()=>entries.size>0||changes.size>0;
  const consumers=()=>[...[...entries.values()].flatMap(value=>[...value.listeners]),...changes];
  const stop=()=>{
    watchToken++;
    waitingToken=null;
    cancel(watchTask);watchTask=null;
    cancel(retryTask);retryTask=null;
  };
  const cleanup=entry=>{
    if(entry.listeners.size)return;
    if(entries.get(entry.key)===entry)entries.delete(entry.key);
    if(!subscribed())stop();
  };
  const invoke=(listener,payload,failed)=>{
    try{
      metrics.callbacks++;
      if(listener.kind==='file')metrics.fileCallbacks++;else metrics.changeCallbacks++;
      const result=listener.callback(payload);
      if(result&&typeof result.then==='function')Promise.resolve(result).catch(failed);
    }catch(error){failed(error);}
  };
  const deliver=(entry,listener,snapshot)=>{
    if(disposed||!entry.listeners.has(listener))return;
    invoke(listener,snapshot,error=>{
      if(disposed||!entry.listeners.has(listener))return;
      entry.listeners.delete(listener);errors(error,'subscriber',entry.path);cleanup(entry);handoff(listener.cx);
    });
  };
  const publish=(entry,result)=>{
    const status=['ready','missing','invalid'].includes(result?.status)?result.status:'invalid';
    const hash=typeof result?.hash==='string'?result.hash:null;
    const changed=!entry.snapshot||entry.snapshot.status!==status||entry.snapshot.hash!==hash;
    if(!changed)return false;
    if(status==='ready'&&own(result,'value'))entry.value=immutable(result.value);
    entry.snapshot=Object.freeze({status,hash,value:entry.value,changed:true});
    entry.hash=hash;
    for(const listener of [...entry.listeners])deliver(entry,listener,entry.snapshot);
    return true;
  };
  // One ordering rule for every read of a path, from the watch or from a
  // caller's check. Each read takes a sequence number when its native call is
  // issued, with the cache hash and sequence it asked against. An answer is
  // applied only when its sequence is newer than the one that produced the
  // cache. A hash hit (ready, no payload) is applied only when the cache is
  // still exactly what was asked about; otherwise the path is read again.
  // A cache that is not ready (a read failed or the file was invalid) asks
  // without a hash, so the next good read brings its payload and status back.
  const issue=entry=>({seq:++sequence,hash:entry.snapshot?.status==='ready'?entry.hash:null,base:entry.seq});
  const apply=(entry,ticket,result)=>{
    if(ticket.seq<=entry.seq){metrics.staleAnswers++;return 'stale';}
    if(result?.status==='ready'&&!own(result,'value')){
      if(entry.seq!==ticket.base||entry.snapshot?.status!=='ready'||entry.hash!==ticket.hash||result.hash!==ticket.hash){metrics.hashMismatches++;return 'mismatch';}
      entry.seq=ticket.seq;return 'unchanged';
    }
    entry.seq=ticket.seq;
    return publish(entry,result)?'changed':'unchanged';
  };
  const live=(entry,epoch)=>!disposed&&entry.epoch===epoch&&entries.get(entry.key)===entry;
  const readOnce=async(entry,epoch)=>{
    const ticket=issue(entry);
    try{
      metrics.nativeReads++;
      const result=await adapter.readJson(entry.path,{hash:ticket.hash});
      metrics.readCompletions++;
      return live(entry,epoch)?apply(entry,ticket,result):'stale';
    }catch(error){
      if(entry.epoch!==epoch)return 'stale';
      errors(error,'read',entry.path);
      return live(entry,epoch)?apply(entry,ticket,{status:'invalid',hash:entry.hash,value:entry.value}):'stale';
    }
  };
  const read=async(entry,again=false)=>{
    metrics.readRequests++;
    if(disposed||!entries.has(entry.key))return;
    if(entry.reading){if(again)entry.dirty=true;return entry.reading;}
    const epoch=entry.epoch;
    entry.readSerial=(entry.readSerial??0)+1;entry.readSince=now();
    entry.reading=(async()=>{
      let retried=false;
      do{
        entry.dirty=false;
        const outcome=await readOnce(entry,epoch);
        // A rejected hash hit leaves the cache unconfirmed: read once more.
        if(outcome==='mismatch'&&!retried){retried=true;entry.dirty=true;}
      }while(entry.dirty&&live(entry,epoch));
    })().finally(()=>{if(entry.epoch===epoch)entry.reading=null;});
    return entry.reading;
  };
  const refresh=path=>{
    const key=path===undefined?null:keyOf(path);
    return Promise.all([...entries.values()].filter(entry=>key===null||entry.key===key).map(entry=>read(entry,true)));
  };
  const spawn=(body,cx)=>{
    if(adapter.start)return adapter.start(body,{owner:null},cx);
    if(cx?.spawn)return cx.spawn(body,{owner:null});
    let done=false;
    Promise.resolve().then(()=>body(cx)).catch(error=>errors(error,'watch',root)).finally(()=>{done=true;});
    return {cancel(){done=true;},is_done(){return done;}};
  };
  const retry=cx=>{
    if(disposed||!subscribed()||retryTask||!adapter.schedule)return;
    retryTask=adapter.schedule(2000,()=>{retryTask=null;ensureWatch(cx);},cx);
  };
  const ensureWatch=cx=>{
    if(disposed||!subscribed()||(!taskDone(watchTask)))return;
    const retired=Boolean(watchTask);
    if(retired){
      cancel(watchTask);
      // A cancelled source generation may leave its host promise pending for
      // ever. New work must not coalesce with that orphan or accept a late
      // answer from it over the fresh generation's result.
      retireReads();
    }
    context=cx??context;
    const token=++watchToken;
    // Install a marker before starting: injected/native spawn may run the body
    // synchronously until its first await.
    const marker={cancel(){},is_done(){return false;}};
    watchTask=marker;
    metrics.watchStarts++;
    try{
      const task=spawn(async()=>{
        while(!disposed&&subscribed()&&token===watchToken){
          let batch;
          try{metrics.watchWaits++;waitingToken=token;batch=await adapter.watch(root);}catch(error){
            if(token===watchToken){waitingToken=null;watchTask=null;errors(error,'watch',root);retry(context);}
            return;
          }
          if(waitingToken===token)waitingToken=null;
          metrics.watchBatches++;metrics.lastBatchAt=now();
          metrics.lastPaths=(Array.isArray(batch)?batch:[]).filter(path=>typeof path==='string').slice(0,16).map(path=>path.slice(0,500));
          if(disposed||token!==watchToken){metrics.ignoredBatches++;return;}
          const paths=new Map();
          // Folders nobody subscribes to but that churn (adapter.ignore) are dropped first.
          const ignored=(adapter.ignore??[]).map(keyOf);
          for(const path of Array.isArray(batch)?batch:[]){
            if(typeof path!=='string'||!path)continue;
            const key=keyOf(path);
            if(!paths.has(key)&&!ignored.some(prefix=>key===prefix||key.startsWith(prefix+'/')))paths.set(key,path);
          }
          if(!paths.size){metrics.ignoredBatches++;continue;}
          const affected=[...entries.values()].filter(entry=>[...paths.keys()].some(path=>path===rootKey||path===entry.key||entry.key.startsWith(path+'/')));
          metrics.matchedFiles+=affected.length;
          // Re-arm the native wait immediately. Other mods may share the same
          // folder: waiting for I/O here could let another waiter drain a batch
          // while this hub is not listening.
          for(const entry of affected)read(entry,true);
          const matching=new Map();
          for(const listener of [...changes]){
            if(!changes.has(listener))continue;
            let batch=matching.get(listener.key);
            if(!batch){
              batch=Object.freeze([...paths].filter(([path])=>path===rootKey||path===listener.key||path.startsWith(listener.key+'/')||listener.key.startsWith(path+'/')).map(([,path])=>path));
              matching.set(listener.key,batch);
            }
            if(!batch.length)continue;
            invoke(listener,batch,error=>{
              if(disposed||!changes.has(listener))return;
              changes.delete(listener);errors(error,'subscriber',listener.prefix);if(!subscribed())stop();else handoff(listener.cx);
            });
          }
        }
      },context);
      if(watchTask===marker)watchTask=task||marker;
      if(retired)for(const entry of entries.values())read(entry);
    }catch(error){watchTask=null;errors(error,'watch',root);retry(context);}
  };
  const handoff=cx=>{
    // owner:null still belongs to its source generation. Both typed files and
    // change-only directory consumers can keep the shared watcher alive.
    if(subscribed()&&context===cx){
      const next=consumers().find(value=>value.cx!==cx);
      if(next){stop();retireReads();ensureWatch(next.cx);for(const entry of entries.values())read(entry);}
    }
  };
  return {
    apiVersion:FILE_HUB_API,
    get disposed(){return disposed;},
    // Changes whenever the watch is started or stopped. Callers that decided on
    // a restart from an older reading compare it, so several checks finishing
    // together restart the watch once.
    get watchGeneration(){return watchToken;},
    diagnostics(){
      const files=[...entries.values()].map(entry=>Object.freeze({path:entry.path,hash:entry.hash,status:entry.snapshot?.status??null,subscriptions:entry.listeners.size,pending:Boolean(entry.reading),dirty:entry.dirty}));
      return Object.freeze({...metrics,lastPaths:Object.freeze([...metrics.lastPaths]),files:Object.freeze(files),disposed,
        root,fileSubscriptions:files.reduce((sum,file)=>sum+file.subscriptions,0),changeSubscriptions:changes.size,
        subscriptions:consumers().length,pending:files.filter(file=>file.pending).length,
        watchTaskPresent:Boolean(watchTask),watchTaskDone:taskDone(watchTask),watchWaiting:waitingToken===watchToken});
    },
    // The live copy's own timer calls this. A watch started by a retired copy
    // is restarted under the caller once its task reports done; `force` also
    // replaces a watch that still looks alive but missed a change the caller
    // saw on disk. Unsubscribe handoff alone needs the retired copy's cleanup.
    heal(cx,{force=false}={}){
      if(disposed||!subscribed())return false;
      if(force){
        metrics.heals++;stop();retireReads();ensureWatch(cx);
        for(const entry of entries.values())read(entry);
        return true;
      }
      if(!taskDone(watchTask))return false;
      metrics.heals++;ensureWatch(cx);return true;
    },
    // A read issued now by the caller, in the caller's own scope, independent
    // of a hub read that may be stuck. It follows the same ordering rule; a
    // rejected hash hit asks the hub to read the path again.
    async readNow(path){
      const entry=entries.get(keyOf(path));
      if(disposed||!entry)return 'missing';
      const outcome=await readOnce(entry,entry.epoch);
      if(outcome==='mismatch')read(entry,true);
      return outcome;
    },
    snapshot(path){return entries.get(keyOf(path))?.snapshot??null;},
    peek(path){
      const entry=entries.get(keyOf(path));
      // `read` names the outstanding read and `age` says how long it has run (ms).
      return entry?Object.freeze({hash:entry.hash,pending:Boolean(entry.reading),read:entry.reading?entry.readSerial:null,
        age:entry.reading?Math.max(0,now()-(entry.readSince??now())):0}):null;
    },
    rebind(next){
      if(disposed)throw new Error('File hub is disposed');
      if(keyOf(next?.root)!==rootKey)throw new Error('A shared file hub cannot change its watch root');
      if(typeof next.readJson!=='function'||typeof next.watch!=='function')throw new TypeError('readJson and watch adapters are required');
      // Same public code version may come from a freshly loaded module copy.
      // Keep the shared cache/subscribers, but never retain its old native
      // host function bindings for subsequent work.
      adapter=next;
      metrics.rebinds++;
    },
    subscribe(path,callback,cx){
      if(disposed)throw new Error('File hub is disposed');
      if(typeof callback!=='function')throw new TypeError('A callback is required');
      const key=keyOf(path);
      let entry=entries.get(key);
      if(!entry){entry={key,path,listeners:new Set(),hash:null,value:null,snapshot:null,reading:null,dirty:false,epoch:0,seq:0};entries.set(key,entry);}
      const listener={kind:'file',callback,cx};
      entry.listeners.add(listener);
      ensureWatch(cx);
      if(entry.snapshot){
        const snapshot=entry.snapshot;
        Promise.resolve().then(()=>deliver(entry,listener,snapshot));
      }else read(entry);
      let active=true;
      return ()=>{
        if(!active)return;active=false;entry.listeners.delete(listener);cleanup(entry);
        handoff(cx);
      };
    },
    subscribeChanges(prefix,callback,cx){
      if(disposed)throw new Error('File hub is disposed');
      if(typeof callback!=='function')throw new TypeError('A callback is required');
      const listener={kind:'changes',key:keyOf(prefix),prefix,callback,cx};
      changes.add(listener);ensureWatch(cx);
      let active=true;
      return ()=>{if(!active)return;active=false;changes.delete(listener);if(!subscribed())stop();else handoff(cx);};
    },
    refresh,
    dispose(){if(disposed)return;disposed=true;stop();for(const entry of entries.values())entry.listeners.clear();entries.clear();changes.clear();},
  };
}

// A module is re-evaluated for each source generation. An explicit global
// registry, rather than a module variable, shares one hub among panel copies.
export function getSharedFileHub(adapter,{appHome=adapter.appHome??adapter.root,generation=adapter.generation??'1'}={}){
  const key=keyOf(appHome);
  const root=keyOf(adapter.root);
  const registry=globalThis[REGISTRY]??(globalThis[REGISTRY]=new Map());
  let current=registry.get(key);
  if(current&&current.generation!==generation){
    for(const hub of new Set([...(current.hubs?.values()??[]),current.hub].filter(Boolean)))hub.dispose();
    current=null;
  }
  if(!current){current={generation,hubs:new Map(),hub:null};registry.set(key,current);}
  // Older copies registered only the default appHome hub. Preserve that
  // already running service while adding explicitly configured roots.
  if(!current.hubs)current.hubs=new Map(current.hub?[[key,current.hub]]:[]);
  const existing=current.hubs.get(root);
  if(existing&&!existing.disposed){
    if((existing.apiVersion??0)>=FILE_HUB_API){existing.rebind(adapter);return existing;}
    existing.dispose();
  }
  const hub=createFileHub(adapter);
  current.hubs.set(root,hub);
  if(root===key)current.hub=hub;
  return hub;
}
