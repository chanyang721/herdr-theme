// Join display records only through explicit native navigation identities.
// Lane offsets are from the card edge. Since the pixel-art pipes (1px lines, 3x3
// blocks, 2026-11-10) the lanes sit 4px apart in a 48px gutter, not 72px.
export const PANEL_FLOW=Object.freeze({gutter:48,right:8,width:40,message:12,messageNext:16,collaboration:22,computer:28,endpoint:0});
// The least a title keeps in a narrow panel when chips share its line.
export const TITLE_MIN=28;

// Only filtered remote endpoints project to their explicitly identified
// computer. Hidden local rows must not acquire an invented route.
export function panelFlowAnchor(feed,layout,id){
  const direct=layout.anchors.get(id);if(direct)return direct;
  const owner=feed.spaces.find(space=>space.id===id||space.agents.some(agent=>agent.id===id));
  if(!owner||layout.cards.some(card=>card.space.computer===owner.computer))return null;
  return layout.anchors.get(owner.computer)||null;
}

export function taskComputerRecord(feed,machine){
  const ids=new Set((feed?.spaces||[]).filter(space=>space.nav&&space.nav.machine===(machine??null)).map(space=>space.computer));
  return ids.size===1?feed.computers.find(computer=>ids.has(computer.id))||null:null;
}

// A remote space can share a bare ID or a name with a local space.
export function nativeTaskSpace(feed, nativeSpace) {
  if (!nativeSpace) return null;
  const machine=nativeSpace.machine??null;
  const bare=String(nativeSpace.id).split('/').pop();
  const matches=(feed?.spaces||[]).filter(space=>space.nav&&space.nav.space_id===bare&&space.nav.machine===machine);
  return matches.length===1?matches[0]:null;
}

export const isAntigravity = agent => Boolean(agent && (
  agent.program?.key==='antigravity' || agent.app==='antigravity'
  || agent.status?.app==='antigravity' || agent.agent==='antigravity'));
export const antigravityIconPath = status => status==='working'
  ? 'mods/sixfold-desk/icons/antigravity.png'
  : 'mods/sixfold-desk/icons/antigravity-gray.png';
const SHELL_BASENAME = /^-?(?:powershell|pwsh|cmd|zsh|bash|sh|dash|fish|ksh|nu)(?:\.exe)?$/i;
const DRIVE_TILDE = /^(?:[A-Za-z]:?[\\/]?|~)(?:\s+~)?$/;
export function isShellTitle(title) {
  const trimmed = typeof title === 'string' ? title.trim() : '';
  if (!trimmed) return true;
  if (DRIVE_TILDE.test(trimmed)) return true;
  const base = trimmed.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
  return SHELL_BASENAME.test(base);
}
export const antigravityTitle = (title,address) => {
  const trimmed = typeof title === 'string' ? title.trim() : '';
  return !trimmed||trimmed===address||trimmed===address?.split('/').pop()||isShellTitle(trimmed)
    ? 'Antigravity' : trimmed;
};
const LIVE_AGY_STATE = Object.freeze({working:'working',blocked:'needs_human',done:'unseen_result',idle:'idle'});
const LIVE_AGY_TITLE = Object.freeze({working:'작업 중',blocked:'확인 필요',done:'응답 완료',idle:'대기 중'});

// Show the native terminal when the task feed has no row for it. A feed row
// always wins, and a native terminal never inherits a task or another machine.
export function mergeLiveAntigravity(feed,nativeSpaces,liveAgents){
  if(!liveAgents.length)return feed;
  const seen=new Set(feed.spaces.flatMap(space=>space.agents.flatMap(agent=>agent.nav
    ? [JSON.stringify([agent.nav.machine,agent.nav.pane_id])] : [])));
  const additions=new Map(), ids=new Set(feed.spaces.flatMap(space=>space.agents.map(agent=>agent.id)));
  for(const agent of liveAgents){
    if(!isAntigravity(agent))continue;
    const native=nativeSpaces.find(space=>space.id===agent.space), space=nativeTaskSpace(feed,native);
    if(!space||typeof agent.pane!=='string')continue;
    const machine=native.machine??null, prefix=machine===null?'':`${machine}/`;
    if(prefix&&!agent.pane.startsWith(prefix))continue;
    const pane_id=agent.pane.slice(prefix.length), id=`live:${agent.pane}`;
    if(!pane_id||pane_id.includes('/')||ids.has(id))continue;
    const key=JSON.stringify([machine,pane_id]);
    if(seen.has(key))continue;
    seen.add(key);
    ids.add(id);
    const rows=additions.get(space.id)||[];
    const statusKey=LIVE_AGY_STATE[agent.status]?agent.status:'idle';
    const rawTitle=agent.pane_name||agent.title;
    const cleanTitle=antigravityTitle(rawTitle,agent.address);
    const title=cleanTitle==='Antigravity'?(LIVE_AGY_TITLE[statusKey]||'대기 중'):cleanTitle;
    rows.push({id,family:'antigravity',title,status:statusKey,
      state:LIVE_AGY_STATE[statusKey],stage:0,issue:null,closing:null,nav:{pane_id,machine}});
    additions.set(space.id,rows);
  }
  return additions.size
    ? {...feed,spaces:feed.spaces.map(space=>additions.has(space.id)
      ? {...space,agents:[...space.agents,...additions.get(space.id)]}:space)}
    : feed;
}

