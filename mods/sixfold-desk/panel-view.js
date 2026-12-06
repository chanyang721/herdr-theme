import {div, svg, image, PathBuilder} from 'gpui-kit';
import {h_flex, v_flex} from 'gpui-base';
import {spaces, panes, shared, setShared, run, settings} from 'herdr';
import {agentGroups, panelEventStates, panelSpaces, panelSpacePartners, PANEL_TIMING, PANEL_LEGS, agentRowState, agentHasReason, agentReason, agentCleanupLabel, agentWaitLabel, issueRowLabel, ROLE_LABELS, agentOtherIssues, agentParked} from './panel-model.js';
import {SESSION_STATES, sessionStatusGlyph} from './session-status.js';
import {motionEnabled, motionToggled, motionLabel, briefWindow} from './motion.js';
import {groupColors, paletteMode} from './collab-flow.js';
import {rowDetailParts} from './task-row-details.js';
import {PACKET_PIXELS, pixelUnitFor, snap, centred, pixelBlock, pixelRoute as drawPixelRoute, pixelRing, pixelArrival, pixelReceipt, ARRIVAL} from './pixel.js';
import {PANEL_FLOW, TITLE_MIN, panelFlowAnchor, panelMessageAnchors, messageFlowGeometry, computerFlow, antigravityIconPath} from './panel-host.js';

const MARK={working:'●',idle:'○',blocked:'!',done:'✓'};
const STATUS_LABEL={working:'작업 중',idle:'쉬는 중',blocked:'막힘',done:'완료'};
// The fourth slot is the step into the repository (accepted work is merged and pushed there).
const STAGES=['배분','작업','검수','레포 반영'];
const CLOSE=['보고 작성','경험·결정 저장','기억함 제안','닫힘'];
const RIGHT=PANEL_FLOW.gutter, ROW=24, REASON=14;
// The least a row title keeps in a narrow panel when chips share its line.
export {TITLE_MIN};
// A row gets the done highlight when a task event (never a message) lands on it.
export const rowArrival=(state,id)=>state.packets.some(event=>event.to===id&&event.phase==='ping'&&event.kind!=='message');
// Two blinks of the arrival row highlight fit in the ping phase.
const ROW_BLINK_MS=Math.round(PANEL_TIMING.pingMs/2);
// A flow pulse on a 1px pipe: as wide as the line, this long (px).
export const LINK_PULSE=5;
export const PANEL_GEOMETRY=Object.freeze({header:34,meta:20,issue:18,issueGap:6,issueIndent:12,row:ROW,reason:REASON,child:20,border:1,bottom:4,gap:4,padding:7,rightGutter:RIGHT,popoverGap:10});
// Rows with a keep/cleanup/closing reason reserve a second line; geometry and rendered height agree.
// The Slack / work-tool line is drawn, and takes height, only when one is connected.
export const panelMetaHeight=space=>space.slack||space.work?PANEL_GEOMETRY.meta:0;
export const agentRowHeight=(agent,child=false)=>child?PANEL_GEOMETRY.child:ROW+(agent?.closing?.blocked_reason||agentHasReason(agent)?REASON:0);
// Wake time for the earliest countdown text change among the feed's rows.
export function panelReasonWake(feed,now){
  let at=null;
  for(const agent of (feed?.spaces||[]).flatMap(space=>space.agents)){const next=agentReason(agent,now).nextAt;if(next!==null&&next>now&&(at===null||next<at))at=next;}
  return at;
}
// A row's animated status image plays only for the brief window after its state
// changes (motion.js); otherwise the still PNG. Sets view.animated, returns the wake.
export function briefRows(view,feed,motion,now=Date.now()){
  view.statusBrief??=briefWindow();
  const animated=new Set();
  for(const agent of (feed?.spaces||[]).flatMap(space=>space.agents)){
    const state=agentRowState(agent);
    // A working row keeps its spinner moving for as long as it works; the other
    // animated states play only briefly after they change (CPU, 11/17).
    if(motion&&state&&SESSION_STATES[state].animated&&(state==='working'||view.statusBrief.active(agent.id,state,now)))animated.add(agent.id);
  }
  view.animated=animated;
  return animated.size?view.statusBrief.nextAt(now):null;
}
export function panelCounts(feed){
  const counts={working:0,idle:0,blocked:0,done:0,total:0};
  for(const agent of (feed?.spaces||[]).flatMap(space=>space.agents)){
    if(agent.closing?.step===4)continue;
    counts.total++;
    counts[agent.status==='blocked'?'blocked':agent.status==='done'?'done':agent.status==='working'?'working':'idle']++;
  }
  return counts;
}
export function panelHeaderMetrics(space,width=224,{crowded=false}={}){
  const compact=width<420,proposals=space.memory?.proposals||0;
  // Optional split of the proposals: space-scoped memory and role (직군) memory.
  const spaceCount=space.memory?.space||0,roleCount=space.memory?.role||0,total=proposals||spaceCount+roleCount;
  const hasMemory=total>0||space.agents.some(agent=>agent.closing?.step>=3&&agent.closing.memory?.state==='proposed');
  const count=panelCounts({spaces:[space]}).working;
  const hasSplit=Boolean(spaceCount||roleCount);
  const showSplit=hasSplit&&(!compact||width>=300&&!crowded);
  const compactWidth=total>=1000?46:total>=100?40:total>9?32:22;
  const splitWidth=spaceCount&&roleCount
    ?Math.max(compact?84:96,(compact?64:74)+(String(spaceCount).length+String(roleCount).length)*(compact?5:6))
    :Math.max(compact?56:68,(compact?40:48)+String(spaceCount||roleCount).length*(compact?5:6));
  const memoryWidth=hasMemory?(showSplit?splitWidth:compact?compactWidth:64):0;
  const memoryLabel=showSplit
    ?(spaceCount&&roleCount?`공간 ${spaceCount} · 직군 +${roleCount}`:spaceCount?`공간 +${spaceCount}`:`직군 +${roleCount}`)
    :compact?`◈${total?` ${total}`:''}`
    :`기억 제안${total?` ${total}`:''}`;
  const memoryTooltip=hasSplit?['기억 제안',spaceCount&&`공간 ${spaceCount}건`,roleCount&&`직군 ${roleCount}건`].filter(Boolean).join(' · ')
    :`기억 제안${total?` ${total}`:''}`;
  const memoryTextSize=compact&&(showSplit||total>9)?8:9;
  const countWidth=count>0?(compact?(count>9?28:24):32):0;
  // The flow coordinate origin is the card's right edge. Derive the memory
  // badge centre from the same fixed widths and spacing used by its header.
  const memoryAnchorX=-(PANEL_GEOMETRY.padding+PANEL_GEOMETRY.border+countWidth+(countWidth?PANEL_GEOMETRY.gap:0)+memoryWidth/2);
  return {...PANEL_GEOMETRY,compact,hasMemory,memoryWidth,memoryLabel,memoryTooltip,memoryTextSize,countWidth,count,memoryAnchorX};
}
const qualified=(nav,key)=>nav?.machine?`${nav.machine}/${nav[key]}`:nav?.[key];
export function navigatePanelAgent(agent){
  if(!agent.nav||agent.closing?.step===4)return false;
  const target=qualified(agent.nav,'pane_id');
  const pane=panes().find(p=>p.pane===target);
  if(!pane)return false;
  run('pane.focus',{pane:pane.pane});return true;
}

