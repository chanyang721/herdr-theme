import {subscribeJsonFile,refreshJsonFile} from './panel-io.js';

const sources={
  messages:'messages.json',notices:'sidebar-notices.json',
  workflow:'workflow.json',icons:'workspace-icons.json',pins:'workspace-pins.local.json',
  computers:'computers.local.json',site:'site.local.json',voice:'voice-integration.json',
};

function validRecordedTime(value){
  if(value===null)return true;
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value))return false;
  // A parser can roll an impossible day or 24:00 into the next date.
  const seconds=value.slice(0,19),date=new Date(seconds+'Z');
  return Number.isFinite(date.getTime())&&date.toISOString().slice(0,19)===seconds;
}

function workspaceSummaries(value){
  if(value?.v!==1||!Array.isArray(value.spaces)||value.spaces.length>64)return null;
  const seen=new Set(),byId=new Map();
  for(const row of value.spaces){
    const id=row?.id,summary=row?.work_summary;
    if(typeof id!=='string'||!id||id.length>160||/[\s\u0000-\u001f\u007f]/.test(id))continue;
    // Ambiguous even if just one copy would otherwise be valid.
    if(seen.has(id)){byId.delete(id);continue;}
    seen.add(id);
    if(summary?.state!=='ready'||summary.actionable!==false||!validRecordedTime(summary.updated_at))continue;
    const {active,attention,finished,unknown}=summary.counts??{};
    if(![active,attention,finished,unknown].every(n=>Number.isSafeInteger(n)&&n>=0))continue;
    byId.set(id,{active,attention,finished,unknown,updated_at:summary.updated_at});
  }
  // The sidebar compares serialized snapshots. Input order and extra fields do not matter.
  return byId.size?Object.fromEntries([...byId.keys()].sort().map(id=>[id,byId.get(id)])):null;
}

// Task rows and the native navigator share these inputs and one native-backed
// file hub. Hidden windows cache changes without repainting.
export function watchSidebarFiles(view,cx,folder,onChange,{nativeMessages=false}={}){
  view.sidebarFiles??={};const stops=[];
  let stopped=false,stopSummaries=null;
  const syncSummaries=enabled=>{
    if(!enabled){
      stopSummaries?.();stopSummaries=null;
      delete view.sidebarFiles.workspaceSummaries;
      return;
    }
    if(stopSummaries)return;
    let live=true;
    const release=subscribeJsonFile(cx,`${folder}/workspace-summaries.json`,snapshot=>{
      if(!live)return;
      const next=snapshot.status==='ready'?workspaceSummaries(snapshot.value):null;
      if(next)view.sidebarFiles.workspaceSummaries=next;
      else delete view.sidebarFiles.workspaceSummaries;
      if(view.sidebarVisible!==false)onChange(cx);
    });
    stopSummaries=()=>{live=false;release();};
  };
  let checkAfter=Date.now()+5000;
  if(!nativeMessages)view.recheckSidebarMessages=()=>{
    if(Date.now()<checkAfter)return;
    checkAfter=Date.now()+5000;
    // The shared hub coalesces with outstanding reads and only publishes changes.
    refreshJsonFile(`${folder}/messages.json`).catch(()=>{});
  };
  for(const [name,file] of Object.entries(sources)){
    if(name==='messages'&&nativeMessages)continue;
    stops.push(subscribeJsonFile(cx,`${folder}/${file}`,snapshot=>{
      if(stopped)return;
      let value=snapshot.value;
      if(name==='site'){
        // Consume the switch here. Other site preferences keep their last good
        // values on read errors, and toggling an empty feed need not redraw.
        const hasFlag=snapshot.status==='ready'&&value!=null&&Object.hasOwn(value,'workspace_summaries');
        syncSummaries(hasFlag&&value.workspace_summaries===true);
        if(hasFlag){value={...value};delete value.workspace_summaries;}
      }
      if(snapshot.status==='ready'){
        view.sidebarFiles[name]=value;
        if(name==='messages')checkAfter=Date.now()+5000;
      }
      else if(name==='voice'&&snapshot.status==='missing')view.sidebarFiles.voice=null;
      if(view.sidebarVisible!==false)onChange(cx);
    }));
  }
  const stop=()=>{
    if(stopped)return;
    stopped=true;syncSummaries(false);
    view.recheckSidebarMessages=null;for(const release of stops)release();
  };
  (view.fileSubscriptions??=[]).push(stop);return stop;
}