// Native workspace headers, alerts and document panels surround retained task
// bodies. Translate packet anchors into that same, computer-filtered list.
export function hostedTaskLayout(layout, entries, computerAnchors=[]) {
  const anchors=new Map(computerAnchors),cards=[];let y=0;
  for(const entry of entries){
    const card=layout?.cards.find(card=>card.space.id===entry.task?.id);
    if(card){
      // Header 36 + border 1 + the card's 2px gaps; alertHeight adds the badge and alert rows.
      const header=39+(entry.alertHeight||0);
      const delta=y+header-(card.top+35);
      const next={...card,top:y,rows:card.rows.map(row=>({...row,y:row.y+delta}))};
      cards.push(next);
      anchors.set(card.space.id,{...layout.anchors.get(card.space.id),y:y+18,...(Number.isFinite(entry.memoryAnchorX)?{memoryAnchorX:entry.memoryAnchorX}:{})});
      // Shift each route anchor with its row. panelLayout already placed it
      // on the title line, which is not the middle of a two-line reason row.
      for(const row of next.rows)if(row.kind==='agent'){
        const anchor=layout.anchors.get(row.agent.id);
        anchors.set(row.agent.id,{...anchor,y:Number.isFinite(anchor?.y)?anchor.y+delta:row.y+row.height/2});
      }
    }
    y+=entry.height+12;
  }
  return {anchors,cards,height:y};
}

export function taskComputerAnchors(feed, rows, listHeight, headingHeight) {
  const result=[];
  for(const computer of feed?.computers||[]){
    const identities=new Set((feed.spaces||[]).filter(space=>space.computer===computer.id&&space.nav).map(space=>space.nav.machine));
    if(identities.size!==1)continue;
    const machine=[...identities][0],index=rows.findIndex(row=>row.name===machine);
    if(index<0)continue;
    result.push([computer.id,{kind:'computer',computer:computer.id,y:index*39+18-listHeight-headingHeight}]);
  }
  return result;
}

// Explicit row endpoints stay on those rows, even across spaces. Space-wide
// sends use headers, and a filtered remote endpoint uses its known computer.
export function panelMessageAnchors(feed,layout,event){
 return [panelFlowAnchor(feed,layout,event.from),panelFlowAnchor(feed,layout,event.to)];
}

// All flow lanes share one fixed right gutter (PANEL_FLOW.gutter): a wider
// sidebar widens the cards, never the gutter. The layout only changes when the
// sidebar crosses one of these widths (stacked stage, short stage bar, compact
// header), so nothing needs to redraw between them.
export const PANEL_BREAKPOINTS=Object.freeze([260,300,420]);
export function panelWidthClass(width){
 return PANEL_BREAKPOINTS.filter(edge=>width>=edge).length;
}
export function messageFlowGeometry(gutter){
 if(!Number.isFinite(gutter))return PANEL_FLOW;
 const width=Math.max(25,gutter-8);
 return {...PANEL_FLOW,gutter,width,computer:Math.min(PANEL_FLOW.computer,width-5),collaboration:Math.min(PANEL_FLOW.collaboration,width-12)};
}

export function computerFlow(feed,computer,flow=PANEL_FLOW){
 const local=taskComputerRecord(feed,null)?.id||feed.computers[0]?.id;
 const index=Math.max(0,feed.computers.filter(item=>item.id!==local).findIndex(item=>item.id===computer));
 return {...flow,computer:Math.min(flow.width,flow.computer+index*4)};
}