// Heights are fixed, and all labels truncate. Routes share these exact row
// centres with the cards, including issue headings and collapsed agent lists.
export function panelLayout(feed, eventState, nativeSpaces=[],groupMap=null) {
  const anchors=new Map(), cards=[];
  let y=24;
  for(const computer of feed.computers){anchors.set(computer.id,{y:y+16,kind:'computer',computer:computer.id});y+=36;}
  y+=28;
  for(const space of panelSpaces(feed,nativeSpaces)){
    const groups=groupMap?.get(space.id)||agentGroups(space,{includeClosedIds:new Set(eventState.tags.keys())});
    const metaHeight=panelMetaHeight(space);
    const card={space,groups,top:y,rows:[],height:PANEL_GEOMETRY.header+metaHeight+2};
    anchors.set(space.id,{y:y+PANEL_GEOMETRY.border+PANEL_GEOMETRY.header/2,kind:'space',space:space.id,computer:space.computer});
    let row=y+PANEL_GEOMETRY.border+PANEL_GEOMETRY.header+metaHeight;
    // One gap between blocks, never two in a row.
    const gap=()=>{if(card.rows.length&&card.rows.at(-1).kind!=='issue-gap'){card.rows.push({kind:'issue-gap',y:row});row+=PANEL_GEOMETRY.issueGap;}};
    // Lead rows first, right under the Slack/Linear line, bound to no issue, with their sub-tasks.
    for(const agent of groups.coordinators||[]){
      const child=Boolean(groups.rowMeta?.get(agent.id)?.parent),height=agentRowHeight(agent,child);
      anchors.set(agent.id,{y:row+(child?height:ROW)/2,kind:'agent',space:space.id,computer:space.computer});
      card.rows.push({kind:'agent',agent,y:row,height,coordinator:true});row+=height;
      for(const fold of groups.coordinatorFolds||[])if(fold.after===agent.id){card.rows.push({kind:'children-more',fold,y:row,coordinator:true});row+=22;}
    }
    const groupRows=groups.grouped?groups.groups:[{issue:null,agents:groups.agents,folds:groups.folds}];
    // The folded 오늘 마무리 row (issues Linear finished today) comes after the working list; its
    // issues follow it only while it is expanded.
    let doneRow=false;
    const pushDone=()=>{
      if(doneRow||!groups.doneFold)return;doneRow=true;
      gap();
      card.rows.push({kind:'done-more',count:groups.doneFold.count,expanded:groups.doneFold.expanded,y:row});row+=22;
    };
    for(const group of groupRows){
      if(!group.agents.length&&!groups.grouped)continue;
      if(card.rows.at(-1)?.coordinator)gap();
      if(group.section==='done')pushDone();
      // Each issue opens its own block: a small gap before every issue after the first,
      // and its agents sit indented under the heading (cardView).
      if(groups.grouped&&group!==groupRows[0])gap();
      if(groups.grouped){card.rows.push({kind:'issue',group,y:row});row+=PANEL_GEOMETRY.issue;}
      for(const agent of group.agents){
        const child=Boolean(groups.rowMeta?.get(agent.id)?.parent),height=agentRowHeight(agent,child);
        // Routes meet the title line, which stays at the top of a two-line row.
        anchors.set(agent.id,{y:row+(child?height:ROW)/2,kind:'agent',space:space.id,computer:space.computer});
        card.rows.push({kind:'agent',agent,y:row,height});row+=height;
        for(const fold of group.folds||[])if(fold.after===agent.id){card.rows.push({kind:'children-more',fold,y:row});row+=22;}
      }
    }
    pushDone();
    // Parked sessions sit at the bottom of the card, outside every issue block.
    if(groups.parked?.length){
      gap();
      for(const agent of groups.parked){
        const child=Boolean(groups.rowMeta?.get(agent.id)?.parent),height=agentRowHeight(agent,child);
        anchors.set(agent.id,{y:row+(child?height:ROW)/2,kind:'agent',space:space.id,computer:space.computer});
        card.rows.push({kind:'agent',agent,y:row,height,parked:true});row+=height;
        for(const fold of groups.parkedFolds||[])if(fold.after===agent.id){card.rows.push({kind:'children-more',fold,y:row,parked:true});row+=22;}
      }
    }
    if(!card.rows.length){card.rows.push({kind:'empty',y:row});row+=ROW;}
    card.height=row-y+5;cards.push(card);y+=card.height+10;
  }
  return {anchors,cards,height:y};
}

// Codex rows draw the same mark and colour as the plan-usage chip above (mods/plan-usage/codex.svg,
// provider colour #10A37F), so one agent family looks the same in both places.
const CODEX_COLOR='#10A37F';
// Claude rows use the plan-usage chip's Anthropic mark and colour (#D97757). A row shows its family
// colour only while working; any other status draws the mark in the muted grey.
const CLAUDE_COLOR='#D97757';
const familyColor=(agent,status,t)=>status!=='working'?t.muted:agent.family==='codex'?CODEX_COLOR:agent.family==='claude'?CLAUDE_COLOR:t.foreground;
const familyIcon=(agent,status,t)=>{
  if(agent.family==='antigravity')return image(antigravityIconPath(status)).w(13).h(13).flex_none();
  const glyph=agent.family==='codex' ? svg('mods/sixfold-desk/icons/codex-mark.svg').size(13).flex_none()
    : agent.family==='claude' ? svg('mods/plan-usage/claude.svg').size(13).flex_none()
    : div().size(12).flex_none().rounded(3).border(1);
  return glyph.text_color(familyColor(agent,status,t));
};
export function toolIcon(tool,t){
  if(tool==='linear')return image('mods/sixfold-desk/icons/tool-linear.svg').size(11).flex_none();
  if(tool==='jira')return image('mods/sixfold-desk/icons/tool-jira.svg').size(11).flex_none();
  return div().size(10).flex_none().rounded(2).border(1).border_color(t.dim).tooltip(tool||'업무 도구');
}
function spaceIcon(color){
  return svg('mods/sixfold-desk/icons/space-grid.svg').size(12).flex_none().text_color(color);
}
const square=(color,filled=false,size=6)=>div().size(size).flex_none().rounded(1).border(1).border_color(color)
  .when(filled,e=>e.bg(color));
const text=(value,color,size=10)=>div().min_w(0).truncate().text_size(size).text_color(color).child(value);

