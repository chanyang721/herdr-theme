import {subscribeJsonFile,refreshJsonFile} from './panel-io.js';

const sources={
  messages:'messages.json',notices:'sidebar-notices.json',
  workflow:'workflow.json',icons:'workspace-icons.json',pins:'workspace-pins.local.json',
  computers:'computers.local.json',site:'site.local.json',voice:'voice-integration.json',
};

// Task rows and the native navigator share these inputs and one native-backed
// file hub. Hidden windows cache changes without repainting.
export function watchSidebarFiles(view,cx,folder,onChange,{nativeMessages=false}={}){
  view.sidebarFiles??={};const stops=[];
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
      if(snapshot.status==='ready'){
        view.sidebarFiles[name]=snapshot.value;
        if(name==='messages')checkAfter=Date.now()+5000;
      }
      else if(name==='voice'&&snapshot.status==='missing')view.sidebarFiles.voice=null;
      if(view.sidebarVisible!==false)onChange(cx);
    }));
  }
  const stop=()=>{view.recheckSidebarMessages=null;for(const release of stops)release();};
  (view.fileSubscriptions??=[]).push(stop);return stop;
}