// Cleanup label colours: waiting reads like the moon glyph, saving and closing
// keep the teal closing tone, closed is dimmed with its row.
const cleanupTone=(kind,t)=>kind==='cleanup_wait'?(t.ansi5||t.muted):kind==='closed'?t.dim:(t.ansi6||t.accent);
const roleViewTone=(tone,color,t)=>tone==='warn'?t.blocked:tone==='accent'?t.accent:tone==='review'?(t.ansi5||t.accent):tone==='teal'?(t.ansi6||t.accent):tone==='active'?color:t.muted;
// A parked row's stage slot names the state and, when the producer gives a reopen id and allows it, the reopen action.
const parkedCanReopen = agent => Boolean(agent.parked?.reopen_id) && agent.parked.reopenable !== false;
function parkedLabel(agent,width,reopening){
  const reopenable=parkedCanReopen(agent);
  return reopening?'다시 여는 중…':width<300||!reopenable?'보관됨':'보관됨 · 다시 열기';
}
function stageBar(agent,tag,color,t,motion,width,cleanup=null,reason='',waitLabel=null,reopening=false){
  if(agentParked(agent)){
    const label=parkedLabel(agent,width,reopening),tone=parkedCanReopen(agent)?(t.ansi6||t.accent):t.muted;
    return h_flex().w(width<300?64:120).h(18).flex_none().items_center().justify_end()
      .tooltip([agent.parked?.reason,label].filter(Boolean).join(' · '))
      .child(text(label,tone,9).id(`panel-parked-${agent.id}`).accessibility_label(label));
  }
  const closing=agent.closing;
  const rv=agent.role_view||null;
  const blocked=agent.status==='blocked'||Boolean(closing?.blocked_reason);
  const tone=closing?(t.ansi6||t.accent):color;
  const active=closing?closing.step-1:Math.max(-1,Math.min(4,agent.stage-1));
  const tip=closing?closing.blocked_reason||CLOSE[active]:rv?(rv.detail||rv.label):agent.stage===5?(agent.status==='done'?'완료':'수락됨·정리 전'):STAGES[active]||'대기·계획';
  const slot=h_flex().w(width<300?64:120).h(18).flex_none().gap(2).items_center().justify_end().tooltip([tag?.label,reason||tip].filter(Boolean).join(' · '));
  if(rv&&!closing){
    if(tag)return slot.child(text(tag.label,blocked?t.blocked:tone,9).flex_1());
    if(cleanup)return slot.child(text(cleanup.text,cleanupTone(cleanup.kind,t),9).id(`panel-cleanup-${agent.id}`)
      .accessibility_label(reason||cleanup.text));
    const narrow=width<300,rvColor=roleViewTone(rv.tone,color,t),labelText=narrow?rv.short_label:rv.label;
    slot.child(text(labelText,rvColor,9).id(`panel-role-view-${agent.id}`).accessibility_label(rv.detail||rv.label));
    if(!narrow&&rv.steps){
      slot.child(h_flex().id(`panel-role-steps-${agent.id}`).gap(2).flex_none().items_center().children(
        Array.from({length:rv.steps.total},(_,index)=>div().id(`panel-role-step-${agent.id}-${index}`).w(8).h(3).flex_none()
          .bg(index<rv.steps.current?rvColor:t.border))));
    }
    return slot;
  }
  // A transient message/event tag must not hide an explicit waiting reason.
  // Event packet and arrival effects still run on this row.
  if(waitLabel)return slot.child(text(waitLabel,t.muted,9).id(`panel-wait-${agent.id}`)
    .accessibility_label(reason||waitLabel));
  if(tag)return slot.child(text(tag.label,blocked?t.blocked:tone,9).flex_1());
  // The short cleanup label takes the stage slot itself: same width and height,
  // so the row stays one line and nothing beside it moves.
  if(cleanup)return slot.child(text(cleanup.text,cleanupTone(cleanup.kind,t),9).id(`panel-cleanup-${agent.id}`)
    .accessibility_label(reason||cleanup.text));
  // Mockup ㉑: a blocked task paints only the stage it is stuck on; finished stages keep their colour.
  const stuck=blocked?Math.max(0,active):-1;
  return slot.children(STAGES.map((_,index)=>div().id(`panel-stage-${agent.id}-${index}`).w(9).h(3).flex_none()
    .bg(index===stuck?t.blocked:index<=active?tone:t.border)));
}
export function agentRow(view,agent,space,tag,state,color,t,motion){
  const compact=(view.panelWidth||224)<420;
  const meta=view.rowMeta?.get(agent.id),child=Boolean(meta?.parent);
  const depth=child?Math.max(1,Math.min(6,meta.depth||1)):0;
  const detail=rowDetailParts({errorLabel:agent.report_missing?'보고 없음':agent.error,
    unread:agent.unread,quota:agent.usage,
    remoteName:agent.nav?.machine||space.nav?.machine?view.names?.get(space.computer)||'원격 컴퓨터':null},t,{compact,motion});
  // Task/closing warnings remain in the stage bar and tooltip; the status mark
  // follows the producer's observed pane status.
  const status=agent.status;
  // Mockup 26: the producer's seven-state glyph replaces the four-status mark
  // when present; an older feed keeps the mark. The full reason remains in the tooltip; short categories share the stage slot.
  const rowState=agentRowState(agent);
  const reasonText=child?'':agent.closing?.blocked_reason||agentReason(agent,view.now??Date.now()).text;
  const stateLabel=rowState?SESSION_STATES[rowState].label:STATUS_LABEL[status]||'';
  const reasonLine=reasonText?(reasonText.startsWith(stateLabel)?reasonText:[stateLabel,reasonText].filter(Boolean).join(' · ')):'';
  const pulse=rowArrival(state,agent.id);
  const born=state.spawning.has(agent.id);
  const birthAge=state.active?.find(event=>(event.kind==='spawn'||event.allocation?.kind==='new')&&event.to===agent.id)?.elapsed||0;
  const ghost=born&&motion&&birthAge<PANEL_TIMING.packetMs;
  const stacked=false;
  const others=agentOtherIssues(agent),role=ROLE_LABELS[agent.role]||'',narrow=(view.panelWidth||224)<300;
  // The chip names the group (a recorded profession, else the producer's role_group label); the
  // operational role (구현·검수·통합) is its colour and tooltip. Without a group it is the role itself.
  const short=value=>value?(/^[a-z]{2,4}$/.test(value.id)?value.id.toUpperCase():value.label):'';
  const profession=agent.profession?.label||'',group=short(agent.profession)||agent.role_group?.label||'';
  const roleText=group||role;
  const roleTone=agent.profession?.id==='clo'||agent.role_view?.kind==='clo'?(t.ansi6||t.accent):agent.coordinator?t.accent:agent.role==='review'?t.ansi5:agent.role==='integrate'?t.ansi6:null;
  const heldTip=others.length?`맡은 이슈 ${others.length+1}개\n지금: ${agent.own_issue||agent.issue||'이슈 미확인'}\n${others.join(', ')}`:'';
  const tagTip=[profession&&`직무 ${profession}`,!profession&&group&&`역할군 ${group}`,agent.coordinator&&'리드 칸 · 이슈에 묶이지 않음',role&&`역할 ${role}`,heldTip].filter(Boolean).join('\n');
  const hasReason=!child&&Boolean(reasonLine);
  const rowHeight=agentRowHeight(agent,child);
  const line=h_flex().id(`panel-agent-content-${agent.id}`).w_full().min_w(0).when(hasReason,e=>e.h(ROW).flex_none()).gap(5).items_center().opacity(ghost?0:1)
    .when(born&&motion,e=>e.transition('opacity',{duration:180,easing:'ease-out'}));
  const parked=agentParked(agent);
  const reopenId=parked&&agent.parked?.reopenable!==false?agent.parked?.reopen_id||null:null;
  const reopening=Boolean(reopenId&&view.reopenBusy?.[reopenId]);
  const knowledge=agent.knowledge?.count>0?agent.knowledge:null;
  const knowledgeTip=knowledge?`지식 ${knowledge.count}건 실림`:'';
  const dimmed=!parked&&(rowState?rowState==='closed':status==='done');
  const row=(hasReason?v_flex():h_flex()).id(`panel-agent-${agent.id}`).relative().h(rowHeight).flex_none().pl(child?30+(depth-1)*16:7).pr(7)
    .when(!hasReason,e=>e.gap(5).items_center()).rounded(3)
    .opacity(parked?0.72:dimmed||agent.report_missing?0.52:1)
    .when(born,e=>e.border(1).border_dashed().border_color(color))
    .when(parked&&!born,e=>e.border(1).border_dashed().border_color(t.border))
    .tooltip([agent.title,tagTip,agent.role_view?.detail,knowledgeTip,agent.parked?.reason,agent.tooltip_addr,agent.closing?.blocked_reason,reasonLine,detail.tooltip].filter(Boolean).join('\n'))
    // A parked row opens nothing to focus; when reopenable, a click asks the producer to reopen it.
    .when(!parked&&Boolean(agent.nav)&&agent.closing?.step!==4,e=>e.cursor_pointer().hover(h=>h.bg(t.hover))
      .on_click((_event,cx)=>{cx.stop_propagation();navigatePanelAgent(agent);}))
    .when(Boolean(reopenId&&view.reopenParked),e=>e.cursor_pointer().hover(h=>h.bg(t.hover))
      .on_click((_event,cx)=>{cx.stop_propagation();if(!reopening)view.reopenParked(reopenId,cx);}));
  line
    .child(div().relative().size(13).flex_none().child(familyIcon(agent,status,t)).when(Boolean(detail.remoteBadge),e=>e.child(detail.remoteBadge)))
    // Role chip (구현·검수·통합): a review task that kept its original title still reads as a review.
    .when(!narrow&&Boolean(roleText),e=>e.child(div().id(`panel-role-${agent.id}`).flex_none().when(Boolean(group),e=>e.max_w(120).truncate()).px(3).rounded(3).border(1)
      .border_color(roleTone||t.border).text_size(8).text_color(roleTone||t.muted)
      .accessibility_label(tagTip).child(roleText)))
    // A narrow panel keeps the title readable: one shrinkable chip (검+1) and a minimum title width.
    .when(narrow&&Boolean(roleText||others.length),e=>e.child(div().id(`panel-tags-${agent.id}`).min_w(0).truncate().px(2).rounded(3).border(1)
      .border_color(roleTone||t.border).text_size(8).text_color(roleTone||t.muted).tooltip(tagTip)
      .accessibility_label(tagTip).child(`${group||(role?role[0]:'')}${others.length?`+${others.length}`:''}`)))
    .child(text(agent.title||'Untitled task',t.foreground,11).id(`panel-title-${agent.id}`).flex_1().when(narrow&&Boolean(roleText||others.length),e=>e.min_w(TITLE_MIN)))
    // Knowledge loaded into the session: a small count pill (the row tooltip carries it on a narrow panel).
    .when(!narrow&&!child&&Boolean(knowledge),e=>e.child(div().id(`panel-knowledge-${agent.id}`).flex_none().px(3).rounded(3).border(1)
      .border_color(t.ansi6||t.accent).text_size(8).text_color(t.ansi6||t.accent).tooltip(knowledgeTip)
      .accessibility_label(knowledgeTip).child(knowledge.label||`지식 ${knowledge.count}`)))
    // A session holding several issues sits under its current one; the others are counted, listed on hover.
    .when(!narrow&&others.length>0,e=>e.child(div().id(`panel-issues-${agent.id}`).flex_none().px(3).rounded(3).bg(t.surface)
      .text_size(8).text_color(t.muted).tooltip(heldTip)
      .accessibility_label(`다른 이슈 ${others.length}개: ${others.join(', ')}`).child(`+${others.length} 이슈`)))
    .when(Boolean(detail.unreadBadge),e=>e.child(detail.unreadBadge));
  if(child)row.child(div().id(`panel-child-branch-${agent.id}`).absolute().left(18+(depth-1)*16).top(0).w(8).h(PANEL_GEOMETRY.child/2)
    .border_l(1).border_b(1).border_color(t.border));
  if(child)line.child(div().id(`panel-child-dot-${agent.id}`).size(5).flex_none().rounded(3)
    .bg(detail.statusColor|| (status==='blocked'?t.blocked:status==='working'?color:t.dim)));
  const cleanup=child?null:agentCleanupLabel(agent,view.now??Date.now());
  const waitLabel=child||cleanup?null:agentWaitLabel(agent);
  const showStage=!child&&(parked||agent.closing||tag||cleanup||waitLabel||Boolean(agent.role_view)||agent.stage!==5&&status!=='done');
  if(showStage&&!stacked)line.child(stageBar(agent,tag,color,t,motion,view.panelWidth||224,cleanup,reasonLine,waitLabel,reopening));
  const remembered=agent.closing?.memory;
  // Error and quota marks still take the slot; otherwise a producer state draws
  // its glyph, held still during an event tag on this row.
  const glyph=!detail.statusMark&&rowState&&!child?sessionStatusGlyph({state:rowState,reason:reasonText},t,{id:agent.id,size:12,motion:motion&&Boolean(view.animated?.has(agent.id)),eventActive:Boolean(tag)}):null;
  if(glyph)line.child(div().id(`panel-status-${agent.id}`).w(12).flex_none().child(glyph));
  else if(!child||detail.statusMark)line.child(div().id(`panel-status-${agent.id}`).w(9).flex_none().text_size(10)
    .text_color(detail.statusColor|| (status==='blocked'?t.blocked:status==='working'?color:t.dim))
    .tooltip(remembered?`${remembered.state==='pending'?'기억 저장 대기':remembered.state==='saved'?'기억함에 저장됨':'기억 제안'}${remembered.proposals?` ${remembered.proposals}`:''}`:status)
    .child(detail.statusMark||(remembered?(remembered.state==='pending'?'◌':'◈'):MARK[status])||'?'));
  row.child(line);
  if(hasReason)row.child(div().id(`panel-reason-${agent.id}`).w_full().min_w(0).h(REASON).pl(18).truncate()
    .text_size(9).text_color(dimmed?t.dim:t.muted).accessibility_label(reasonLine).child(reasonLine));
  // The arrival ("done") highlight, made to be seen (2026-11-10): an overlay, so
  // the row never shifts, with a 2px border in the foreground (>=8:1 on every
  // sixfold surface), a tint of the event colour and two short blinks within
  // the ping phase. Motion off keeps it steady.
  if(pulse)row.child(div().id(`panel-arrival-${agent.id}`).absolute().left(0).top(0).right(0).bottom(0).rounded(3)
    .border(ARRIVAL.thickness).border_color(t.foreground).bg(color+'33')
    .when(motion,e=>e.loop('opacity',{from:0.35,to:1,period:ROW_BLINK_MS,easing:'ease-in-out'})));
  return row;
}

export function cardView(view,card,state,color,computerNames,t,motion,rowEntities=null,{bodyOnly=false}={}){
  const {space,groups}=card;
  const sharing=Boolean(space.share);
  const partners=panelSpacePartners(view.feed||view.panelState?.feed,space.id);
  const localPartner=partners[0],partnerLabel=localPartner?localPartner.name+(partners.length>1?` +${partners.length-1}`:''):'';
  const metrics=panelHeaderMetrics(space,view.panelWidth||224,{crowded:Boolean(space.role_group||sharing||localPartner)});
  const {compact,memoryWidth,countWidth,count}=metrics;
  const localTone=paletteMode(t)==='light'?'#56307D':'#c3a6ff';
  const selected=space.native?.active;
  const memory=state.packets.some(event=>event.kind==='memory'&&event.to===space.id&&event.phase==='ping');
  const memoryBadge=metrics.hasMemory?view.memoryBadge?.(space)||null:null;
  const box=v_flex().id(`panel-space-${space.id}`).relative().flex_none().min_w(0).overflow_hidden();
  if(!bodyOnly)box.ml(8).mr(RIGHT).mb(10).rounded(6).border(1).border_color(sharing?color:t.border).bg(t.chrome);
  if(!bodyOnly)box.child(h_flex().h(PANEL_GEOMETRY.header).min_w(0).overflow_hidden().flex_none().px(7).gap(4).items_center().rounded(5).bg(selected?t.selected:t.surface)
    .border_l(3).border_color(color).when(Boolean(space.native),e=>e.cursor_pointer().on_click(()=>run('space.select',{id:space.native.id})))
    .child(spaceIcon(t.muted)).child(text(space.name,t.foreground,compact?11:12).id(`panel-space-name-${space.id}`).font_bold().flex_1()
      .min_w(TITLE_MIN).tooltip(space.name))
    // What the whole space is (the producer's role_group): one shrinkable chip beside the name. The name keeps
    // TITLE_MIN like a row title; a narrow panel caps the chip harder and its tooltip keeps the label.
    .when(Boolean(space.role_group),e=>e.child(div().id(`panel-space-role-${space.id}`).min_w(0).max_w((view.panelWidth||224)<300?40:110).truncate()
      .px(4).rounded(3).border(1).border_color(color).text_size(9).text_color(color)
      .tooltip(space.role_group.label).accessibility_label(space.role_group.label).child(space.role_group.label)))
    .when(sharing,e=>e.child(h_flex().id(`panel-partner-${space.id}`).h(18).rounded(9).border(1).border_color(color+'66').bg(color+'26').px(compact?4:7).gap(3).items_center().max_w((view.panelWidth||224)<300?48:95).min_w(0).tooltip(computerNames.get(space.share.computer)||'공유 컴퓨터')
      .child(svg('mods/sixfold-desk/icons/device-computer.svg').size(12).flex_none().text_color(color))
      .child(text(computerNames.get(space.share.computer)||'공유 컴퓨터',color,10))))
    .when(Boolean(localPartner),e=>e.child(h_flex().id(`panel-local-partner-${space.id}`).h(18).rounded(9)
      .border(1).border_color(localTone+'5c').bg(localTone+'1f').px(compact?4:7).gap(3).items_center()
      .max_w((view.panelWidth||224)<300?(sharing?32:48):95).min_w(0).tooltip(partners.map(partner=>partner.name).join(', '))
      .child(svg('mods/sixfold-desk/icons/link.svg').size(11).flex_none().text_color(localTone)).child(text(partnerLabel,localTone,10))))
    .when(metrics.hasMemory,e=>e.child(h_flex().id(`panel-memory-${space.id}`).w(memoryWidth).flex_none().px(compact?2:4).h(16).items_center().justify_center().rounded(3).bg(memory?color:t.selected)
      .text_color(memory?t.background:t.ansi6||t.accent).text_size(metrics.memoryTextSize).tooltip(metrics.memoryTooltip)
      // The space's own workspace badge (when one opens something) also opens from this count.
      .when(Boolean(memoryBadge),e=>e.cursor_pointer()
        .on_click((_event,cx)=>{cx.stop_propagation();view.activateBadge?.(memoryBadge);}))
      .child(div().min_w(0).truncate().child(metrics.memoryLabel))))
    .when(count>0,e=>e.child(text(`◌ ${count}`,t.muted,compact?8:10).w(countWidth).flex_none())));
  // One line for both tools: Slack (channel · unread) and the work tool (project name · unread).
  // Linear alerts sit on its chip, which opens the issue search with the alerted issues on top.
  const alerts=view.cardAlerts?.(space)||null,linearUnread=space.work?.tool==='linear'?alerts?.linear||0:0;
  // A long project name is cut so the Slack channel keeps room on the same line.
  const tool=h_flex().id(`panel-tool-${space.id}`).gap(5).items_center().min_w(0).flex_none().max_w(Math.round((view.panelWidth||224)*0.55))
    .when(Boolean(space.work),e=>e.child(toolIcon(space.work.tool,t)))
    .child(text(space.work?space.work.name||space.work.key:'',space.work?t.muted:t.dim,9))
    .when(linearUnread>0,e=>e.child(text(`미확인 ${linearUnread}`,t.accent_foreground||t.background,9).px(4).rounded(3).bg(t.accent).font_bold()
      .id(`panel-tool-unread-${space.id}`)))
    .when(Boolean(space.work),e=>e.cursor_pointer().tooltip(`${space.work.key}\n${linearUnread?`새 알림 ${linearUnread}건 · `:''}이번 주 · 마일스톤 · 전체 이슈`));
  const slackUnread=alerts?.slack||0,slackShown=Boolean(space.slack)||Boolean(alerts?.hasSlack);
  // The Slack mark and its unread count are one chip (as the Linear chip is), the channel after it.
  const slack=h_flex().id(`panel-slack-${space.id}`).gap(5).items_center().min_w(0).flex_1()
    .when(slackShown,e=>e.child(h_flex().id(`panel-slack-mark-${space.id}`).gap(2).items_center().flex_none()
      .child(image('mods/sixfold-desk/icons/slack.svg').size(11).flex_none())
      .when(slackUnread>0,e=>e.child(text(String(slackUnread),t.accent_foreground||t.background,9).px(4).rounded(3).bg(t.accent).font_bold().flex_none()
        .id(`panel-slack-unread-${space.id}`)))))
    .child(text(space.slack?.channel||'',space.slack?t.muted:t.dim,9).flex_1())
    .when(!slackShown&&slackUnread>0,e=>e.child(text(String(slackUnread),t.accent_foreground||t.background,9).px(4).rounded(3).bg(t.accent).font_bold().flex_none()))
    // The Slack copy has stopped: say so rather than show a quiet 0.
    .when(Boolean(alerts?.delay),e=>e.child(text('사본 지연',t.blocked||t.muted,9).flex_none().id(`panel-slack-delay-${space.id}`)))
    .when(Boolean(alerts?.hasSlack),e=>e.cursor_pointer().tooltip(`Slack 알림${slackUnread?` 미확인 ${slackUnread}건`:''}${alerts?.delay?`\nSlack 사본이 ${alerts.delay}시간째 멈춤 (마지막 메시지 ${alerts.delayAt}) · 새 멘션이 늦게 보일 수 있음`:''}`));
  const badges=view.cardBadges?.(space)||null;
  // One unread count for the whole space (Slack, Linear and GitHub); it opens the 알림 tab.
  const unread=view.issuePopover?view.unreadBadge?.(space)?.(t)??null:null;
  if(panelMetaHeight(space))box.child(h_flex().h(PANEL_GEOMETRY.meta).flex_none().px(7).gap(5).items_center()
    .when(Boolean(badges),e=>e.child(badges.view(t)))
    .child(alerts?.hasSlack&&view.slackAlerts?view.slackAlerts(space,slack,t):slack)
    .child(space.work&&view.issuePopover?view.issuePopover(space,tool,t):tool)
    .when(Boolean(unread),e=>e.child(unread)));
  for(const row of card.rows){
    if(row.kind==='issue'){
      const issue=row.group.issue,finished=issue?.state==='done'||row.group.kind==='closed';
      const status=issueRowLabel(row.group);
      box.child(h_flex().id(`panel-issue-${space.id}-${issue?.key||'none'}`).h(PANEL_GEOMETRY.issue).flex_none().px(7).gap(4).items_center().bg(t.surface).opacity(finished?0.5:1)
        .when(Boolean(issue?.status),e=>e.tooltip(`${issue.key} · Linear ${issue.status}`))
        .child(toolIcon(space.work.tool,t)).child(text(issue?.key||'이슈 없음',color,9).flex_none())
        .child(text(issue?.title||'',t.muted,9).flex_1())
        .when(Boolean(issue)&&!issue.from_ledger&&(issue.pinned===true&&!issue.week||typeof issue.pinned!=='boolean'&&space.issue_catalog&&!space.issue_catalog.week.some(item=>item.key===issue.key)),e=>e.child(text('가져옴',t.ansi6||t.accent,8)))
        .child(text(status,issue?.state==='blocked'?t.blocked:row.group.working>0?color:t.dim,8).flex_none()));
    }
    else if(row.kind==='done-more')box.child(h_flex().id(`panel-done-${space.id}`).h(22).flex_none().pl(8).pr(8).items_center().cursor_pointer()
      .tooltip('Linear에서 오늘 끝난 이슈 (완료·취소·중복)')
      .on_click((_event,cx)=>{cx.stop_propagation();view.toggleIssues?.(space.id);})
      .child(text(`${row.expanded?'▾':'▸'} 오늘 마무리 ${row.count}`,t.dim,10)));
    else if(row.kind==='issue-gap')box.child(div().h(PANEL_GEOMETRY.issueGap).flex_none());
    else if(row.kind==='agent'){
      const agentView=rowEntities?.get(row.agent.id)||agentRow(view,row.agent,space,state.tags.get(row.agent.id),state,color,t,motion);
      // Under an issue heading the agents are indented, with a thin guide line, so each
      // issue reads as its own group. Ungrouped cards keep the flat rows.
      // A coordinator sits flat under the Slack/Linear line, outside every issue block.
      box.child(groups?.grouped&&!row.coordinator&&!row.parked?div().id(`panel-issue-indent-${row.agent.id}`).relative().flex_none().pl(PANEL_GEOMETRY.issueIndent)
        .child(div().absolute().left(7).top(0).bottom(0).w(1).bg(t.border))
        .child(agentView):agentView);
    }
    else if(row.kind==='children-more'||row.kind==='issues-more')box.child(h_flex().id(`panel-fold-${space.id}-${row.fold?.parent||'issues'}`).h(22).flex_none()
      .pl(row.fold?30+Math.min(6,view.rowMeta?.get(row.fold.parent)?.depth||0)*16:8).pr(8).items_center().cursor_pointer()
      .on_click((_event,cx)=>{cx.stop_propagation();row.fold?view.toggleChildren?.(row.fold.parent):view.toggleIssues?.(space.id);})
      .when(Boolean(row.fold?.unknown),e=>e.tooltip(`이슈를 알 수 없는 하위 작업 ${row.fold.unknown}개 · 부모 작업 밑에 접어 둠`))
      .child(text((row.fold?.expanded||row.expanded)?'접기':`+${row.fold?.hidden??row.count}${row.fold?(row.fold.unknown?' 하위 작업 · 이슈 미확인':' 하위 작업'):'개 이슈'}`,t.dim,10)));
    else box.child(h_flex().h(ROW).px(8).items_center().child(text('진행 중인 작업 없음',t.dim,10)));
  }
  return box.child(div().h(4).flex_none());
}

function routePath(from,to,lane,endX,origin=0,startX=0){
  const r=Math.min(6,Math.abs(to-from)/2),sign=to>=from?1:-1;
  const path=PathBuilder.stroke(1).move_to(origin+startX,from);
  if(!r)return path.line_to(origin+endX,from).build();
  return path.line_to(origin+lane-r,from)
    .cubic_bezier_to(origin+lane,from+sign*r,origin+lane,from,origin+lane,from)
    .line_to(origin+lane,to-sign*r)
    .cubic_bezier_to(origin+lane-r,to,origin+lane,to,origin+lane,to)
    .line_to(origin+endX,to).build();
}
// Event lines and packets are pixel art (pixel.js), in whole device pixels at
// the current zoom.
export function pixelUnit(){return pixelUnitFor(settings()?.zoom);}
export function pixelRoute(from,to,lane,startX,endX,color,u=pixelUnit(),id=null){return drawPixelRoute(from,to,lane,startX,endX,color,u,id);}
export function route(id,a,b,color,{dashed=false,packet=null,motion=false,relation=false,flow=PANEL_FLOW,done=color}={}){
  const remote=a.computer&&b.computer&&a.computer!==b.computer;
  const top=Math.min(a.y,b.y),height=Math.max(2,Math.abs(b.y-a.y));
  const lane=relation?6:dashed?flow.computer:packet?(packet.routeLane?flow.messageNext:flow.message):flow.collaboration;
  const startX=a.x??(packet?flow.endpoint:0),endX=b.x??(packet?flow.endpoint:0);
  const base=div().id(`panel-route-${id}`).absolute().right(flow.right).top(top).w(flow.width).h(height+3);
  if(packet?.kind==='message'){
    // A message uses the same grammar as every other event packet (2026-11-10):
    // the pixel line, the pixel block, the same corner timing and the same
    // departure and arrival rings. Motion off draws nothing.
    if(!motion)return base;
    // A remote send follows its dashed computer pipe and colour, never a
    // second solid connection across the other lanes.
    const line=remote?route(`${id}-pipe`,a,b,color,{dashed:true,flow}).right(0).top(0):pixelRoute(a.y-top,b.y-top,lane,startX,endX,color,undefined,`panel-line-${id}`);
    // Only the line fades; the arrival mark stays lit for its own hold.
    base.child(line.opacity(packet.phase==='fade'?0.2:1).transition('opacity',900));
    packetMarks(base,id,packet,{startX,endX,lane:remote?flow.computer:lane,from:a.y-top,to:b.y-top},color,done);
    return base;
  }
  if(dashed){
    // Dashes remain visible for the lifetime of a connection. They carry no
    // pulse: a forever loop kept GPUI redrawing the window every frame.
    const radius=Math.min(3,height/2);
    for(let y=radius;y<height-radius;y+=8)base.child(div().absolute().left(lane).top(y).w(1).h(Math.min(3,height-radius-y)).bg(color));
    for(const y of [0,height])for(let x=0;x<lane-radius;x+=7)base.child(div().absolute().left(x).top(y).w(Math.min(4,lane-radius-x)).h(2).bg(color));
    // Stepped pixel elbows join the dashes to the vertical run.
    const u=pixelUnit(),x=snap(lane,u);
    for(const [dx,y] of [[-3,0],[-2,1],[-1,2],[-3,height],[-2,height-1],[-1,height-2]])base.child(pixelBlock(x+dx*u,snap(y,u),u,u,color));
  }else if(packet){
    base.child(pixelRoute(a.y-top,b.y-top,lane,startX,endX,color,undefined,`panel-line-${id}`)
      .opacity(packet.phase==='fade'?0.2:1).when(motion,e=>e.transition('opacity',900)));
    if(motion)packetMarks(base,id,packet,{startX,endX,lane,from:a.y-top,to:b.y-top},color,done);
  }else{
    // Stationary brackets keep their thin vector line.
    const origin=Math.max(0,-startX,-endX);
    const path=routePath(a.y-top,b.y-top,lane,endX,origin,startX);
    base.child(window.paint_path(path,color).absolute().left(-origin).top(0).w(flow.width+origin).h(height+3));
    if(packet?.phase==='fade')base.opacity(0.2).when(motion,e=>e.transition('opacity',900));
    if(packet&&motion)packetMarks(base,id,packet,{startX,endX,lane,from:a.y-top,to:b.y-top},color);
  }
  return base;
}

// One event packet on its line, shared by messages and task events: a 3x3 pixel
// block that leaves the source row, runs along the lane and enters the target
// row, one finite native transition per corner, centred on the 1px line. A
// square 1px ring opens at departure. A message lands with one small blink in
// its colour; a task event lights the done mark in `done`, a colour that
// contrasts with the background. No per-frame JavaScript.
function packetMarks(base,id,packet,{startX,endX,lane,from,to},color,done=color){
  const u=pixelUnit();[startX,endX,lane,from,to]=[startX,endX,lane,from,to].map(value=>snap(value,u));
  if(['start','travel'].includes(packet.phase)){
    const elapsed=packet.elapsed;
    const [leave,down,enter]=PANEL_LEGS;
    const point=elapsed<leave?{x:startX,y:from,ms:1}
      :elapsed<down?{x:lane,y:from,ms:down-leave}
      :elapsed<enter?{x:lane,y:to,ms:enter-down}
      :{x:endX,y:to,ms:PANEL_TIMING.packetMs-enter};
    const side=PACKET_PIXELS*u,offset=centred(PACKET_PIXELS,u);
    base.child(pixelBlock(point.x-offset,point.y-offset,side,side,color,`panel-packet-${id}`)
      .transition('left',{duration:point.ms,easing:'ease-in-out'})
      .transition('top',{duration:point.ms,easing:'ease-in-out'}));
  }
  base.child(pixelRing(`panel-sender-${id}`,startX,from,packet.phase!=='start',color,u));
  const landed=['ping','fade'].includes(packet.phase);
  // A message lands with the departure's ring and one small blink in its own
  // colour; only a task event gets the done mark (2px foreground ring, second blink, core block).
  if(packet.kind==='message')base.children(pixelReceipt(`panel-receiver-${id}`,endX,to,landed,color,u));
  else base.children(pixelArrival(`panel-receiver-${id}`,endX,to,landed,done,u));
}

export function panelFlowLayer(feed,layout,state,color,t,motion,width,gutter=null){
  const flow=messageFlowGeometry(gutter);
  const localTone=paletteMode(t)==='light'?'#56307D':'#c3a6ff';
  const remoteId=(a,b)=>{
    const local=feed.spaces.find(space=>space.nav?.machine===null)?.computer||feed.computers[0]?.id;
    return a.computer!==local?a.computer:b.computer;
  };
  const drawRoute=(id,a,b,tone,options={})=>route(id,a,b,tone,{...options,
    flow:a.computer!==b.computer?computerFlow(feed,remoteId(a,b),flow):flow});
  const remoteTone=(a,b)=>color(`computer:${remoteId(a,b)}`);
  const layer=div().absolute().left(0).top(0).w_full().h(layout.height);
  // A filtered-out source still keeps its computer-to-computer connection.
  // Only its workspace/session rows disappear from the selected list.
  const computerPairs=new Set();
  for(const space of feed.spaces){
    if(!space.share)continue;
    const a=layout.anchors.get(space.computer),b=layout.anchors.get(space.share.computer);
    if(!a||!b)continue;
    const pair=[a.computer,b.computer].sort().join('|');if(computerPairs.has(pair))continue;computerPairs.add(pair);
    const tone=remoteTone(a,b);
    layer.child(drawRoute(`share-computers-${space.id}`,a,b,tone,{dashed:true,motion}));
    for(const [index,end] of [a,b].entries())layer.child(div().id(`panel-share-end-${space.id}-${index}`).absolute().right(flow.gutter-3).top(end.y-3)
      .when(space.share.kind==='agent',e=>e.size(6).rounded(3).bg(tone))
      .when(space.share.kind==='space',e=>e.child(square(tone,false))));
  }
  for(const card of layout.cards){
    const s=card.space;if(!s.share)continue;
    const from=layout.anchors.get(s.share.kind==='agent'?s.share.agent_id:s.id),to=layout.anchors.get(s.share.computer);
    if(!from||!to)continue;
    const tone=remoteTone(from,to);
    layer.child(drawRoute(`share-${s.id}`,from,to,tone,{dashed:true,motion}));
    layer.child(div().absolute().right(flow.gutter-3).top(from.y-3).when(s.share.kind==='agent',e=>e.size(6).rounded(3).bg(tone))
      .when(s.share.kind==='space',e=>e.child(square(tone,false))));
    layer.child(div().id(`panel-share-computer-${s.id}`).absolute().right(flow.gutter-3).top(to.y-3)
      .when(s.share.kind==='agent',e=>e.size(6).rounded(3).bg(tone))
      .when(s.share.kind==='space',e=>e.child(square(tone,false))));
  }
  for(const link of feed.links){
    const a=layout.anchors.get(link.a),b=layout.anchors.get(link.b);if(!a||!b)continue;
    if(link.kind==='collaboration'){
      layer.child(drawRoute(`collaboration-${link.a}-${link.b}`,a,b,localTone).opacity(0.55));
      for(const [index,end] of [a,b].entries())layer.child(div().id(`panel-collaboration-end-${link.a}-${link.b}-${index}`)
        .absolute().right(flow.gutter-3).top(end.y-3).child(square(localTone,false)).bg(t.chrome));
    }else if(link.kind==='task')layer.child(drawRoute(`task-${link.a}-${link.b}`,{...a,x:0},{...b,x:0},t.dim,{relation:true}));
  }
  for(const packet of state.packets){
    const endpoints=packet.kind==='message'?panelMessageAnchors(feed,layout,packet):[panelFlowAnchor(feed,layout,packet.from),panelFlowAnchor(feed,layout,packet.to)];
    const a=endpoints[0];let b=endpoints[1];
    if(b&&packet.kind==='memory'){
      if(Number.isFinite(b.memoryAnchorX))b={...b,x:b.memoryAnchorX};
      else{
        const target=feed.spaces.find(space=>space.id===packet.to);
        if(target)b={...b,x:panelHeaderMetrics(target,width,{crowded:Boolean(target.role_group||target.share||panelSpacePartners(feed,target.id).length)}).memoryAnchorX};
      }
    }
    if(a&&b){
      const tone=a.computer===b.computer?(paletteMode(t)==='light'?'#006C77':'#79D1DC'):remoteTone(a,b);
      layer.child(drawRoute(packet.id,a,b,tone,{packet,motion,done:t.foreground}));
    }
  }
  if(!motion)for(const event of state.connections.filter(event=>event.kind!=='message')){
    const [a,b]=event.kind==='message'?panelMessageAnchors(feed,layout,event):[panelFlowAnchor(feed,layout,event.from),panelFlowAnchor(feed,layout,event.to)];if(a&&b)layer.child(drawRoute(event.id,a,b,t.dim,{packet:event.kind==='message'?{...event,phase:'static'}:null}));
  }
  return layer;
}

export function renderPanelTracking(view,t,cx,{macTitlebar=false}={}){
  const feed=view.panelState.feed;
  const motion=motionEnabled(shared)&&feed.reduced_motion!==true&&view.panelReducedMotion!==true;
  const now=Date.now();
  const state=panelEventStates(feed,now,{previous:view.panelEvents,motion});view.panelEvents=state;view.now=now;
  let nextAt=state.nextAt;
  const reasonAt=panelReasonWake(feed,now);if(reasonAt!==null&&(nextAt===null||reasonAt<nextAt))nextAt=reasonAt;
  const briefAt=briefRows(view,feed,motion,now);if(briefAt!==null&&(nextAt===null||briefAt<nextAt))nextAt=briefAt;
  for(const packet of state.packets)for(const offset of PANEL_LEGS.slice(1)){
    const at=packet.at+offset;if(at>now&&(nextAt===null||at<nextAt))nextAt=at;
  }
  if(view.panelWakeAt!==nextAt){
    view.panelWakeTimer?.cancel();view.panelWakeAt=nextAt;
    if(nextAt!==null)view.panelWakeTimer=cx.timer.after(Math.max(1,nextAt-now),cx=>{view.panelWakeAt=null;cx.notify();});
  }
  view.expandedIssueSpaces??=new Set();view.expandedParents??=new Set();
  const grouped=new Map(feed.spaces.map(space=>[space.id,agentGroups(space,{includeClosedIds:new Set(state.tags.keys()),expandedIssueSpaces:view.expandedIssueSpaces,expandedParents:view.expandedParents})]));
  const layout=panelLayout(feed,state,spaces(),grouped);
  view.rowMeta=new Map([...grouped.values()].flatMap(group=>[...group.rowMeta]));
  view.toggleIssues=id=>{view.expandedIssueSpaces.has(id)?view.expandedIssueSpaces.delete(id):view.expandedIssueSpaces.add(id);cx.notify();};
  view.toggleChildren=id=>{view.expandedParents.has(id)?view.expandedParents.delete(id):view.expandedParents.add(id);cx.notify();};
  const colors=groupColors([...feed.spaces.map(s=>s.bundle||s.id),...feed.computers.map(c=>`computer:${c.id}`)],paletteMode(t));
  const color=key=>colors.get((key||'').trim().toLowerCase())?.color||t.accent;
  const names=new Map(feed.computers.map(c=>[c.id,c.name]));
  view.names=names;
  const rows=v_flex().relative().flex_none();
  rows.child(h_flex().h(24).px(10).items_center().child(text('COMPUTERS',t.dim,10).font_bold()));
  for(const computer of feed.computers)rows.child(h_flex().id(`panel-computer-${computer.id}`).h(32).mb(4).ml(8).mr(RIGHT).px(7).gap(6).items_center().rounded(5).bg(t.surface)
    .child(svg('mods/sixfold-desk/icons/device-computer.svg').size(15).flex_none().text_color(color(computer.bundle)))
    .child(text(computer.name,t.foreground,11).flex_1())
    .when(computer.traffic.up!==null||computer.traffic.down!==null,e=>e.child(text(`↑${computer.traffic.up??'—'} ↓${computer.traffic.down??'—'}`,t.dim,9)))
    .child(square(computer.linked?color(computer.bundle):t.dim,computer.linked,5)));
  rows.child(h_flex().h(28).px(10).items_center().child(text('SPACES',t.dim,10).font_bold()));
  for(const card of layout.cards)rows.child(cardView(view,card,state,color(card.space.bundle||card.space.id),names,t,motion));
  rows.child(panelFlowLayer(feed,layout,state,color,t,motion,view.panelWidth||224));
  const working=panelCounts(feed).working;
  return v_flex().id('sixfold-sidebar').size_full().bg(t.chrome).text_color(t.foreground)
    .on_size_change((size,cx)=>{const width=size.width/(settings().zoom||1);if(Math.abs((view.panelWidth||224)-width)>1){view.panelWidth=width;cx.notify();}})
    .child(h_flex().h(48).flex_none().pl(macTitlebar?76:20).pr(10).gap(8).items_center()
      .child(text('Herdr Theme',t.foreground,14).font_bold().flex_1())
      .child(div().id('panel-workspaces').text_size(10).text_color(t.muted).cursor_pointer().tooltip('워크스페이스 목록')
        .on_click(()=>setShared('sixfold.panel.enabled',false)).child('목록'))
      .child(div().id('panel-motion').text_size(10).text_color(t.dim).cursor_pointer()
        .tooltip(view.panelReducedMotion===true?'시스템 동작 줄이기 적용 중':'움직임 켜기/끄기')
        .on_click(()=>setShared('sixfold.motion',motionToggled(shared))).child(motionLabel(motion))))
    .child(h_flex().h(32).px(12).gap(12).items_center().child(text(`◌ ${working}`,t.accent,12))
      .when(view.panelState.status!=='ready',e=>e.child(text(view.panelState.status==='stale'?'업데이트 대기':'최근 표시 유지',t.blocked,10))))
    .child(div().id('panel-scroll').flex_1().min_h(0).overflow_y_scroll().child(rows));
}
