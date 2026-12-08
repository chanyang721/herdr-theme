import { View, div, svg, image } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import * as herdrNative from 'herdr';
import { agents, panes, spaces, terminals, focused, props, theme, run, shared, setShared, setAgentOrder, nextCommand, exec, window, layout, readTextFile, writeTextFile, appHome, openOverlay, settings } from 'herdr';
import { WORDS, counts, title, cycle, priority, readThrough, unreadCount, sidebarNotices, setFallbackSpace } from './model.js';

import { computerActive, computerHub, computerKind, computerSlots, computerStatus, computerAlert, tailscaleStatus, workspaceIdentity, workspaceLocal, workspacePinned } from './sidebar-identity.js';

import { freshMessages, recentRoutes, simultaneousRoutes, crossMachine, followComputer, terminalMachine, machineHops, machineTraffic, trafficWake } from './flow.js';
import { pipeline } from './pipeline.js';
import { machineCounts, projectGroups, liveLinks, linkPalette, projectName, trackLinks, collabColor, onCollab, spacePartners } from './collab.js';
import { groupColors, groupKey, paletteMode, breathPeriod, lastGroupSend, cometPlan } from './collab-flow.js';
import { breathingBorder, borderComet } from './collab-flow-view.js';
import { workflowNodes, delegationEvents, workflowStatus, sessionChildren, activeWorkflow } from './workflow.js';
import { watchDocs, currentDocs } from './docs.js';
import { docsFinder, docsFinderSignature, setDocsFinderOpen, docsGroup } from './docs-finder.js';
import { watchAlerts, alertSection, visibleAlerts } from './alerts.js';
import { workspaceAlertsRow, hasWorkspaceAlerts, openInbox, cardAlertCounts, slackAlertsChip, alertsOnMetaLine, workspaceUnreadBadge, workspaceUnreadCounts, workspaceNotifications } from './alert-inbox.js';
import { startAlertArrivals, alertArrivalLayer, alertCardSignature } from './alert-arrivals.js';
import { panePet } from './pets.js';
import { motionEnabled, arrivalMotionEnabled, motionToggled, motionLabel, briefWindow, wakeAtBriefEnd } from './motion.js';
import { paneUsage } from './session-usage.js';
import { paneMeta, paneMetaChip, showPaneIndex, showTitle } from './pane-meta.js';
import { paneWork, paneWorkChip } from './pane-work.js';
import { watchBadges, workspaceBadges } from './badges.js';
import { watchAsks, askSection, hasAsks, paneAskButton, initAskPopup, askPopup, spaceAskView, openAskPopup, sendReopenAction } from './asks.js';
import { mountRepoFlow, repoComputerChips, repoFlowHeight } from './repo-flow-view.js';
import { askFor } from './ask-model.js';
import { watchReports, reportsSection } from './session-reports.js';
import {reconcilePanelFeed,panelSpacePartners,agentRowState,agentReason,agentParked,repositorySection,repositoryLayout,repositoryFlowLayer,createRepositoryController,projectRepositoryGraph} from './panel-model.js';
import {panelCounts,panelHeaderMetrics} from './panel-view.js';
import {SESSION_STATES,sessionStatusGlyph} from './session-status.js';
import {TASK_FEED_FILE,createTaskFeedSource} from './task-feed-source.js';
import {issueRequest,saveIssueRequest} from './task-issue-state.js';
import {createRetainedPanel} from './panel-retained.js';
import {TITLE_MIN,panelWidthClass,taskComputerAnchors,taskComputerRecord,hostedTaskLayout,isAntigravity,antigravityTitle,antigravityIconPath} from './panel-host.js';
import {subscribeJsonFile,subscribeFileChanges,fileDelivery,FILE_CHANGED_COMMAND} from './panel-io.js';
import {watchSidebarFiles} from './sidebar-files.js';
import {orderSpaceCards,spaceBadges,lineBadges,metaBadges,memoryBadge,activateBadge} from './sidebar-meta.js';
import {watchMic,paneMic,paneMicChip,MIC_KEY} from './mic.js';
import {subscribeLiveEvents} from './live-events.js';
import {createRetainedCards} from './retained-cards.js';
import {createPoll,changeGate} from './poll.js';
import {watchRunnerFeed,runnerSection} from './runner-feed.js';

const isSlimV2=()=>typeof settings==='function'?settings()?.slimV2!==false:true;
const linkMargin=()=>isSlimV2()?7:48;

const FEED_STALE_MS=5000;
const FEED_VERIFY_MS=30000;
const hasPanel=node=>node?.id==='panel'||(node?.children||[]).some(hasPanel);
const native = () => `${appHome()}/scripts/sixfold/herdr-theme${(typeof window==='function' && window()?.platform==='windows') || /^(?:[A-Za-z]:[\\/]|\\\\)/.test(appHome())?'.exe':''}`;
const helperPath = path => {
  const normalized=path.replace(/\\/g,'/').replace(/\/+$/,'');
  return /^[A-Za-z]:\//.test(normalized) || normalized.startsWith('//')?normalized.toLowerCase():normalized;
};
// Only the installed theme's own script paths migrate implicitly. Explicit
// external adapters retain their interpreter and argument contract.
export const helperInvocation = (configured, command, args=[]) => {
  if (Array.isArray(configured) && configured.length) return [configured[0],[...configured.slice(1),...args]];
  if (typeof configured === 'string' && /\.py$/i.test(configured)) {
    const bundled=helperPath(configured)===helperPath(`${appHome()}/scripts/sixfold/${command}.py`);
    if (!bundled) return ['python3',[configured,...args]];
  } else if (configured) return [configured,[command,...args]];
  return [native(),[command,...args]];
};
const invokeHelper = (configured, command, args=[]) => {
  const [program,argv]=helperInvocation(configured,command,args);
  return exec(program,argv);
};

// cx.spawn can throw before its callback runs; that callback's finally then never
// releases the busy flag and every later tick of the job is skipped. Release it here.
export function spawnOrRelease(cx, release, task) {
  try { cx.spawn(task); return true; }
  catch { release(); return false; }
}
const marks = { blocked: '!', done: '✓', working: '●', idle: '○' };
// One slow pass of the dot along a link pipe while computers work together.
const LINK_FLOW_MS = 4000;
// Flow marks on the 1px computer pipes are as wide as the line (panel-view LINK_PULSE too).
const LINK_PULSE = 5;   // the slow "working together" pulse
const SEND_PULSE = 8;   // one send between computers: longer than the idle pulse
// Bound the three finite host timers per packet, preserving the installed limit.
const MAX_ACTIVE_FLOWS = 64;
// Sends leave one at a time in the order they were made (2026-11-10: a refresh
// that found several sends started them all at once). The next one waits for the
// real gap between their timestamps, at least FLOW_GAP_MS and at most
// FLOW_REAL_GAP_MS. A queue longer than FLOW_CATCH_UP shortens the gap to catch up,
// and only the newest FLOW_BACKLOG wait; older ones are skipped and counted.
const FLOW_GAP_MS = 320, FLOW_REAL_GAP_MS = 1200, FLOW_MIN_GAP_MS = 90;
const FLOW_CATCH_UP = 4, FLOW_BACKLOG = 12, FLOW_TRAVEL_MS = 1600;
// Sends made while the sidebar was hidden: on return, at most this many, this recent.
const FLOW_RESUME = 3, FLOW_RESUME_MS = 60000;
// The focus-queue voice plugin uses voice-focus.json only while it is younger than 2.5 s
// (app_backend.py focus(), rust voice/queue.rs app_focus). Unchanged focus is rewritten this
// often, safely inside that window; a change is written on the next 500 ms sample.
const VOICE_HEARTBEAT_MS = 1500;
const flowOrder = (a, b) => (Number.isSafeInteger(a.seq) && Number.isSafeInteger(b.seq) && a.seq !== b.seq ? a.seq - b.seq : 0) || (a.at ?? 0) - (b.at ?? 0);
function departureGap(event, next, waiting) {
  if (waiting > FLOW_CATCH_UP) return Math.max(FLOW_MIN_GAP_MS, Math.round(FLOW_GAP_MS * FLOW_CATCH_UP / waiting));
  const real = Number.isFinite(next?.at) && Number.isFinite(event?.at) ? next.at - event.at : 0;
  return Math.min(FLOW_REAL_GAP_MS, Math.max(FLOW_GAP_MS, real));
}
// Right margin kept beside the computer and workspace lists alike: message curves
// and computer links draw in it, so both lists end on the same line. It stays the
// same at every sidebar width and equals the task panel's PANEL_FLOW.gutter.
const LINK_MARGIN = 48; // classic sidebar default; SLIM_V2 uses linkMargin()
// Computer rows match the workspace header rows now that they hold one status line.
const COMPUTER_ROW = 36;

// Pane frames expose only a shared border and focus override. Keep status
// decoration inside the header so it never competes with the keyboard frame.
export function paneHeaderStyle(p, t) {
  const color = p.status === 'working' ? t.working : p.status === 'blocked' ? t.blocked : null;
  return {
    background: color ? `${color.slice(0, 7)}24` : p.focused ? t.selected : t.chrome,
    base: color ? t.chrome : p.focused ? t.selected : t.chrome,
    // Always reserve the 1px border; toggling it on focus shifts the header text.
    border: !p.focused && color ? color : '#00000000',
  };
}

// Per-pane display states published from the sidebar's task feed so separate
// pane header views can render the same 7-state glyph and reason without a timer.
export const PANE_STATUS_KEY = 'sixfold.pane.status';
const PANE_STATE_EN = Object.freeze({
  working: 'Working',
  idle: 'Idle',
  needs_human: 'Needs you',
  unseen_result: 'Unread result',
  cleanup_wait: 'Cleanup wait',
  closing: 'Closing',
  closed: 'Closed',
  parked: 'Archived',
});
const qualifiedPane = nav => nav?.machine ? `${nav.machine}/${nav.pane_id}` : nav?.pane_id;
const paneStateColor = (state, t) => state === 'needs_human' ? t.blocked
  : state === 'working' ? (t.working || t.foreground)
  : state === 'unseen_result' ? (t.done || t.ansi2 || t.foreground)
  : state === 'cleanup_wait' ? (t.ansi5 || t.muted)
  : state === 'closing' ? (t.ansi6 || t.accent)
  : state === 'closed' || state === 'parked' ? (t.dim || t.muted)
  : t.muted;

export function paneStatusSnapshot(feed) {
  const out = {};
  for (const space of feed?.spaces ?? []) {
    for (const agent of space.agents ?? []) {
      const state = agentRowState(agent);
      if (!state || !agent.nav?.pane_id) continue;
      const key = qualifiedPane(agent.nav);
      const live = !agentParked(agent) && state !== 'closed' && agent.closing?.step !== 4;
      if (out[key] && !live) continue;
      out[key] = {
        state,
        machine: agent.nav.machine ?? null,
        keep_reason: agent.keep_reason ?? null,
        cleanup: agent.cleanup ? { idle_since: agent.cleanup.idle_since, limit_s: agent.cleanup.limit_s, due_at: agent.cleanup.due_at } : null,
        closing: agent.closing ? { step: agent.closing.step, blocked_reason: agent.closing.blocked_reason || '',
          ...(agent.closing.memory ? { memory: { state: agent.closing.memory.state, proposals: agent.closing.memory.proposals } } : {}) } : null,
      };
    }
  }
  return out;
}

export function paneFeedStatus(p, machine, feed, sharedMap, t, now = Date.now(), lang = 'ko') {
  const scopeMachine = machine ?? null;
  let entry = null;
  if (feed?.spaces) {
    for (const space of feed.spaces) {
      for (const agent of space.agents ?? []) {
        const state = agentRowState(agent);
        if (!state || !agent.nav?.pane_id) continue;
        if (qualifiedPane(agent.nav) !== p.pane || (agent.nav.machine ?? null) !== scopeMachine) continue;
        const live = !agentParked(agent) && state !== 'closed' && agent.closing?.step !== 4;
        if (!entry || live) { entry = agent; if (live) break; }
      }
    }
  }
  if (!entry && sharedMap && typeof sharedMap === 'object') {
    const candidate = sharedMap[p.pane];
    if (candidate && (candidate.machine ?? null) === scopeMachine && agentRowState(candidate)) entry = candidate;
  }
  if (!entry) return null;
  const state = agentRowState(entry);
  const spec = state ? SESSION_STATES[state] : null;
  if (!spec) return null;
  const label = lang === 'en' ? (PANE_STATE_EN[state] || spec.label) : spec.label;
  const computed = agentReason(entry, now);
  const blockedReason = entry.closing?.blocked_reason || '';
  const reasonText = blockedReason || computed.text;
  const reasonLine = reasonText ? (reasonText.startsWith(label) || reasonText.startsWith(spec.label) ? reasonText : [label, reasonText].filter(Boolean).join(' · ')) : '';
  return { state, label, reasonText, reasonLine, nextAt: blockedReason ? null : computed.nextAt, color: paneStateColor(state, t) };
}

export default class SixfoldDesk extends View {
  init(_props, cx) {
    this.dragSpace = null;
    this.overSpace = null;
    this.messageEvents = [];
    this.workspaceIcons = {};
    this.workspacePins = {spaces:[]};
    this.computers = {};
    this.site = {};
    this.tailscalePeers = [];
    this.tailscaleError = null;
    this.workflowNodes = [];
    this.workflowEvents = [];
    this.previousDelegations = null;
    this.expandedAgents = new Set();
    this.activeFlows = [];
    this.pendingFlows = [];
    this.sidebarNotices = [];
    this.readMessages = {};
    // The header cat animates natively (pets.js): a pane header keeps no timer of its own.
    if (props()?.role === 'pane') return;
    if (props()?.role === 'ask') { initAskPopup(this, cx); return; }
    if (props()?.role !== 'sidebar') return;
    const fileReceiver=fileDelivery(cx);
    this.sidebarVisible=typeof window!=='function'||window()?.visible!==false;
    // The receiver keeps one entry per callback until a FILE_CHANGED command flushes it, and a
    // hidden or retired receiver may never get that command. A fresh arrow per call would add an
    // entry every time; these fixed callbacks keep at most one pending entry each.
    const notifySidebar=()=>cx.notify();
    const panelPreferences=()=>{this.panelRetained?.preferences();this.updateRepoEvents?.();};
    const panelNavigation=()=>this.panelRetained?.navigation();
    this.invalidateSidebar=()=>fileReceiver.enqueue(notifySidebar);
    this.refreshPanelPreferences=()=>fileReceiver.enqueue(panelPreferences);
    this.refreshPanelNavigation=()=>fileReceiver.enqueue(panelNavigation);
    this.classicCards=createRetainedCards(cx);
    const slim=isSlimV2();
    this.panelState={feed:null,status:'missing'};
    this.panelEvents=null;
    this.panelReducedMotion=null;
    this.panelTrackingActive=false;
    this.fileSubscriptions=[];
    this.asks=[];
    this.sessionReports=[];
    this.fileBadges={};
    this.runnerRuns=[];
    if(!slim){
    this.repoActivity=createRepositoryController({after:(ms,fn)=>cx.timer.after(ms,fn),notify:()=>this.invalidateSidebar(),
      visible:()=>this.sidebarVisible!==false&&window()?.visible!==false,
      motion:()=>this.panelTrackingActive&&motionEnabled(shared)&&this.panelState?.feed?.reduced_motion!==true});
    this.updateRepoEvents=()=>this.repoActivity.apply(projectRepositoryGraph(this.panelState?.feed?.repo_activity));
    this.panelRetained=typeof cx.new==='function'?createRetainedPanel(cx,{macTitlebar:window()?.platform==='macos',embedded:true,
      onHostChange:()=>this.invalidateSidebar(),
      schedule:fn=>fileReceiver.enqueue(fn),liveAgents:()=>agents().filter(isAntigravity),
      // Counts on the meta line only when it carries the alerts; otherwise the alerts row has them (never both).
      // Counted once landed: arrivals follow their own motion rule (motion.js), not the panel's.
      cardAlerts:space=>!space.work&&alertsOnMetaLine(space,space.name)?cardAlertCounts(space.name,arrivalMotionEnabled(shared)&&window()?.visible!==false):null,slackAlerts:slackAlertsChip,
      // A space with an issue popover: one unread count on its meta line opens the popover's 알림 tab.
      // The feed's per-space alerts are used when present; otherwise the existing feeds, by space name.
      spaceUnread:{
        count:(space,motion)=>workspaceUnreadCounts(space.name,{alerts:space.alerts,connections:space.alerts?.connections,motion}).total,
        badge:(space,t,onOpen,motion)=>workspaceUnreadBadge(space,t,{onOpen,alerts:space.alerts,connections:space.alerts?.connections,motion}),
        notifications:(space,query='')=>workspaceNotifications(space.name,{alerts:space.alerts,connections:space.alerts?.connections,query})},
      cardBadges:metaBadges(this),memoryBadge:memoryBadge(this),activateBadge,
      // A parked row asks the configured bridge to reopen it (asks.js); the panel keeps the busy flags.
      reopenParked:(panel,id,cx)=>sendReopenAction(panel,id,cx,this.askBridge),
      onIssueRequest:(space,key,desired)=>{
        const serial=globalThis.__sixfoldIssueRequestSerial=(globalThis.__sixfoldIssueRequestSerial||0)+1;
        const id=`request-${Date.now().toString(36)}-${serial.toString(36)}-${Math.random().toString(36).slice(2,14)}`;
        return saveIssueRequest(issueRequest(this.panelFeedPath,space,key,desired,id),writeTextFile);
      },
       onClassic:()=>{this.panelTrackingActive=false;this.updateRepoEvents?.();this.panelRetained?.setEnabled(false);this.syncCardActivity?.();this.startLiveMessages?.();this.refreshLegacy?.(cx);this.refreshAlerts?.(cx);this.refreshLinear?.(cx);this.refreshGithub?.(cx);this.refreshAsks?.(cx);},onDispose:()=>{this.feedHealth?.stop();this.repoActivity?.dispose();for(const stop of this.fileSubscriptions||[])stop();this.stopAsks?.();this.stopReports?.();this.classicCards?.dispose();}}):null;
    this.fileSubscriptions=[];
    const receiveTaskFeed=createTaskFeedSource(snapshot=>{
      this.panelFeedPath=`${appHome()}/${TASK_FEED_FILE}`;
      const raw=snapshot.status==='ready'?snapshot.value:snapshot.status==='invalid'?{v:0}:null;
      const next=reconcilePanelFeed(raw,this.panelState);
      const first=Boolean(next.feed)&&!this.panelState.feed;
      const changed=next.changed||next.status!==this.panelState.status;
      this.panelState=next;
      this.panelTrackingActive=Boolean(next.feed)&&shared('sixfold.panel.enabled')!==false;
      const paneStatuses=next.feed?paneStatusSnapshot(next.feed):null;
      if(JSON.stringify(shared(PANE_STATUS_KEY)??null)!==JSON.stringify(paneStatuses))setShared(PANE_STATUS_KEY,paneStatuses);
      this.updateRepoEvents();
      this.syncCardActivity?.();
      if(next.feed&&this.panelRetained){
        this.panelRetained.setEnabled(this.panelTrackingActive);
        if(changed)this.panelRetained.apply(next.feed,next.status);
      }
      if(changed&&(!this.panelRetained||first))cx.notify();
    });
    const taskFeed=subscribeJsonFile(cx,`${appHome()}/${TASK_FEED_FILE}`,snapshot=>receiveTaskFeed('task',snapshot));
    this.fileSubscriptions.push(taskFeed);
    // Self-repair without an app restart. While shown, this copy's own timer drains file deliveries
    // whose wake command never arrived (FEED_STALE_MS) and, every FEED_VERIFY_MS, compares the task
    // feed's hash on disk with the one it last received. That native read parses nothing when the
    // hash matches; a mismatch delivers the file and restarts a shared watch left by a retired copy.
    // The request cards get the same check: they are the only way to answer, so they must not stay stale.
    let feedVerifiedAt=0;
    this.feedHealth=createPoll(cx,{every:FEED_STALE_MS,spawn:false,
      visible:()=>this.sidebarVisible!==false&&window()?.visible!==false,
      job:context=>{
        fileReceiver.recoverStale?.(FEED_STALE_MS);
        const at=Date.now();
        if(at-feedVerifiedAt>=FEED_VERIFY_MS){feedVerifiedAt=at;taskFeed.verify?.(context);this.verifyAsks?.(context);}
      }});
    // shared.json (~740 KB) is rewritten on every setShared. Only the change matters here: the few
    // keys below are read from the host's own copy, never by reading and freezing the whole file.
    this.fileSubscriptions.push(subscribeFileChanges(cx,`${appHome()}/shared.json`,()=>{
      const tracking=Boolean(this.panelState.feed)&&shared('sixfold.panel.enabled')!==false;
      if(tracking!==this.panelTrackingActive){
        this.panelTrackingActive=tracking;
        this.syncCardActivity?.();
        this.panelRetained?.setEnabled(tracking);
      }
      this.startLiveMessages?.();
      this.updateRepoEvents?.();
      this.panelRetained?.preferences();       // compares its own key (motion, theme, width)
      this.panelRetained?.alertsChanged?.();   // shared workspace badges sit on task meta lines; redraws only changed marks
    }));
    this.fileSubscriptions.push(subscribeFileChanges(cx,`${appHome()}/settings.json`,()=>this.panelRetained?.preferences()));
    this.projectDocs=null;
    watchDocs(this,cx);
    this.alerts = [];
    watchAlerts(this, cx);
    startAlertArrivals(this, cx);   // Linear feed + new alerts folding into their card
    watchBadges(this, cx);
    // A popup for another space's card names that space too.
    this.askNameOf=terminal=>{const p=panes().find(x=>x.terminal===terminal);if(!p)return terminal||'';
      const s=spaces().find(x=>x.tabs.some(tab=>tab.id===p.tab));return `${s?.name?`${s.name} · `:''}${title(p)}`;};
    watchAsks(this, cx);
    this.syncCardActivity=()=>{const active=this.sidebarVisible;this.setAsksActive?.(active);};
    this.syncCardActivity();
    }else{
      if(shared(PANE_STATUS_KEY)!=null)setShared(PANE_STATUS_KEY,null);
      this.feedHealth=createPoll(cx,{every:FEED_STALE_MS,spawn:false,
        visible:()=>this.sidebarVisible!==false&&window()?.visible!==false,
        job:()=>{fileReceiver.recoverStale?.(FEED_STALE_MS);}});
      this.projectDocs=null;
      watchDocs(this,cx);
      this.alerts=[];
      watchAlerts(this,cx);
      startAlertArrivals(this,cx);
      watchRunnerFeed(this,cx);
    }
    // File notifications start a small number of finite native transitions.
    // No frame-by-frame JavaScript animation or old-message replay on reload.
    this.previousEvents = null;
    this.messageSnapshot = null;
    this.refreshBusy = false;
    const refresh = cx => {
      if (this.refreshBusy) return;
      this.refreshBusy = true;
      spawnOrRelease(cx, () => { this.refreshBusy = false; }, async cx => {
        try {
          const file=this.sidebarFiles||{};
          const events=typeof herdrNative.messageEvents==='function'?(this.nativeMessages||[]):file.messages?.events||[];
          const snapshot=JSON.stringify([events,file,terminals().map(item=>item.address)]);
          if(snapshot===this.messageSnapshot)return;
          const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
          if(object(file.icons))this.workspaceIcons=file.icons;
          if(object(file.site)){
            this.site=file.site;
            // Unset: the space listed in hub_space_ids, else "Hub" (alerts then fall to the first
            // space shown when no such space is on screen; alert-model placeItems).
            const hubIds=Array.isArray(file.site.hub_space_ids)?file.site.hub_space_ids:[];
            const hubName=spaces().find(space=>hubIds.includes(space.id))?.name;
            const fallback=typeof file.site.fallback_space==='string'&&file.site.fallback_space.trim()?file.site.fallback_space.trim():hubName||'Hub';
            setFallbackSpace(fallback);
            if(this.publishedFallback!==fallback){this.publishedFallback=fallback;setShared('sixfold.fallbackSpace',fallback);}
          }
          if(Array.isArray(file.pins?.spaces))this.workspacePins=file.pins;
          if(object(file.computers))this.computers=file.computers;
          if(isSlimV2()){this.workflowNodes=[];this.workflowEvents=[];this.messageEvents=[];this.sidebarNotices=[];this.messageSnapshot=snapshot;cx.notify();return;}
          const notices=Array.isArray(file.notices?.notices)?file.notices.notices:this.sidebarNotices;
          const addresses = new Set(terminals().map(item => item.address));
          const workflow=file.workflow||{nodes:this.workflowNodes,events:this.workflowEvents};
          this.workflowNodes = workflowNodes(workflow.nodes,[...addresses]);
          this.workflowEvents = delegationEvents(workflow.events,this.workflowNodes);
          this.workflowNodes.forEach(node=>addresses.add(node.id));
          // After the sidebar was hidden, compare with the watermark it left
          // and replay only the few most recent sends, in order.
          const delegations = freshMessages(this.previousDelegations??this.resumeDelegations??null,this.workflowEvents);
          const sends = freshMessages(this.previousEvents??this.resumeEvents??null, events).filter(event => addresses.has(event.source) && addresses.has(event.target));
          // Active rows already show by default; new events must not open history.
          const fresh=[...delegations,...sends];
          if(this.resumedAt===undefined){
            this.pendingFlows.push(...fresh);
          }else{
            const firstSnapshot=this.previousEvents==null&&this.resumeEvents!=null;
            const hidden=event=>event.at<this.resumedAt||(firstSnapshot&&event.at===this.resumedAt);
            const replay=this.replayRemaining>0?fresh.filter(event=>hidden(event)&&event.at>=Date.now()-FLOW_RESUME_MS)
              .sort(flowOrder).slice(-this.replayRemaining):[];
            this.replayRemaining-=replay.length;
            this.pendingFlows.push(...replay,...fresh.filter(event=>!hidden(event)));
          }
          this.resumeEvents=null;this.resumeDelegations=null;
          this.previousDelegations = this.workflowEvents;
          this.previousEvents = events;
          this.messageEvents = events;
          this.sidebarNotices = sidebarNotices(notices);
          this.messageSnapshot = snapshot;
          this.startFlows(cx);
          cx.notify();
        } catch { /* Retry a partial write on the next tick, without clearing badges. */ }
        finally { this.refreshBusy = false; }
      });
    };
    this.refreshLegacy=refresh;
    watchSidebarFiles(this,cx,`${appHome()}/data/sixfold`,refresh,{nativeMessages:slim?true:typeof herdrNative.messageEvents==='function'});
    if(!slim){
    // The voice plugin's per-pane microphone state, shared so every pane header can draw its own badge.
    watchMic(this,cx,`${appHome()}/data/sixfold`,setShared);
    this.startLiveMessages=()=>{
      if(this.stopLiveMessages){
        if(typeof this.stopLiveMessages.is_active!=='function'||this.stopLiveMessages.is_active())return;
        // A permanently failing receiver has exhausted this visible lifetime's
        // bounded attempts. Shared-file churn must not continually reopen it;
        // an explicit hide/show lifecycle clears the handle and can try anew.
        if(this.stopLiveMessages.diagnostics?.().failures>=3)return;
        this.stopLiveMessages();this.stopLiveMessages=null;
      }
      if(typeof herdrNative.messageEvents!=='function'||!this.sidebarVisible)return;
      this.deliverLiveMessages??=events=>{this.nativeMessages=events;refresh(cx);};
      // Read the log now, before the first refresh, which runs ahead of the sampler's
      // first delivery. With an empty copy (on load) or the copy from before the window
      // was hidden (a sidebar file changed meanwhile), that refresh set the watermark
      // too low and the delivery replayed old sends together: up to twelve recent ones
      // on load, every hidden send instead of the latest three on return.
      try{const events=herdrNative.messageEvents();if(Array.isArray(events))this.nativeMessages=events;}catch{/* The sampler delivers it. */}
      this.stopLiveMessages=subscribeLiveEvents({key:`${appHome()}:messages`,generation:SixfoldDesk,cx,read:()=>herdrNative.messageEvents(),
        onChange:events=>fileReceiver.enqueue(this.deliverLiveMessages,events,{awaitDelivery:true}),
        onError:error=>{this.liveMessageError={...error,at:Date.now()};},intervalMs:1000});
    };
    this.startLiveMessages();}
    refresh(cx);
    // The slow dot on a computer link turns at the ends of its pipe. A native loop
    // overshot the ends, so the dot moves by transition and turns here, only while
    // some link is being worked on.
    this.linkFlowEnd = false;
    this.scheduleLinkFlow=()=>{
      if(!this.linkFlowing||this.sidebarVisible===false){this.linkFlowTimer?.cancel();this.linkFlowTimer=null;return;}
      if(this.linkFlowTimer)return;
      this.linkFlowTimer=cx.timer.after(LINK_FLOW_MS,()=>{
        this.linkFlowTimer=null;
        if(!this.linkFlowing||this.sidebarVisible===false)return;
        this.linkFlowEnd=!this.linkFlowEnd;cx.notify();
      });
    };
    // Reserve only the next corner/start/end. Each message has its own arrival time;
    // a global interval would miss those boundaries and notify on unchanged steps.
    this.wakeComet = (at, cx) => {
      if (at === this.cometWake) return;
      this.cometTimer?.cancel();
      this.cometWake = at;
      if (at === null) return;
      this.cometTimer = cx.timer.after(Math.max(1, Math.ceil(at - Date.now())), cx => {
        if (this.cometWake !== at) return;
        this.cometWake = null;
        if (this.collabFlowing && motionEnabled(shared)) cx.notify();
      });
    };
    // Links also change with time alone: a send link ends five minutes after its last
    // send and an ended link leaves after its fade. Redraw when the next one is due.
    this.linkWake = null;
    this.scheduleLinkWake=at=>{
      if(at===this.linkWakeAt)return;
      this.linkWakeTimer?.cancel();this.linkWakeTimer=null;this.linkWakeAt=at;
      if(at===null||this.sidebarVisible===false)return;
      this.linkWakeTimer=cx.timer.after(Math.max(1,at-Date.now()),()=>{
        this.linkWakeTimer=null;this.linkWakeAt=null;this.linkWake=null;
        if(this.sidebarVisible!==false)cx.notify();
      });
    };
    // Opt-in local status read only. These peers are not hc connections.
    let computersBusy=false, computersAt=0;
    cx.timer.every(1000,cx=>{
      // Only the sidebar shows peers: a hidden one asks nothing and catches up when shown.
      if(!this.computers?.tailscale || this.sidebarVisible===false || computersBusy || Date.now()-computersAt<15000)return;
      const lastComputers=computersAt;
      computersBusy=true;computersAt=Date.now();
      // A rejected spawn is not a poll: the next tick may try again.
      spawnOrRelease(cx,()=>{computersBusy=false;computersAt=lastComputers;},async cx=>{
        try {
          const result=await exec(native(),['collect_computers']);
          if(result.code!==0)throw Error('status unavailable');
          const status=JSON.parse(result.stdout);
          if(status.error || !Array.isArray(status.peers))throw Error('status unavailable');
          this.tailscalePeers=status.peers;
          this.tailscaleError=null;
        } catch {
          this.tailscalePeers=this.tailscalePeers.map(peer=>({...peer,online:null}));
          this.tailscaleError=true;
        } finally {computersBusy=false;cx.notify();}
      });
    });
    // Some hosts publish visibility only in window(), without a mod command.
    const syncSidebarVisibility=cx=>{
      const visible=window()?.visible!==false;
      if(visible===this.sidebarVisible)return;
      if(!visible){
        this.sidebarVisible=false;this.syncCardActivity?.();this.panelRetained?.setVisible(false);this.updateRepoEvents?.();
        const resumeEvents=this.previousEvents,resumeDelegations=this.previousDelegations;
        this.stopLegacyMotion();this.resumeEvents=resumeEvents;this.resumeDelegations=resumeDelegations;this.stopLiveMessages?.();this.stopLiveMessages=null;
        fileReceiver.flush();
      }else{
        // Drain the latest queued data while the retained panel is still
        // suspended, then resume from that watermark in this copy's scope.
        this.resumedAt=Date.now();this.replayRemaining=FLOW_RESUME;
        fileReceiver.flush();this.sidebarVisible=true;this.syncCardActivity?.();this.updateRepoEvents?.();
        this.panelRetained?.setVisible(true);this.panelRetained?.preferences();
        this.startLiveMessages?.();this.refreshLegacy?.(cx);this.refreshAlerts?.(cx);this.refreshLinear?.(cx);this.refreshGithub?.(cx);this.refreshAsks?.(cx);
        cx.notify();
      }
    };
    // Kept on disk so a restart does not count the whole message log as unread. Runs when the
    // events, focus or finished agents change; the 5 s fallback covers reads due by time alone
    // (HANDLED_AFTER_MS) and another copy's write.
    if(!slim){
    const readInputs=changeGate();
    this.readPoll=createPoll(cx,{every:1000,fallback:5000,
      visible:()=>{
        syncSidebarVisibility(cx);
        if(this.sidebarVisible===false)return false;
        fileReceiver.recoverVisible();
        return Boolean(this.recheckSidebarMessages||this.messageEvents?.length);
      },
      due:()=>{
        const events=this.messageEvents??[],last=events.at(-1);
        if(!last)return false;
        return readInputs(`${events.length}|${last?.seq??''}|${last?.at??''}|${focused()?.terminal??''}|${agents().filter(a=>a.status==='idle'||a.status==='done').map(a=>a.address).join(',')}`);
      },
      job:async cx=>{
        this.recheckSidebarMessages?.();
        if(!this.messageEvents?.length)return;
        try{
          const path=`${appHome()}/data/sixfold/messages-read.json`;
          const old=await readTextFile(path).catch(()=>null);
          let saved={};
          if(old!==null){const value=JSON.parse(old);if(value&&typeof value==='object'&&!Array.isArray(value))saved=value;}
          const next=readThrough(this.messageEvents??[],agents(),focused()?.terminal,{...this.readMessages,...saved},Date.now());
          const text=JSON.stringify(next);
          if(text!==old)await writeTextFile(path,text,old);
          if(text!==this.readMessagesText){this.readMessages=next;this.readMessagesText=text;cx.notify();}
        }catch{ /* Retry a partial or conflicting write on the next change or fallback. */ }
      }});
    // Optional voice integration is opt-in and runs only from this one sidebar.
    // Focus is sampled by a timer, never changed by rendering background rows.
    let voiceBusy=false, voiceActionBusy=false, voiceKey=null, voiceText=null, voiceAt=0;
    cx.timer.every(500,cx=>{
      const config=this.sidebarFiles?.voice;
      if(!config?.script&&!config?.command)return;
      if(voiceBusy)return;
      let state,text;
      try {
        const f=focused(), facts=terminals(), current=facts.find(x=>x.address===f?.terminal);
        state={active:window().active,terminal:f?.terminal,
          source:current?.labels?.['sixfold.source-pane'],
          panes:agents().filter(a=>!facts.find(x=>x.address===a.address)?.labels?.['sixfold.source-pane'])
            .filter(a=>['claude','codex'].includes(a.program?.key))
            .map(a=>({pane_id:`app:${a.address}`,agent:a.program.key,agent_status:a.status}))};
        text=JSON.stringify(state);
      } catch { return; }
      const key=JSON.stringify([state.active,state.terminal,state.source]);
      // Unchanged focus is only a heartbeat; nothing to do until it is due.
      if(text===voiceText&&Date.now()-voiceAt<VOICE_HEARTBEAT_MS&&(key===voiceKey||voiceActionBusy))return;
      voiceBusy=true;
      spawnOrRelease(cx,()=>{voiceBusy=false;},async cx=>{
        try {
          if(!config?.script && !config?.command)return;
          const at=Date.now();
          if(text!==voiceText||at-voiceAt>=VOICE_HEARTBEAT_MS){
            const path=`${appHome()}/data/sixfold/voice-focus.json`;
            const old=await readTextFile(path);
            await writeTextFile(path,JSON.stringify({at,...state}),old);
            voiceText=text;voiceAt=at;
          }
          if(key!==voiceKey && !voiceActionBusy){
            const lastKey=voiceKey;
            voiceKey=key;voiceActionBusy=true;
            // Keep publishing focus while a voice connection starts. The helper
            // rechecks that heartbeat before sending any microphone controls.
            // A spawn rejected before the action starts must not consume the focus
            // change; once the helper has been tried, the key stays consumed.
            spawnOrRelease(cx,()=>{voiceActionBusy=false;voiceKey=lastKey;},async cx=>{
              try {
                if (Array.isArray(config.command)) await invokeHelper(config.command,'focus_queue',['--app-focus']);
                else if(config.command) await exec(config.command,[...(config.args || ['focus_queue']),'--app-focus']);
                else await invokeHelper(config.script,'focus_queue',['--app-focus']);
              } finally {voiceActionBusy=false;}
            });
          }
        } catch { /* Optional integration failure must not disrupt terminals. */ }
        finally {voiceBusy=false;}
      });
    });
    }
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if(command==='window.visibility'){syncSidebarVisibility(cx);continue;}
        if(command===FILE_CHANGED_COMMAND){fileReceiver.flush();continue;}
        const f = focused();
        const current = panes().filter(p => p.tab === f?.tab);
        if (command === 'new-workspace') {
          const machine = spaces().find(space => space.id === f?.space)?.machine ?? null;
          this.newWorkspace(machine);
        } else if (command === 'next-pane' || command === 'prev-pane') {
          const p = cycle(current, f?.pane, command === 'next-pane' ? 1 : -1);
          if (p) run('pane.focus', { pane: p.pane });
        } else if (command.startsWith('pane-')) {
          const p = current[Number(command.slice(5)) - 1];
          if (p) run('pane.focus', { pane: p.pane });
        } else if (/^computer-[1-9]$/.test(command)) {
          // Same as clicking the sidebar card: list plus that computer's hub space and pane.
          const machines = typeof herdrNative.machines === 'function' ? herdrNative.machines() : [{ name: null, layout: 'ready' }];
          const key = computerSlots(machines)[Number(command.slice(9)) - 1];
          if (key) this.selectComputer(key);
        } else if (command === 'next-blocked' || command === 'next-done') {
          const state = command === 'next-blocked' ? 'blocked' : 'done';
          const machine = spaces().find(space => space.id === f?.space)?.machine ?? null;
          const scope = new Set(spaces().filter(space => (space.machine ?? null) === machine).map(space => space.id));
          const list = agents().filter(a => a.status === state && scope.has(a.space));
          const index = list.findIndex(a => a.address === f?.terminal);
          const a = list[(index + 1) % list.length];
          if (a) run('agent.focus', { terminal: a.address });
        } else if (command === 'find-docs') {
          const space=spaces().find(s=>s.active);
          // Opens that space's document finder (the popover on its header's docs button); again closes it.
          if(space)setDocsFinderOpen(this,space,!this.docsFinders?.get(space.id)?.open,cx);
        } else if (command === 'language') {
          setShared('sixfold.language', this.lang() === 'ko' ? 'en' : 'ko');
        } else if (command.startsWith('inbox-')) {
          openInbox({project:command.slice(6)});
        }
        cx.notify();
      }
    });
  }

  lang() { return shared('sixfold.language') === 'en' ? 'en' : 'ko'; }

  close(){
    this.repoActivity?.dispose();
    this.stopLegacyMotion();
    this.stopAsks?.();this.disposeAskPopup?.();this.stopReports?.();
    this.classicCards?.dispose();
    this.stopArrivals?.();
    this.linkFlowTimer?.cancel();this.linkWakeTimer?.cancel();this.cometTimer?.cancel();
    this.readPoll?.stop();this.feedHealth?.stop();
    for(const stop of this.fileSubscriptions||[])stop();
    this.fileSubscriptions=[];this.stopLiveMessages?.();this.stopLiveMessages=null;this.panelRetained?.dispose();
  }

  stopLegacyMotion(){
    for(const timer of this.flowTimers||[])try{timer.cancel();}catch{}
    this.flowTimers?.clear();this.activeFlows=[];this.pendingFlows=[];this.departTimer=null;this.skippedFlows=0;
    this.previousEvents=null;this.previousDelegations=null;this.resumeEvents=null;this.resumeDelegations=null;
    this.linkFlowTimer?.cancel();this.linkFlowTimer=null;
    this.linkWakeTimer?.cancel();this.linkWakeTimer=null;this.linkWakeAt=null;
    this.cometTimer?.cancel();this.cometTimer=null;this.cometWake=null;
    this.linkFlowing=false;this.collabFlowing=false;
  }

  computerLabel(machine) {
    const config = machine === null ? this.computers?.local : this.computers?.machines?.[machine];
    return config?.label || (machine === null ? (this.lang() === 'ko' ? '이 컴퓨터' : 'This computer') : machine);
  }

  selectedComputer() {
    const space = focused()?.space;
    const machine = spaces().find(s => s.id === space)?.machine;
    // Moving focus to another computer's session switches the list with it.
    return followComputer(this.computerFollow ??= {}, !space ? null : machine ? `remote:${machine}` : 'local', shared('sixfold.computing.selected'));
  }

  selectComputer(key) {
    (this.computerFollow ??= {}).follow = false;
    setShared('sixfold.computing.selected', key);
    this.enterComputerHub(key);
  }

  // Cards and shortcuts also bring the shown space and focused pane to that computer's hub space.
  // Without one unambiguous hub (or for a Tailscale-only device) only the list changes.
  enterComputerHub(key) {
    const hub = computerHub(spaces(), key, this.site, this.computers);
    if (!hub || focused()?.space === hub.id) return;
    run('space.select', { id: hub.id });
    const tab = hub.tabs.find(t => t.active) ?? hub.tabs[0];
    const list = tab ? panes().filter(p => p.tab === tab.id) : [];
    const pane = list.find(p => p.focused) ?? list.find(p => p.terminal);
    if (pane) run('pane.focus', { pane: pane.pane });
  }

  newWorkspace(machine) {
    const config = machine === null ? this.computers?.local : this.computers?.machines?.[machine];
    openOverlay({mod:'sixfold-new-space',props:{machine, machineLabel:this.computerLabel(machine), folder:config?.folder},kind:'dialog',width:440,modal:true});
  }

  button(id, text, action, t) {
    return div().id(id).px(8).py(4).rounded(5).text_size(11).text_color(t.muted)
      .hover(s => s.bg(t.hover).text_color(t.foreground)).on_click(action).child(text);
  }

  badge(status, text, t, size = 11, labelColor = null) {
    // Still glyphs: six headers share this badge, and any spin or loop on one makes
    // GPUI redraw the whole window every frame. Working is the stock spinner arc in
    // the working colour; idle is the ring, dimmed.
    const mark = status === 'working'
      ? svg('mods/workspace-chrome/spinner.svg').size(size+1).flex_none().text_color(t.working)
      : status === 'idle'
      ? svg('mods/sixfold-desk/icons/idle.svg').size(size+1).flex_none().text_color(t.idle ?? t.dim).opacity(0.6)
      : div().font_bold().child(marks[status] ?? '·');
    return h_flex().gap(5).items_center().text_size(size).text_color(t[status] ?? t.muted)
      .child(mark).child(labelColor ? div().text_color(labelColor).child(text) : text);
  }

  startFlows(cx) {
    if(this.sidebarVisible===false){this.pendingFlows=[];return;}
    this.flowTimers??=new Set();
    const after=(ms,callback)=>{
      let timer;timer=cx.timer.after(ms,cx=>{this.flowTimers.delete(timer);callback(cx);});
      this.flowTimers.add(timer);return timer;
    };
    this.pendingFlows.sort(flowOrder);
    if(this.pendingFlows.length>FLOW_BACKLOG){
      this.skippedFlows=(this.skippedFlows||0)+this.pendingFlows.length-FLOW_BACKLOG;
      this.pendingFlows=this.pendingFlows.slice(-FLOW_BACKLOG);
    }
    // One departure per slot: a single pending timer opens the next slot.
    if(this.departTimer||!this.pendingFlows.length||this.activeFlows.length>=MAX_ACTIVE_FLOWS)return;
    const event = this.pendingFlows.shift();
    const same=this.activeFlows.filter(flow=>flow.source===event.source&&flow.target===event.target);
    const occupied = new Set(this.activeFlows.map(flow => flow.lane));
    const lane = same[0]?.lane ?? [0,1,2,3,4,5].find(value=>!occupied.has(value)) ?? this.activeFlows.length%6;
    const travelMs=FLOW_TRAVEL_MS;
    const flow = { ...event, lane, travelMs, phase: 'start' };
    this.activeFlows.push(flow);
    after(60, cx => {
      flow.phase = 'travel';
      cx.notify();
    });
    after(travelMs+60, cx => {
      flow.phase = 'arrived';
      cx.notify();
    });
    after(travelMs+2200, cx => {
      this.activeFlows = this.activeFlows.filter(item => item.id !== flow.id);
      if(!this.activeFlows.length&&!this.pendingFlows.length)this.skippedFlows=0;
      this.startFlows(cx);
      cx.notify();
    });
    this.departTimer=after(departureGap(event,this.pendingFlows[0],this.pendingFlows.length),cx=>{
      this.departTimer=null;
      this.startFlows(cx);
      cx.notify();
    });
  }


  // Each of the six headers looks up only its own pane: no copy of every pane
  // and no per-pane terminal search on each redraw.
  paneHeader(t, w, cx) {
    const id = props()?.pane, onlySpace = props()?.onlySpace, list = panes();
    const own = list.find(x => x.pane === id);
    if (!own) return div();
    // Same scope as the sidebar list: the given space, or the focused space's computer.
    const spaceList = spaces(), home = spaceList.find(s => s.tabs.some(tab => tab.id === own.tab));
    const focusMachine = spaceList.find(s => s.id === focused()?.space)?.machine ?? null;
    if (!home || (onlySpace ? home.id !== onlySpace : (home.machine ?? null) !== focusMachine)) return div();
    const facts = terminals();
    const fact = facts.find(x => x.address === own.terminal);
    const p = { ...own, title: fact?.labels?.['sixfold.title'] || own.title };
    let index = 0;
    for (const x of list) if (x.tab === p.tab) { index++; if (x.pane === p.pane) break; }
    // Microphone first, where the eye lands: which pane hears you, and why one does not.
    const mic = paneMic(p, facts, shared(MIC_KEY));
    const now = Date.now();
    const feedStatus = paneFeedStatus(p, home.machine ?? null, this.panelState?.feed, shared(PANE_STATUS_KEY), t, now, this.lang());
    const style = paneHeaderStyle(feedStatus?.state === 'needs_human' ? { ...p, status: 'blocked' } : p, t);
    // Agent icon, model, speed, effort and permission of the pane's confirmed session, after the title.
    const agyPane = isAntigravity(p) || isAntigravity(fact);
    const meta = paneMeta(p.terminal, shared), name = agyPane ? antigravityTitle(title(p), p.terminal) : title(p), ask = paneAskButton(p, t, this.lang(), name);
    // Task-list progress and running sub-agents of the same confirmed session.
    const work = paneWork(p.terminal, shared);
    // The cat or state glyph moves for a few seconds after a status change, then holds its pose.
    this.paneBrief ??= briefWindow();
    const visible = window()?.visible !== false;
    const animate = this.paneBrief.active(p.pane, feedStatus ? feedStatus.state : p.status) && motionEnabled(shared) && visible;
    const briefAt = animate ? this.paneBrief.nextAt() : null;
    const reasonAt = visible && feedStatus?.nextAt && feedStatus.nextAt > now ? feedStatus.nextAt : null;
    const wakeAt = briefAt !== null && reasonAt !== null ? Math.min(briefAt, reasonAt) : briefAt ?? reasonAt;
    wakeAtBriefEnd(this, wakeAt, cx);
    // Bound animated WebP playback strictly to the brief window so GPUI stops redrawing once settled.
    const glyphMotion = animate;
    return div().size_full().bg(style.base).child(h_flex().id(`sixfold-head-${p.pane}`).size_full().min_w(0).overflow_hidden().items_center().gap(7).px(9)
      .bg(style.background).text_size(11.5)
      .border(1).border_color(style.border)
      .on_size_change((size, cx) => { const width = size.width / (settings().zoom || 1); if (Math.abs((this.headWidth || 0) - width) > 8) { this.headWidth = width; cx.notify(); } })
      .on_click(() => run('pane.focus', { pane: p.pane }))
      .when(showPaneIndex(this.site), el => el.child(div().flex_none().font_bold().text_color(p.focused ? t.accent : t.dim).child(String(index).padStart(2, '0'))))
      .when(Boolean(mic), el => el.child(paneMicChip(p, t, mic, this.headWidth)))
      .child(h_flex().flex_1().min_w(0).items_center().gap(7)
        .when(agyPane && !meta, el => el.child(image(antigravityIconPath(p.status)).w(12).h(12).flex_none()))
        .when(showTitle(name, meta), el => el.child(div().min_w(0).truncate().text_color(t.foreground).child(name)))
        .when(Boolean(meta), el => el.child(paneMetaChip(p, t, meta, this.headWidth))))
      // Session usage sits in the middle: title and an equal spacer share the room around it.
      .child(paneUsage(p, t, shared))
      .child(div().flex_1().min_w(0))
      .when(Boolean(work), el => el.child(paneWorkChip(p, t, work, this.headWidth)))
      // A waiting question/permission opens here, over its own pane, on click only.
      .when(Boolean(ask), el => el.child(ask))
      // When a 7-state feed entry matches this pane, place the reason before the glyph and status label.
      .when(Boolean(feedStatus), el => el
        .when(Boolean(feedStatus.reasonLine) && (this.headWidth == null || this.headWidth >= 320), e => e.child(div().id(`pane-reason-${p.pane}`).min_w(0).max_w(260).truncate()
          .text_size(10.5).text_color(t.muted).tooltip(feedStatus.reasonLine).accessibility_label(feedStatus.reasonLine).child(feedStatus.reasonLine)))
        .child(h_flex().id(`pane-status-${p.pane}`).flex_none().items_center().gap(5).tooltip(feedStatus.reasonLine || feedStatus.label)
          .child(sessionStatusGlyph({ state: feedStatus.state, reason: feedStatus.reasonText }, t, { id: `pane-${p.pane}`, size: 12, motion: glyphMotion, visible }))
          .child(div().flex_none().text_size(11).text_color(feedStatus.color).when(feedStatus.state === 'needs_human', label => label.font_semibold()).child(feedStatus.label))))
      // The cat is the status fallback when no 7-state feed entry matches this pane.
      .when(!feedStatus, el => el
        .child(panePet(p,t,shared,style,{animate}))
        .child(this.badge(p.status, p.status ? w[p.status] : '', t, 11, ['working', 'blocked'].includes(p.status) ? t.foreground : null))));
  }

  render(cx) {
    const t = theme();
    const w = WORDS[this.lang()];
    const role = props()?.role;
    // One pane's cards in a popup (asks.js). It needs none of the layout work below.
    if (role === 'ask') return askPopup(this, t, this.lang(), cx);
    // A pane header needs none of the sidebar's routing work, and redraws often.
    if (role === 'pane') return this.paneHeader(t, w, cx);
    if(role==='sidebar'){
      const environment=JSON.stringify([t,shared('sixfold.motion'),window()?.visible??null]);
      if(environment!==this.panelEnvironment){this.panelEnvironment=environment;this.refreshPanelPreferences?.();}
      const live=this.panelTrackingActive?agents().filter(isAntigravity).map(a=>[a.pane,a.space,a.status,a.pane_name,a.title]):[];
      const navigation=JSON.stringify([spaces().map(space=>[space.id,space.machine??null,space.active]),live]);
      if(navigation!==this.panelNavigation){this.panelNavigation=navigation;this.refreshPanelNavigation?.();}
    }
    const f = focused();
    const facts = terminals();
    const onlySpace = props()?.onlySpace;
    const selectedComputer = this.selectedComputer();
    if (role === 'sidebar') {
      // Publish the computer this sidebar shows, so the strip's CPU/RAM follow it.
      const machine = selectedComputer.startsWith('remote:') ? selectedComputer.slice(7) : null;
      const label = selectedComputer.startsWith('tailscale:') ? selectedComputer.slice(10) : this.computerLabel(machine);
      const shown = shared('sixfold.computing.shown');
      if (shown?.key !== selectedComputer || shown?.label !== label) setShared('sixfold.computing.shown', { key: selectedComputer, label });
    }
    const discoveryOnly = selectedComputer.startsWith('tailscale:');
    const selectedMachine = role === 'sidebar'
      ? (selectedComputer.startsWith('remote:') ? selectedComputer.slice(7) : null)
      : spaces().find(space => space.id === f?.space)?.machine ?? null;
    const workspaceList = spaces().filter(s => onlySpace ? s.id === onlySpace
      : (role !== 'sidebar' || !discoveryOnly) && (s.machine ?? null) === selectedMachine);
    const workspaceIds = new Set(workspaceList.map(space => space.id));
    const tabIds = new Set(workspaceList.flatMap(s=>s.tabs.map(tab=>tab.id)));
    const titles = new Map();
    for (const x of facts) if (!titles.has(x.address)) titles.set(x.address, x.labels?.['sixfold.title']);
    const all = panes().filter(p=>tabIds.has(p.tab)).map(p => ({...p, title: titles.get(p.terminal) || p.title}));
    // Task rows extend the native computer navigator. They never replace its
    // computer selection, workspace actions, documents or local card sections.
    const taskPanel=role==='sidebar'&&this.panelTrackingActive?this.panelRetained:null;
    const list = agents().filter(a => workspaceIds.has(a.space));
    const local = all.filter(p => p.tab === f?.tab);
    const taskComputer=taskComputerRecord(taskPanel?.feed,selectedMachine);
    const total = taskComputer?panelCounts({spaces:taskPanel.feed.spaces.filter(space=>space.computer===taskComputer.id)}):counts(list);
    const nodeIds = new Set([...facts.map(x=>x.address),...this.workflowNodes.map(x=>x.id)]);
    const events = [...(this.messageEvents ?? []),...this.workflowEvents].filter(e=>nodeIds.has(e.source)&&nodeIds.has(e.target));
    const unseen = address => unreadCount(this.messageEvents,address,this.readMessages);
    const palette = [t.accent, t.ansi6, t.ansi5, t.ansi3, t.ansi2, t.ansi4];
    const flows = this.activeFlows;
    const routes = simultaneousRoutes(flows);
    const still = window()?.visible===false||this.panelState?.feed?.reduced_motion===true;
    const motion = motionEnabled(shared)&&!still;
    // Alert arrivals keep their short popup unless motion was switched off (motion.js).
    const arrivalMotion = arrivalMotionEnabled(shared)&&!still;
    const endpoint = address => flows.some(flow => flow.source === address || flow.target === address);
    const known = new Set(facts.map(x => x.address));
    const machineOf = address => terminalMachine(address, known);
    // Sends that cross to another connected computer get their own marks.
    const remoteRoutes = routes.map(route => ({ route, hop: crossMachine(route, machineOf) })).filter(item => item.hop);
    const routeColor = address => palette[flows.find(flow => flow.target === address || flow.source === address)?.lane ?? 0];
    const label = address => {
      const child=this.workflowNodes.find(node=>node.id===address);
      if(child)return child.label || child.id;
      const p = panes().find(p => p.terminal === address);
      const s = spaces().find(s => s.tabs.some(tab => tab.id === p?.tab));
      return p ? `${s?.machine ? `${this.computerLabel(s.machine)} / ` : ''}${s?.name ?? ''} · ${title(p)}` : address === 'external' ? (this.lang() === 'ko' ? '외부' : 'External') : address;
    };
    const history = recentRoutes(events);
    const paths = flows.length ? routes : history.map((event, lane) => ({ ...event, lane, phase: 'history' }));
    if (role === 'footer') {
      const p = all.find(p => p.pane === f?.pane);
      const linked = terminals().find(x => x.address === f?.terminal)?.labels?.['sixfold.source-pane'];
      return h_flex().size_full().items_center().gap(10).px(12).bg(t.chrome).border_t(1).border_color(t.border)
        .text_size(11).text_color(t.muted)
        .child(div().font_bold().text_color(t.accent).child(w.input))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(p ? title(p) : w.noFocus))
        .when(Boolean(linked), e=>e.child(div().text_color(t.accent).child(w.bridge)))
        .child(div().child(`${local.length} panes · ⌘[ / ⌘] · ⌘⇧↵`));
    }
    if (role === 'toolbar') {
      return h_flex().size_full().items_center().gap(3).px(10).bg(t.chrome).text_color(t.foreground)
        .child(div().flex_1().text_size(12).font_bold().child('HERDR THEME / WORKSPACE'))
        .child(this.button('sf-blocked', `! ${w.blocked}`, () => run('sixfold-desk.next-blocked'), t))
        .child(this.button('sf-done', `✓ ${w.done}`, () => run('sixfold-desk.next-done'), t))
        .child(this.button('sf-zoom', w.zoom, () => run('pane.zoom'), t))
        .child(this.button('sf-motion', motionLabel(motionEnabled(shared)),()=>setShared('sixfold.motion',motionToggled(shared)),t))
        .when(hasPanel(layout()),e=>e.child(this.button('sf-review', w.review, () => { run('layout.select', {stack:'panel-body',child:'changes'}); run('layout.toggle',{id:'panel'}); }, t)))
        .when(hasPanel(layout()),e=>e.child(this.button('sf-files', w.files, () => { run('layout.select', {stack:'panel-body',child:'files'}); run('layout.toggle',{id:'panel'}); }, t)));
    }
    // Reading a background workspace must never change another client's focus.
    setAgentOrder(list.map(a => a.address));
    const icon = (p, program) => {
      const key=program?.key;
      const active=p.status==='working' || endpoint(p.terminal);
      const custom=['claude','codex'].includes(key);
      const color=active ? (key==='claude'?'#f5b56c':t.accent) : t.dim;
      const glyph=key==='antigravity'?image(antigravityIconPath(p.status)).w(14).h(14)
        : custom ? svg(`mods/sixfold-desk/icons/${key}.svg`).size(14).text_color(color)
        : program?.icon ? (program.tint ? svg(program.icon).size(14).text_color(color) : image(program.icon).w(14).h(14)) : div().size(14);
      return div().relative().size(16).flex_none()
        .child(glyph.absolute().left(1).top(0)
          );
    };
    const section = text => div().px(12).pt(13).pb(6).text_size(10).font_bold().text_color(t.dim).child(text);
    const agentList = agents(), spaceList = spaces();
    const groupingKey=JSON.stringify([agentList,spaceList,this.site,this.computers,shared('sixfold.language')]);
    if(this.classicGrouping?.key!==groupingKey)this.classicGrouping={key:groupingKey,machineAgents:machineCounts(agentList,spaceList),groups:projectGroups(agentList,spaceList,machine=>machine===null?null:this.computerLabel(machine))};
    const machineAgents = this.classicGrouping.machineAgents;
    // Same-named projects on two or more computers (linked groups), and those
    // being worked on from at least two now. Names only: not a message route.
    const labelOf = machine => machine === null ? null : this.computerLabel(machine);
    const allGroups = this.classicGrouping.groups;
    const linkGroups = allGroups.slice(0, 4);
    // Partner workspaces (same project on another computer) always show, in the collaboration
    // colour; hovering one side highlights the other (this.hoverSpace / this.hoverComputer).
    const collab = collabColor(t);
    const partnersOf = space => spacePartners(allGroups, space, labelOf);
    // ⑩ With two or more groups working together now, each group has its own colour on both
    // sides (this computer's workspace and the partner's computer row); one group keeps ⑨'s.
    const groupPaletteKey=JSON.stringify([allGroups.filter(group=>group.active).map(group=>group.name),t]);
    if(this.classicGrouping.paletteKey!==groupPaletteKey){this.classicGrouping.paletteKey=groupPaletteKey;this.classicGrouping.palette=groupColors(allGroups.filter(group=>group.active).map(group=>group.name),paletteMode(t),t);}
    const colorOfGroup = this.classicGrouping.palette;
    const groupColor = name => colorOfGroup.get(groupKey(name))?.color ?? collab;
    const groupIndex = name => colorOfGroup.get(groupKey(name))?.index ?? 0;
    // A cross-computer message enters the receiving workspace in its group colour.
    // Local routes and sends outside that workspace's active partners keep their palette.
    const workspaceFlowColor = flow => {
      const fallback = palette[flow.lane % palette.length];
      const hop = crossMachine(flow, machineOf);
      if (!hop) return fallback;
      const agent = agentList.find(item => item.address === flow.target);
      const pane = panes().find(item => item.terminal === flow.target);
      const recipient = spaceList.find(space => space.id === agent?.space)
        ?? spaceList.find(space => space.tabs.some(tab => tab.id === pane?.tab));
      if (!recipient || (recipient.machine ?? null) !== hop.to) return fallback;
      const partner = partnersOf(recipient);
      return partner?.active && partner.activePartners.includes(hop.from) ? groupColor(partner.group.name) : fallback;
    };
    const hoverSpace = this.hoverSpace ? spaceList.find(space => space.id === this.hoverSpace) : null;
    const hoverPartners = new Set(hoverSpace ? (partnersOf(hoverSpace)?.partners ?? []) : []);
    const hoverColor = hoverSpace && partnersOf(hoverSpace) ? groupColor(partnersOf(hoverSpace).group.name) : collab;
    const collabs = linkGroups.filter(group => group.active);
    const collabNote = this.lang()==='ko' ? '같은 프로젝트 동시 작업 표시 · 메시지 전달 증거 아님' : 'Same project worked on at once · not evidence of messages';
    const collabText = project => `${project.name}: ${project.machines.map((m, i) => `${this.computerLabel(m)}${project.working[i] ? ` ●${project.working[i]}` : ''}`).join(' · ')}`;
    // Sends between computers: counts per row for the last ten minutes, and the latest few below.
    const sendEvents = (this.messageEvents ?? []).filter(event => !event.external);
    const traffic = machineTraffic(sendEvents, machineOf, Date.now());
    const hops = machineHops(sendEvents, machineOf, 32);
    // ⑪ F: a group's newest send between its computers starts a comet on its
    // border when the packet arrives (cometPlan); without motion nothing runs.
    const comets = motion
      ? cometPlan(new Map(allGroups.filter(group => group.active).map(group => [groupKey(group.name), lastGroupSend(group, hops)])), Date.now())
      : { comets: new Map(), waking: null, flowing: false };
    // Redraw at each corner only while a comet runs or is about to start (no frame timer).
    this.collabFlowing = comets.flowing || comets.waking !== null;
    this.wakeComet?.(comets.waking, cx);
    // Computers joined now (collab.js liveLinks). Each link keeps its slot (lane and
    // colour) while it lasts; a link that ends fades out, then leaves.
    const linkColors = linkPalette(t);
    const now = Date.now();
    const links = liveLinks(linkGroups, hops, now);
    this.linkSeen ??= new Map();
    const tracked = trackLinks(this.linkSeen, links, now, motion);
    // Redraw when a link ends or fades, or when a counted send leaves the ten-minute ↑↓ window.
    const wakes = [tracked.wake, trafficWake(sendEvents, machineOf, now)].filter(value => value !== null);
    this.linkWake = wakes.length ? Math.min(...wakes) : null;
    this.scheduleLinkWake?.(this.linkWake);
    const lanes = tracked.lanes.map(entry => ({ ...entry, colors: linkColors[entry.slot % linkColors.length] }));
    // The slow dot runs for the brief window after a link starts being worked on
    // (motion.js), not for as long as the work lasts.
    this.linkBrief ??= briefWindow();
    const pulsing = new Set(lanes.filter(lane => this.linkBrief.active(lane.link.key, Boolean(lane.link.working)) && motion && lane.link.working && !lane.gone).map(lane => lane.link.key));
    this.linkFlowing = pulsing.size > 0;
    this.scheduleLinkFlow?.();
    // A workspace inside a project link, with the other computers in it. `gone` while
    // the link fades: the border is back to normal and the ⇄ mark fades with the pipe.
    const spaceLink = space => {
      const name = projectName(space, machine => machine === null ? null : this.computerLabel(machine)).normalize('NFC').toLowerCase();
      const machine = space.machine ?? null;
      const found = item => item.link.name && item.link.name.normalize('NFC').toLowerCase() === name && item.link.machines.includes(machine);
      const lane = lanes.find(item => !item.gone && found(item)) ?? lanes.find(found);
      return lane ? { lane, gone: Boolean(lane.gone), partners: lane.link.machines.filter(other => other !== machine) } : null;
    };
    const laneOf = (from, to) => lanes.find(lane => !lane.gone && lane.link.machines.includes(from) && lane.link.machines.includes(to));
    const slim=isSlimV2();
    const gutter=linkMargin();
    // Link lanes sit in a fixed right margin of the computer list (gutter), drawn
    // over it: rows keep their width whether or not a link shows. Offsets are from the right.
    const laneRight = slot => Math.max(8,gutter-28-slot*4);
    const coveredComputerPair=(a,b)=>{
      const first=taskComputerRecord(taskPanel?.feed,a),second=taskComputerRecord(taskPanel?.feed,b);
      return Boolean(first&&second&&taskPanel.feed.spaces.some(space=>space.share&&
        (space.computer===first.id&&space.share.computer===second.id||space.computer===second.id&&space.share.computer===first.id)));
    };
    const sendNote = this.lang()==='ko' ? '전송 이벤트 · 읽음 확인 아님' : 'Send event, not a read receipt';
    const computerItems = (typeof herdrNative.machines === 'function' ? herdrNative.machines() : [{name:null,layout:'ready'}]).map(machine => {
      const name = machine.name;
      const agentCount = machineAgents.get(name) ?? { blocked: 0, done: 0, working: 0, idle: 0 };
      const sharedProjects = collabs.filter(project => project.machines.includes(name));
      const displayName = this.computerLabel(name);
      const machineSpaces = spaces().filter(space => (space.machine ?? null) === name);
      const repoFlow = this.panelState?.feed?.repo_flow ?? null;
      const selected = selectedComputer === (name === null ? 'local' : `remote:${name}`);
      const ready = machine.layout === 'ready';
      const state = computerStatus(machine, this.lang(), window()?.platform);
      const config = name === null ? this.computers?.local : this.computers?.machines?.[name];
      const kind = name === null ? 'laptop' : computerKind(config?.os);
      const key = name === null ? 'local' : `remote:${name}`;
      const partnerLit = hoverPartners.has(name);
      let row = h_flex().id(`sf-computer-${key}`).relative().h(COMPUTER_ROW).flex_none().px(7).gap(6).items_center().rounded(4)
        .bg(partnerLit ? hoverColor + '1A' : selected ? t.selected : t.surface).hover(style => style.bg(t.hover))
        .on_hover((hovered, cx) => { const next = hovered ? name : (this.hoverComputer === name ? undefined : this.hoverComputer); if (next !== this.hoverComputer) { this.hoverComputer = next; cx.notify(); } })
        .tooltip(`${displayName}${name === null ? '' : ` · ${name}`}\n${state}${name === null ? '' : (this.lang()==='ko'?' · Herdr 원격 등록됨':' · Registered in Herdr')}\n${['working','done','blocked','idle'].map(status => `${w[status]} ${agentCount[status]}`).join(' · ')}${sharedProjects.length ? `\n${sharedProjects.map(collabText).join('\n')}\n${collabNote}` : ''}`)
        .on_mouse_down('left', (_event, cx) => cx.stop_propagation())
        .on_click(() => this.selectComputer(key))
        .child(svg(`mods/sixfold-desk/icons/device-${kind}.svg`).size(14).flex_none().text_color(name===null||ready||machine.layout==='loading'?t.accent:t.dim).when(machine.layout==='loading',icon=>icon.opacity(0.5)))
        .child(v_flex().flex_1().min_w(0)
          .child(div().truncate().text_size(11).font_bold().child(displayName))
          .child(h_flex().min_w(0).gap(6).items_center()
            .children(['working','done','blocked'].filter(status => agentCount[status] > 0).map(status => this.badge(status, String(agentCount[status]), t, 9)))
            // What the Repo Flow feed says was installed on this computer (nothing when unobserved).
            .when(Boolean(repoFlow),el=>{const chips=repoComputerChips(repoFlow,taskComputerRecord(this.panelState?.feed,name)?.id,t);return chips?el.child(chips):el;})
            // The icon's colour says connected; words only for an exception. The tooltip keeps the detail.
            .child(div().flex_1().min_w(0).truncate().text_size(9).text_color(machine.layout === 'loading' ? t.muted : t.blocked).child(computerAlert(machine, this.lang()) ?? ''))))
        .child(div().flex_none().text_size(9).text_color(t.dim).child(String(machineSpaces.length)))
        // Drawn over the row (absolute), so the 2px outline moves nothing.
        .when(partnerLit, el => el.child(div().absolute().top(0).left(0).right(0).bottom(0).rounded(4).border(2).border_color(hoverColor)));
      const hop = remoteRoutes.find(item => item.hop.from === name || item.hop.to === name);
      const confirmed=taskComputerRecord(taskPanel?.feed,name)?.traffic;
      const deliveries=confirmed?.unit==='deliveries';
      const sent = deliveries?confirmed.up??0:traffic.get(name)?.sent ?? 0, received = deliveries?confirmed.down??0:traffic.get(name)?.received ?? 0;
      if(deliveries&&(confirmed.up!==null||confirmed.down!==null))row=row.child(v_flex().flex_none().text_size(9).text_color(t.muted)
        .tooltip('Confirmed deliveries (counts, not bytes or a network rate)')
        .child(`↑${confirmed.up??'—'}`).child(`↓${confirmed.down??'—'}`));
      if (!deliveries&&(hop || sent || received)) {
        // No outline or blink: only the counter takes the link's packet tone while a send moves.
        const color = hop ? (laneOf(hop.hop.from, hop.hop.to)?.colors.packet ?? t.muted) : t.muted;
        const incoming = hop?.hop.to === name;
        row = row.child(h_flex().flex_none().gap(3).text_size(9).text_color(color)
          .tooltip(`${hop ? (this.lang()==='ko' ? (incoming ? '지금 다른 컴퓨터에서 받는 중' : '지금 다른 컴퓨터로 보내는 중') : (incoming ? 'Receiving from another computer now' : 'Sending to another computer now')) + '\n' : ''}${this.lang()==='ko' ? `최근 10분 다른 컴퓨터와: 보냄 ${sent} · 받음 ${received}` : `Last 10 min with other computers: sent ${sent} · received ${received}`}\n${sendNote}`)
          .when(sent > 0 || (hop && !incoming), el => el.child(`↑${sent || ''}`))
          .when(received > 0 || incoming, el => el.child(`↓${received || ''}`)));
      }
      return {row, name, active:computerActive(machine)};
    });
    if(this.computers?.tailscale){
      for(const peer of this.tailscalePeers??[]){
        const state=tailscaleStatus(peer,this.lang());
        const row = h_flex().id(`sf-tailscale-${peer.name}`).h(COMPUTER_ROW).flex_none().px(7).gap(6).items_center().rounded(4)
          .bg(selectedComputer===`tailscale:${peer.name}`?t.selected:t.surface).hover(style=>style.bg(t.hover))
          .on_mouse_down('left',(_event,cx)=>cx.stop_propagation())
          .on_click(()=>this.selectComputer(`tailscale:${peer.name}`))
          .tooltip(`${peer.host} · ${(peer.ips??[]).join(', ')} · ${peer.os}\n${state}\n${this.lang()==='ko'?'목록 표시 전용 · Herdr 원격 미등록 · SSH 연결 확인 안 됨':'Discovery only · not registered in Herdr · SSH not verified'}`)
          .child(svg(`mods/sixfold-desk/icons/device-${computerKind(peer.os, peer.name || peer.host)}.svg`).size(14).flex_none().text_color(peer.online===true?t.foreground:t.dim))
          .child(v_flex().flex_1().min_w(0)
            .child(div().truncate().text_size(11).font_bold().child(peer.name))
            .child(div().truncate().text_size(9).text_color(t.muted).child(state)));
        // Online Tailscale peers stay listed while collapsed; offline ones fold away.
        computerItems.push({row,active:peer.online===true});
      }
    }
    const activeComputers=computerItems.filter(item=>item.active);
    // Visible computer rows are COMPUTER_ROW tall with 3 px gaps: the centre of row i.
    const rowY = index => index * (COMPUTER_ROW + 3) + COMPUTER_ROW / 2;
    const rowIndex = machine => activeComputers.findIndex(item => item.name === machine);
    const otherComputers=computerItems.filter(item=>!item.active);
    const computersExpanded=shared('sixfold.computing.expanded')===true;
    const computerRows=activeComputers.map(item=>item.row);
    if(computersExpanded && otherComputers.length)computerRows.push(v_flex().id('sf-computers-other').max_h(180).flex_none().overflow_y_scroll().gap(3).children(otherComputers.map(item=>item.row)));
    if(computersExpanded && this.computers?.tailscale && this.tailscaleError)computerRows.push(div().id('sf-computers-error').px(7).text_size(10).text_color(t.blocked)
      .child(this.lang()==='ko'?'Tailscale 상태 확인 불가':'Tailscale status unavailable'));
    // Keep hidden devices out of the list entirely until explicitly expanded.
    // The title's small disclosure is the only collapsed entry point.
    const computerSection=h_flex().px(12).pt(13).pb(6).gap(3).items_center()
      .child(div().text_size(10).font_bold().text_color(t.dim).child(this.lang()==='ko'?'컴퓨팅':'COMPUTERS'))
      .when(otherComputers.length>0 || Boolean(this.computers?.tailscale && this.tailscaleError),e=>e.child(div().id('sf-computers-toggle').w(20).h(18).text_size(11).text_color(t.muted)
        .hover(style=>style.text_color(t.foreground))
        .tooltip(this.lang()==='ko'?'미연결·미등록 컴퓨터 펼치기/접기':'Show/hide disconnected or unregistered computers')
        .on_mouse_down('left',(_event,cx)=>cx.stop_propagation())
        .on_click(()=>setShared('sixfold.computing.expanded',!computersExpanded))
        .child(computersExpanded?'▾':'▸')));
    // A workspace's rows are its terminals; a mod pane (document tabs, a usage panel) has no
    // terminal and is not a session, so it gets no row and no count.
    this.classicMembers??=new Map();
    const groups=orderSpaceCards(workspaceList.map(s=>{
      const raw=s.tabs.flatMap(tab=>all.filter(p=>p.tab===tab.id&&p.terminal)),key=JSON.stringify(raw);
      let cached=this.classicMembers.get(s.id);
      if(cached?.key!==key){cached={key,members:priority(raw)};this.classicMembers.set(s.id,cached);}
      return {s,members:cached.members};
    }),s=>workspacePinned(s,this.workspacePins),s=>taskPanel?.taskFor(s));
    for(const id of this.classicMembers.keys())if(!workspaceIds.has(id))this.classicMembers.delete(id);
    // A task card's meta line (Slack · Linear) also carries badges with a state; a card without
    // one keeps them on a badge row. Launcher-only badges ('기억') sit in the header: no row.
    const metaLine=s=>{const task=taskPanel?.taskFor(s);return Boolean(task&&taskPanel?.bodyFor(s)&&(task.slack||task.work));};
    const badgeRow=s=>!metaLine(s)&&lineBadges(spaceBadges(this,s));
    const extraHeight=s=>badgeRow(s)?20:0;
    // A task card with a meta line carries Slack and Linear alerts there; the separate alerts row is for other cards.
    const mergedAlerts=s=>Boolean(taskPanel?.bodyFor(s)&&(taskPanel.taskFor(s)?.work||alertsOnMetaLine(taskPanel.taskFor(s),s.name)));
    const alertRowHeight=s=>hasWorkspaceAlerts(s.name)&&!mergedAlerts(s)?26:0;
    const positions={};let offset=0;
    for(const {s,members} of groups){
      const task=taskPanel?.taskFor(s),card=taskPanel?.layout?.cards.find(card=>card.space.id===task?.id);
      if(card){
        for(const p of members){
          const agent=task.agents.find(agent=>agent.nav?.pane_id===String(p.pane).split('/').pop()&&agent.nav.machine===(s.machine??null));
          const row=card.rows.find(row=>row.kind==='agent'&&row.agent.id===agent?.id);
          const anchor=taskPanel?.layout?.anchors.get(agent?.id);
          if(row)positions[p.terminal]=offset+(Number.isFinite(anchor?.y)?anchor.y:row.y+row.height/2)-card.top+6+extraHeight(s)+alertRowHeight(s);
        }
        offset+=(this.boxSizes?.[s.id]?.h||card.height+9+extraHeight(s)+alertRowHeight(s))+12;
        continue;
      }
      let row=offset+51+extraHeight(s)+alertRowHeight(s);
      for (const p of members) {
        positions[p.terminal]=row;row+=30;
        {
          for(const node of sessionChildren(this.workflowNodes,p.terminal,this.expandedAgents.has(p.terminal))) {
            positions[node.id]=row;row+=44;
          }
        }
      }
      offset=row-3;
    }
    const workspaceColor = s => { const saved=shared('space.colors')?.[s.id]; if(saved)return saved.startsWith('#')?saved:(t[saved]||t.accent); const local=workspaceLocal(s,this.site)?.color; return workspaceIdentity(s,this.site)==='hub' ? t.accent : local ? (local.startsWith('#')?local:(t[local]||t.accent))
      : [t.accent,t.ansi5,t.ansi6,t.ansi3,t.ansi2,t.ansi4][[...s.id].reduce((hash,c)=>(hash*31+c.charCodeAt(0))>>>0,0)%6]; };
    const workspaceMark = s => {
      const configured=this.workspaceIcons[s.id] || this.workspaceIcons[s.name];
      const icon=typeof configured==='string'?{path:configured}:configured;
      const box=h_flex().size(16).flex_none().rounded(4).items_center().justify_center();
      if(icon?.path)return box.bg(icon.background||t.surface).child(
        icon.path.toLowerCase().endsWith('.svg') && icon.tint
          ? svg(icon.path).size(14).text_color(workspaceColor(s)) : image(icon.path).w(14).h(14));
      return box.bg(workspaceColor(s)).child(svg(`mods/sixfold-desk/icons/ws-${workspaceIdentity(s,this.site)||'workspace'}.svg`).size(12).flex_none().text_color(t.background));
    };
    // The header's docs button: the space's document finder (search, sort, filters) in a popover.
    const docsButton=s=>{
      const count=docsGroup(this,s)?.files?.length;
      const trigger=h_flex().id(`sf-docs-open-${s.id}`).h(18).flex_none().px(3).gap(2).items_center().rounded(4).cursor_pointer()
        .text_color(t.dim).hover(e=>e.bg(t.hover).text_color(t.foreground))
        .tooltip(`문서 찾기${Number.isInteger(count)?` · ${count}건`:''}`)
        .child(svg('mods/sixfold-desk/icons/doc.svg').size(12).flex_none())
        .when(Number.isInteger(count)&&count>0,e=>e.child(div().text_size(9).font_normal().child(String(count))));
      // The header's own press starts a drag; a press on the button belongs to the finder.
      return div().flex_none().on_mouse_down('left',(_e,cx)=>cx.stop_propagation()).on_mouse_up('left',(_e,cx)=>cx.stop_propagation())
        .child(docsFinder(this,s,trigger,t,{leadingGap:gutter+14,notify:cx=>this.invalidateSidebar?this.invalidateSidebar():cx?.notify?.()}));
    };
    this.classicCards?.begin();
    const spaceRows=groups.map(({s,members})=>{
      const task=taskPanel?.taskFor(s),taskBody=taskPanel?.bodyFor(s);
      const partner=partnersOf(s),mark=spaceLink(s);
      const badgeKey=`${s.machine??''}|${String(s.id).split('/').pop()}`;
      const key=JSON.stringify([s,members,task?.id,Boolean(taskBody),Boolean(task?.slack||task?.work),task?.memory,task?.share,task?.role_group,task?.agents.map(agent=>[agent.id,agent.status,agent.closing]),taskPanel?.names&&[...taskPanel.names],taskPanel?.feed?.links,taskPanel?panelWidthClass(taskPanel.panelWidth):0,t,w,motion,partner,mark,comets.comets.get(groupKey(partner?.group.name??mark?.lane.link.name)),
        this.boxSizes?.[s.id],partner?.partners.includes(this.hoverComputer)||false,this.dragSpace,this.overSpace,
        this.workspaceIcons[s.id]||this.workspaceIcons[s.name],workspaceColor(s),workspacePinned(s,this.workspacePins),
        this.fileBadges?.[badgeKey],alertCardSignature(s.name,arrivalMotion),shared('sixfold.workspace.badges')?.[badgeKey],this.projectDocs?.spaces?.[s.id]||this.projectDocs?.spaces?.[s.name],
        docsFinderSignature(this,s.id),
        members.map(p=>[unseen(p.terminal),endpoint(p.terminal),routeColor(p.terminal),askFor(this.asks,p.terminal),
          sessionChildren(this.workflowNodes,p.terminal,true),this.expandedAgents.has(p.terminal),list.find(a=>a.address===p.terminal)?.program])]);
      const build=()=>{ const mark=spaceLink(s);
      // A partner on another computer always shows in the header (icon + its name, in the
      // collaboration colour). While worked on together now the box gets a 2px outline and
      // a 10% tint, and a filled ⇄ badge sits on its top edge; all drawn over the box, so
      // nothing moves. Hovering the partner's computer row lights the box the same way.
      const partner=partnersOf(s);
      const partnerNames=partner ? partner.partners.map(m => this.computerLabel(m)) : [];
      const partnerText=partner ? `${partnerNames.map((label, i) => `${label} · ${partner.group.name}${partner.working[i] ? ` · ${w.working} ${partner.working[i]}` : ''}`).join('\n')}\n${collabNote}` : '';
      // Worked on together now comes from the project itself (spacePartners), not from the
      // pipe lanes, which hold at most four links; a lane only lets an ended badge fade out.
      const sharing=partner?.active ? partner.activePartners : null;
      const collab=groupColor(partner?.group.name ?? mark?.lane.link.name);
      const size=this.boxSizes?.[s.id];
      const groupName=partner?.group.name ?? mark?.lane.link.name;
      const comet=sharing ? comets.comets.get(groupKey(groupName)) : null;
      const flowView=comet&&size ? borderComet({id:s.id,start:comet.start,w:size.w,h:size.h,color:collab,step:comet.step,motion}) : null;
      const badgePartners=sharing ?? (mark?.gone ? mark.partners : null);
      const lit=Boolean(sharing) || (this.hoverComputer !== undefined && Boolean(partner?.partners.includes(this.hoverComputer)));
      const markView = badgePartners ? h_flex().id(`sf-space-mark-${s.id}`).absolute().top(-8).right(10).h(15).px(5).items_center().rounded(4).bg(collab)
        .text_size(10).font_bold().text_color(onCollab(collab)).opacity(sharing ? 1 : 0).when(motion,el=>el.transition('opacity',600))
        .tooltip(`${badgePartners.map(m => this.computerLabel(m)).join(', ')}${this.lang()==='ko' ? '과 협업 중' : ': worked on together now'}\n${collabNote}`)
        .child(`⇄${badgePartners.length > 1 ? badgePartners.length : ''}`) : null;
      const outline = sharing ? breathingBorder({id:s.id,color:collab,period:breathPeriod(groupIndex(groupName)),motion,dim:Boolean(comet&&size&&comet.step>0)})
        : lit ? div().absolute().top(-1).left(-1).right(-1).bottom(-1).rounded(7).border(2).border_color(collab) : null;
      // The name is text on the header, so its colour is chosen for that header's background.
      const tailColor = collabColor(t, s.active ? t.selected : t.surface);
      const feedPartner=task?.share?taskPanel.feed.computers.find(computer=>computer.id===task.share.computer):null;
      const feedTone=feedPartner?taskPanel.color(`computer:${feedPartner.id}`):null;
      const localPartners=task?panelSpacePartners(taskPanel.feed,task.id):[];
      const localPartner=localPartners[0];
      const hasPartnerTail = Boolean(partner && workspaceIdentity(s,this.site)!=='hub');
      const chipCount = (task?.role_group ? 1 : 0) + (feedPartner || hasPartnerTail ? 1 : 0) + (localPartner ? 1 : 0);
      const cardWidth = taskPanel?.panelWidth || 320;
      const chipMax = cardWidth < 380 ? (chipCount >= 2 ? 48 : 72) : 94;
      const roleMax = cardWidth < 380 ? (chipCount >= 2 ? 52 : 76) : 110;
      // The hub space is the shared room itself, so its header carries no computer tag.
      const partnerTail = hasPartnerTail ? h_flex().id(`sf-partner-${s.id}`).max_w(chipMax).min_w(0).gap(3).items_center().text_size(12).font_normal().text_color(tailColor)
        .tooltip(partnerText)
        .child(svg(`mods/sixfold-desk/icons/device-${computerKind(this.computers?.machines?.[partner.partners[0]]?.os)}.svg`).size(14).flex_none().text_color(tailColor))
        .child(div().min_w(0).truncate().child(`${partnerNames[0]}${partnerNames.length > 1 ? ` +${partnerNames.length - 1}` : ''}`)) : null;
      const metrics=task?panelHeaderMetrics(task,taskPanel.panelWidth,{crowded:chipCount>0}):null;
      const chip=(id,label,tone,icon)=>h_flex().id(id).h(18).max_w(chipMax).min_w(0).px(5).gap(3).items_center().rounded(9)
        .bg(tone+'1F').border(1).border_color(tone+'5C').text_color(tone).text_size(10).font_normal().tooltip(label)
        .child(svg(`mods/sixfold-desk/icons/${icon}.svg`).size(11).flex_none())
        .child(div().min_w(0).truncate().child(label));
      return v_flex().id(`sf-space-${s.id}`).relative().min_w(0).ml(7).mr(gutter).mb(12).flex_none().rounded(6).border(1).border_color(feedTone|| (workspacePinned(s,this.workspacePins)?t.accent:t.border))
      .when(lit,e=>e.bg(collab+'1A')).when(Boolean(feedTone),e=>e.bg(feedTone+'1A'))
      // ⑩ The box's size, for the flow drawn along its border.
      .on_size_change((size,cx)=>{const zoom=settings().zoom||1,w=size.width/zoom,h=size.height/zoom,prev=this.boxSizes?.[s.id];if(!prev||Math.abs(prev.w-w)>0.5||Math.abs(prev.h-h)>0.5){this.boxSizes={...this.boxSizes,[s.id]:{w,h}};this.invalidateSidebar?this.invalidateSidebar():cx.notify();}})
      .on_hover((hovered,cx)=>{const next=hovered?s.id:(this.hoverSpace===s.id?null:this.hoverSpace);if(next!==this.hoverSpace){this.hoverSpace=next;this.invalidateSidebar?this.invalidateSidebar():cx.notify();}})
      .when(this.dragSpace && this.overSpace===s.id && this.dragSpace!==s.id,e=>e.border_t(2).border_color(t.accent))
      .on_mouse_move((_event,cx)=>{
        const source=spaces().find(x=>x.id===this.dragSpace);
        if(source && (source.machine??null)===(s.machine??null) && this.overSpace!==s.id){this.overSpace=s.id;this.invalidateSidebar?this.invalidateSidebar():cx.notify();}
      })
      .on_mouse_up('left',(_event,cx)=>{
        const source=spaces().find(x=>x.id===this.dragSpace);
        if(!source)return;
        this.dragSpace=null;this.overSpace=null;
        if(source.id!==s.id && (source.machine??null)===(s.machine??null)){
          this.suppressClickUntil=Date.now()+250;
          run('space.move',{id:source.id,index:spaces().findIndex(x=>x.id===s.id)+1});
        } else if(source.id===s.id)run('space.select',{id:s.id});
        cx.stop_propagation();this.invalidateSidebar?this.invalidateSidebar():cx.notify();
      })
      .child(v_flex().id(`sf-space-clip-${s.id}`).w_full().min_w(0).gap(2).overflow_hidden()
      .child(h_flex().id(`sf-space-head-${s.id}`).h(36).min_w(0).overflow_hidden().flex_none().pl(6).pr(8).items_center().gap(4).rounded(5).border_l(3).border_color(workspaceColor(s)).bg(s.active?t.selected:t.surface).text_size(12).font_bold()
        .when(this.dragSpace===s.id && this.overSpace!==s.id,e=>e.opacity(0.5))
        .when(this.dragSpace && this.overSpace===s.id && this.dragSpace!==s.id,e=>e.border(1).border_color(t.accent))
        .tooltip(`${sharing ? `${sharing.map(m => this.computerLabel(m)).join(', ')}${this.lang()==='ko' ? '과 협업 중' : ': worked on together now'} · ${collabNote}\n` : partner ? `${partnerText}\n` : ''}${this.lang()==='ko'?'드래그하여 순서 변경':'Drag to reorder'}`)
        .on_mouse_down('left',(_event,cx)=>{
          // The sidebar is a window_drag region; this press belongs to the space.
          cx.stop_propagation();
          this.dragSpace=s.id;this.overSpace=s.id;
          this.invalidateSidebar?this.invalidateSidebar():cx.notify();
        })
        .child(workspaceMark(s))
        .when(workspacePinned(s,this.workspacePins),e=>e.child(div().id(`sf-pinned-${s.id}`).w(14).flex_none()
          .tooltip(this.lang()==='ko'?'고정 워크스페이스 · workspace-pins.local.json':'Pinned workspace · workspace-pins.local.json')
          .child(svg('mods/sixfold-desk/icons/pin.svg').size(12).text_color(t.accent))))
        .child(div().id(`sf-space-name-${s.id}`).flex_1().min_w(TITLE_MIN).truncate().text_color(s.active?t.foreground:t.muted).tooltip(s.name).child(s.name))
        .when(Boolean(task?.role_group),e=>e.child(div().id(`sf-space-role-${s.id}`).min_w(0).max_w(roleMax).truncate()
          .px(4).rounded(3).border(1).border_color(t.accent).text_size(9).font_normal().text_color(t.accent)
          .tooltip(task.role_group.label).accessibility_label(task.role_group.label).child(task.role_group.label)))
        .when(Boolean(feedPartner),e=>e.child(chip(`sf-task-partner-${s.id}`,feedPartner.name,feedTone,'device-computer')))
        .when(!feedPartner&&Boolean(partnerTail),e=>e.child(partnerTail))
        .when(Boolean(localPartner),e=>e.child(chip(`sf-local-partner-${s.id}`,localPartner.name+(localPartners.length>1?` +${localPartners.length-1}`:''),paletteMode(t)==='light'?'#56307D':'#c3a6ff','link')))
        .when(Boolean(metrics?.hasMemory),e=>{
          const memBadge=memoryBadge(this)(task);
          return e.child(h_flex().id(`sf-task-memory-${s.id}`).w(metrics.memoryWidth).flex_none().px(metrics.compact?2:4).h(16).items_center().justify_center().rounded(3).bg(t.selected)
            .text_size(metrics.memoryTextSize).text_color(t.ansi6||t.accent).tooltip(metrics.memoryTooltip)
            .when(Boolean(memBadge),el=>el.cursor_pointer()
              .on_mouse_down('left',(_ev,cx)=>cx.stop_propagation())
              .on_click((_ev,cx)=>{cx.stop_propagation();activateBadge(memBadge);}))
            .child(div().min_w(0).truncate().child(metrics.memoryLabel)));
        })
        .child(h_flex().id(`sf-header-tail-${s.id}`).flex_none().gap(4).items_center()
          .on_size_change((size,cx)=>{const w=size.width/(settings().zoom||1),prev=this.headerTailWidths?.[s.id];if(prev===undefined||Math.abs(prev-w)>0.5){this.headerTailWidths={...this.headerTailWidths,[s.id]:w};this.invalidateSidebar?this.invalidateSidebar():cx.notify();}})
          .when(Boolean(metrics?.count),e=>e.child(div().w(metrics.countWidth).flex_none().text_size(metrics.compact?9:10).text_color(t.muted).child(`◌ ${metrics.count}`)))
          .when(spaceBadges(this,s).length>0&&!lineBadges(spaceBadges(this,s)),e=>e.child(workspaceBadges(this,s,t)))
          .when(!metrics,e=>e.child(div().text_size(10).text_color(t.muted).child(String(members.length))))
          .child(docsButton(s))))
      .when(extraHeight(s)>0,e=>e.child(h_flex().id(`sf-space-extras-${s.id}`).h(18).flex_none().px(7).gap(4).items_center().min_w(0)
        .child(workspaceBadges(this,s,t))
      ))
      .when(alertRowHeight(s)>0,e=>e.child(workspaceAlertsRow(s,t,{motion})))
      .children(taskBody?[taskBody]:members.map(p=>{
        const tab=s.tabs.find(tab=>tab.id===p.tab);
        const records=sessionChildren(this.workflowNodes,p.terminal,true);
        const children=sessionChildren(this.workflowNodes,p.terminal,this.expandedAgents.has(p.terminal));
        const activeCount=records.filter(activeWorkflow).length;
        const program=list.find(a=>a.address===p.terminal)?.program??p.program;
        const rowTitle=program?.key==='antigravity'?antigravityTitle(title(p),p.terminal):title(p);
        return v_flex().gap(2).flex_none().child(h_flex().id(`sf-member-${p.pane}`).h(28).flex_none().px(7).gap(6).items_center().rounded(4).bg(p.focused?t.selected:t.chrome)
          .when(endpoint(p.terminal),e=>e.border(1).border_color(routeColor(p.terminal)))
          .tooltip(`${s.name} / ${tab.name} / ${rowTitle}`)
          .hover(h=>h.bg(t.hover)).on_click(()=>{
            if((this.suppressClickUntil??0)>Date.now() || (this.dragSpace && this.overSpace!==this.dragSpace))return;
            run('tab.select',{id:tab.id});run('pane.focus',{pane:p.pane});
          })
          .child(icon(p,program))
          .child(div().flex_1().min_w(0).truncate().text_size(11).child(rowTitle))
          .when(unseen(p.terminal)>0,e=>e.child(div().px(4).rounded(3).bg(t.accent).text_color(t.background).text_size(10).tooltip(this.lang()==='ko'?`읽지 않은 메시지 ${unseen(p.terminal)}개`:`${unseen(p.terminal)} unread messages`).child(String(unseen(p.terminal)))))
          .when(records.length>0,el=>el.child(div().id(`sf-children-${p.terminal}`).px(3).rounded(3).text_size(10).text_color(t.accent)
            .tooltip(this.lang()==='ko'?'완료·상태 미확인 기록 펼치기/접기':'Show/hide completed and unknown records')
            .on_mouse_down('left',(_event,cx)=>cx.stop_propagation())
            .on_mouse_up('left',(_event,cx)=>cx.stop_propagation())
            .on_click((_event,cx)=>{cx.stop_propagation();
              if(this.expandedAgents.has(p.terminal))this.expandedAgents.delete(p.terminal);else this.expandedAgents.add(p.terminal);
              this.invalidateSidebar?this.invalidateSidebar():cx.notify();
            }).child(`${this.expandedAgents.has(p.terminal)?'▾':'▸'} ${activeCount} · 기록 ${records.length-activeCount}`)))
          .when(Boolean(askFor(this.asks,p.terminal)),e=>e.child(div().id(`sf-ask-chip-${p.terminal}`).px(4).rounded(3).bg(t.blocked).text_color(t.background).text_size(10)
            .tooltip(askFor(this.asks,p.terminal)?.title||'').child('?')))
          .child(this.badge(p.status,'',t)))
          .when(children.length>0,el=>el.children(children.map(node=>h_flex().id(`sf-node-${node.id}`).h(42).flex_none().pl(12+Math.min(node.depth,4)*5).pr(5).gap(4).items_center().rounded(3)
            .when(endpoint(node.id),el=>el.border(1).border_color(routeColor(node.id)))
            .tooltip(`${s.name} / ${title(p)} · ${node.label||node.id} · ${node.task||''} · ${workflowStatus(node,this.lang())} · ${node.statusSource||'상태 출처 미확인'}`)
            .on_click(()=>run('agent.focus',{terminal:p.terminal}))
            .child(div().text_size(10).text_color(t.dim).child('↳'))
            .child(v_flex().flex_1().min_w(0).gap(2)
              .child(div().truncate().text_size(10).text_color(t.muted).child(node.task||node.label||''))
              .child(div().truncate().text_size(9).text_color(t.dim).child(`${s.name} / ${title(p)} · ${node.label||''}`)))
            .child(div().text_size(9).text_color(t.dim).child(workflowStatus(node,this.lang()))))));

      }))).when(Boolean(outline),e=>e.child(outline))
      // ⑩ While worked on together now (and motion is on), a flow runs around the border.
      .when(Boolean(flowView),e=>e.child(flowView)).when(Boolean(markView),e=>e.child(markView));};
      return this.classicCards?this.classicCards.card(s.id,key,build):build();
    });
    this.classicCards?.end();
    const hostedHeaderMemoryAnchor = (s, task) => {
      if (!task || !taskPanel) return undefined;
      const partner = partnersOf(s);
      const hasPartnerTail = Boolean(partner && workspaceIdentity(s, this.site) !== 'hub');
      const hasFeedPartner = Boolean(task.share && taskPanel.feed.computers.some(computer => computer.id === task.share.computer));
      const hasLocalPartner = panelSpacePartners(taskPanel.feed, task.id).length > 0;
      const crowded = Boolean(task.role_group || hasFeedPartner || hasPartnerTail || hasLocalPartner);
      const metrics = panelHeaderMetrics(task, taskPanel.panelWidth, { crowded });
      if (!metrics.hasMemory) return undefined;
      const measuredTail = this.headerTailWidths?.[s.id];
      if (Number.isFinite(measuredTail)) return -(9 + measuredTail + 4 + metrics.memoryWidth / 2);
      const fallbackTail = 18 + (metrics.count > 0 ? metrics.countWidth + 4 : 0);
      return -(9 + fallbackTail + 4 + metrics.memoryWidth / 2);
    };
    const taskEntries=groups.map(({s,members})=>{
      const task=taskPanel?.taskFor(s),card=taskPanel?.layout?.cards.find(card=>card.space.id===task?.id);
      return {task,alertHeight:extraHeight(s)+alertRowHeight(s),memoryAnchorX:hostedHeaderMemoryAnchor(s,task),height:this.boxSizes?.[s.id]?.h||
        (card?card.height+9:(members.length*30+40))+extraHeight(s)+alertRowHeight(s)};
    });
    // With stage data the repositories are REPOS right under COMPUTERS (PUSH · CI · CD); an observation
    // without stages keeps the repository section below the spaces, with its event lines.
    const repoGraph=this.panelState?.feed?.repo_flow?null:projectRepositoryGraph(this.panelState?.feed?.repo_activity);
    const repoHost=repoGraph?hostedTaskLayout(taskPanel?.layout,taskEntries):null;
    const repoRows=repoGraph?repositoryLayout(repoGraph,repoHost.height):null;
    const repoFlowView=this.panelState?.feed?.repo_flow?mountRepoFlow(this,this.panelState.feed.repo_flow,t,cx):null;
    const repoBlockHeight=repoFlowView?(this.repoFlowBlockHeight??repoFlowHeight(this.panelState.feed.repo_flow,this.repoFlowExpanded===true)+6):0;
    // A request waits as a tab right beside the card of the space that asked (bounds in this list).
    const feedAsks=this.panelState?.feed?.asks??[],placedAsks=new Set();
    const askTabs=[];{let top=0;groups.forEach(({s},i)=>{const task=taskPanel?.taskFor(s),size=this.boxSizes?.[s.id];
      const spaceIds=new Set(task?feedAsks.filter(ask=>ask?.space===task.id).map(ask=>ask.id):[]);
      const spaceCards=(this.asks??[]).filter(card=>spaceIds.has(card.id)),spacePanes=[];for(const card of spaceCards){const terminal=card.terminal??null,group=spacePanes.find(g=>g.terminal===terminal);if(group)group.cards.push(card);else spacePanes.push({terminal,cards:[card]});}
      const tab=task&&size&&spacePanes.length?spaceAskView(feedAsks,task.id,t,this.lang(),{bounds:{x:7,y:top,w:size.w,h:size.h},
        panes:spacePanes.length,
        // One queue for the space: every asking pane's requests, oldest first, one at a time.
        onOpen:()=>{const names={};for(const g of spacePanes){const p=g.terminal?panes().find(x=>x.terminal===g.terminal):null;names[g.terminal??'']=p?title(p):(g.terminal||'');}
          const oldest=spaceCards[0];
          openAskPopup(oldest?.terminal??null,s.name,spaceCards,{terminals:spacePanes.map(g=>g.terminal),names});}}):null;
      // Only requests the tab can open leave the 확인 대기 list below.
      if(tab)askTabs.push(tab);if(tab)for(const card of spaceCards)placedAsks.add(card.id);
      top+=taskEntries[i].height+12;});}
    const unplacedAsks=(this.asks??[]).filter(card=>!placedAsks.has(card.id));
    // New-alert arrivals: a popup on the card's spot, then a pixel block steps into its badge.
    const arrivalCards=[];{let top=0;groups.forEach(({s},i)=>{arrivalCards.push({s,top,extra:extraHeight(s),merged:mergedAlerts(s),width:this.boxSizes?.[s.id]?.w||0});top+=taskEntries[i].height+12;});}
    const arrivalViews=alertArrivalLayer(this,cx,{cards:arrivalCards,motion:arrivalMotion,t,right:gutter+4});
    const workspaceTree=v_flex().relative().flex_none().children(spaceRows)
      .when(Boolean(taskPanel?.feed),e=>e.child(taskPanel.hostFlows(taskEntries,
        taskComputerAnchors(taskPanel.feed,activeComputers,this.computerBlockHeight??(activeComputers.length*39+3),(this.spaceSectionHeight??31)+repoBlockHeight),gutter)))
      .children(paths.filter(flow => positions[flow.source] !== undefined && positions[flow.target] !== undefined).map(flow => {
        const from=positions[flow.source], to=positions[flow.target];
        return pipeline({id:flow.id,width:8+(flow.lane%2)*6,inset:6,from,to,color:workspaceFlowColor(flow),phase:flow.phase,packets:flow.packets,motion:flow.kind==='delegate'?motion:arrivalMotion,unit:1/(Number(settings()?.zoom)||1)})
          .right(gutter-18-(flow.lane%2)*6);
      }))
      // The far end is on another computer: run the pipe up to the top of this list,
      // just under the computer rows (the far computer's row is marked there).
      .children(remoteRoutes.filter(({route}) => (positions[route.source] === undefined) !== (positions[route.target] === undefined)).map(({route}) => {
        const outgoing = positions[route.source] !== undefined;
        const row = outgoing ? positions[route.source] : positions[route.target];
        return pipeline({id:`${route.id}-hop`,width:8+(route.lane%2)*6,inset:6,from:outgoing?row:0,to:outgoing?0:row,color:workspaceFlowColor(route),phase:route.phase,packets:route.packets,motion:route.kind==='delegate'?motion:arrivalMotion,unit:1/(Number(settings()?.zoom)||1)})
          .right(gutter-18-(route.lane%2)*6);
      }))
      .children(arrivalViews)
      .children(askTabs)
      .when(Boolean(repoGraph),e=>e.child(repositorySection(repoGraph,t,{div,h_flex,v_flex},{gutter:gutter}))
        .child(repositoryFlowLayer(repoGraph,{agents:repoHost.anchors,repos:repoRows.anchors,height:repoHost.height+repoRows.height},this.repoActivity?.state,t,{div},{gutter:gutter})));
    const runnerView=slim?runnerSection(this.runnerRuns,t,this.lang()):null;
    return v_flex().id('sixfold-sidebar').size_full().bg(t.chrome).text_color(t.foreground)
      // Width only matters to the task panel's breakpoints; between them the
      // flex layout resizes the cards without a redraw.
      .on_size_change((size,cx)=>{if(this.panelRetained?.resize(size.width/(settings().zoom||1))){this.invalidateSidebar?this.invalidateSidebar():cx.notify();}})
      .on_mouse_up('left',(_e,cx)=>{
        if(this.dragSpace){this.dragSpace=null;this.overSpace=null;cx.notify();}
      })
      .child(v_flex().id('sf-top-chrome').h(slim?36:52).flex_none().border_b(1).border_color(t.border)
        .child(h_flex().h(slim?35:30).flex_none().pl(window()?.platform==='macos'?76:12).pr(10).items_center().gap(6)
          .child(div().flex_1().min_w(0).truncate().font_bold().text_size(14).child('Herdr'))
          .child(h_flex().id('sf-header-counts').flex_none().gap(10).items_center().font_bold()
            .children(['blocked','done','working'].map(s => this.badge(s,String(total[s]),t,12))))
          .when(slim,e=>e.child(div().id('sf-language').px(5).py(1).rounded(4).text_size(10).text_color(t.dim)
            .cursor_pointer().hover(s=>s.bg(t.hover).text_color(t.foreground))
            .on_click(()=>run('sixfold-desk.language'))
            .child(w.language))))
        .when(!slim,e=>e.child(h_flex().h(20).flex_none().pl(10).pr(8).items_center().gap(4)
          .when(Boolean(this.panelState?.feed),e=>e.child(div().id('sf-tracking').px(5).py(1).rounded(4).text_size(10).text_color(taskPanel?t.muted:t.dim)
            .cursor_pointer().hover(s=>s.bg(t.hover).text_color(t.foreground))
            .on_click(()=>setShared('sixfold.panel.enabled',!this.panelTrackingActive))
            .child(this.lang()==='ko'?(taskPanel?'작업 켜짐':'작업'):(taskPanel?'Tasks on':'Tasks'))))
          .child(div().id('sf-motion').px(5).py(1).rounded(4).text_size(10).text_color(t.dim)
            .cursor_pointer().hover(s=>s.bg(t.hover).text_color(t.foreground))
            .on_click(()=>setShared('sixfold.motion',motionToggled(shared)))
            .child(motionLabel(motion)))
          .child(div().flex_1())
          .child(div().id('sf-language').px(5).py(1).rounded(4).text_size(10).text_color(t.dim)
            .cursor_pointer().hover(s=>s.bg(t.hover).text_color(t.foreground))
            .on_click(()=>run('sixfold-desk.language'))
            .child(w.language)))))
      .child(v_flex().id('sf-scroll').flex_1().min_h(0).overflow_y_scroll()
        .child(computerSection)
        .child(v_flex().relative().flex_none().pl(7).pr(gutter).pb(6).gap(3).children(computerRows)
          .on_size_change((size,cx)=>{const h=size.height/(settings().zoom||1);if(Math.abs((this.computerBlockHeight??0)-h)>0.5){this.computerBlockHeight=h;this.invalidateSidebar?this.invalidateSidebar():cx.notify();}})
          // Computers joined now: right-angle 1px dashed pipes in the right margin, one lane
          // each, ending on the rows. A slow dim dot runs while they work together; a send
          // passes from its sender's row to its receiver's as a brighter packet.
          .children(slim?[]:lanes.filter(lane=>!lane.link.machines.every((a,i,all)=>all.slice(i+1).every(b=>coveredComputerPair(a,b)))).flatMap(lane => {
            const rows = lane.link.machines.map(rowIndex).filter(index => index >= 0).sort((a, b) => a - b);
            if (rows.length < 2) return [];
            const right = laneRight(lane.slot), top = rowY(rows[0]), bottom = rowY(rows[rows.length - 1]);
            // A project's pipe and packet take its border colour, so both ends match.
            const color = lane.link.name ? groupColor(lane.link.name) : lane.colors.link;
            const group = linkGroups.find(item => item.name === lane.link.name);
            const tip = group
              ? `${collabText(group)}\n${collabNote}`
              : `${lane.link.machines.map(m => this.computerLabel(m)).join(' ↔ ')}\n${this.lang()==='ko' ? '최근 5분 안 송수신' : 'Sent within the last 5 minutes'} · ${sendNote}`;
            const fade = el => el.opacity(lane.gone ? 0 : 1).when(motion, e => e.transition('opacity', 600));
            const parts = [fade(div().id(`sf-link-${lane.link.key}`).absolute().right(right).top(top).w(2).h(bottom - top).border_r(1).border_dashed().border_color(color).tooltip(tip))];
            for (const row of rows) parts.push(fade(div().id(`sf-link-${lane.link.key}-${row}`).absolute().right(right).top(rowY(row)).w(gutter - right).h(2).border_t(1).border_dashed().border_color(color)));
            // A pulse as wide as the 1px pipe, kept between its two ends, so it never sticks out.
            if (pulsing.has(lane.link.key) && bottom - top > LINK_PULSE) parts.push(div().id(`sf-link-flow-${lane.link.key}`).absolute().right(right).w(1).h(LINK_PULSE).bg(color)
              .top(this.linkFlowEnd ? bottom - LINK_PULSE + 1 : top).transition('top', { duration: LINK_FLOW_MS - 200, easing: 'linear' }));
            return parts;
          }))
          // One packet per send: a route merges same-way sends, each still moves on its own.
          .children(slim?[]:remoteRoutes.flatMap(({ route, hop }) => {
            if(coveredComputerPair(hop.from,hop.to))return [];
            const lane = laneOf(hop.from, hop.to), from = rowIndex(hop.from), to = rowIndex(hop.to);
            if (!lane || from < 0 || to < 0) return [];
            return (route.packets?.length ? route.packets : [{ id: route.id, phase: route.phase }]).map(packet => {
              const y = packet.phase === 'start' && motion ? rowY(from) : rowY(to);
              const other = y === rowY(from) ? rowY(to) : rowY(from);
              // On the pipe itself: as wide as the line, and inside it at the lower end.
              return div().id(`sf-link-send-${packet.id}`).absolute().right(laneRight(lane.slot)).top(y > other ? y - SEND_PULSE + 1 : y).w(1).h(SEND_PULSE).bg(lane.link.name ? groupColor(lane.link.name) : lane.colors.packet)
                .opacity(packet.phase === 'arrived' ? 0.4 : 1)
                .when(motion, el => el.transition('top', { duration: packet.travelMs ?? 1600, easing: 'linear' }));
            });
          })))
        .when(Boolean(runnerView),e=>e.child(runnerView))
        .when(!slim && Boolean(repoFlowView),e=>e.child(v_flex().id('sf-repo-flow').flex_none().pl(7).pr(gutter).pb(6).child(repoFlowView)
          .on_size_change((size,cx)=>{const h=size.height/(settings().zoom||1);if(Math.abs((this.repoFlowBlockHeight??0)-h)>0.5){this.repoFlowBlockHeight=h;this.invalidateSidebar?this.invalidateSidebar():cx.notify();}})))
        .child(section(`${discoveryOnly?selectedComputer.slice(10):this.computerLabel(selectedMachine)} · ${w.spaces}`)
          .on_size_change((size,cx)=>{const h=size.height/(settings().zoom||1);if(Math.abs((this.spaceSectionHeight??0)-h)>0.5){this.spaceSectionHeight=h;this.invalidateSidebar?this.invalidateSidebar():cx.notify();}})).child(workspaceTree)
        .when(workspaceList.length===0,e=>e.child(v_flex().id('sf-empty-workspaces').px(12).pb(12).gap(5)
          .child(div().text_size(11).text_color(t.muted).child(this.lang()==='ko'?(discoveryOnly?'등록 안 됨, 워크스페이스 없음':'워크스페이스 없음'):(discoveryOnly?'Unregistered, no workspaces':'No workspaces')))
          .when(discoveryOnly,row=>row.child(div().text_size(10).text_color(t.dim).child(this.lang()==='ko'?'설정 → Machines에서 SSH 컴퓨터를 등록하세요.':'Register an SSH computer in Settings → Machines.')))))
        )
      .when(!slim && unplacedAsks.length>0, e=>e.child(askSection({asks:unplacedAsks,askErrors:this.askErrors},t,this.lang(),terminal=>{const p=panes().find(x=>x.terminal===terminal);return p?title(p):(terminal||'');})))
      // Footer session-reports and alerts sections removed (2026-12-07): per-space cards & inbox popovers carry alerts.
      .when(!slim && routes.length>0,e=>e.child(v_flex().id('sf-transient-flows').flex_none().px(10).py(6).gap(3).bg(t.surface).border_t(1).border_color(t.border)
        .children(routes.slice(0,2).map(flow=>h_flex().id(`sf-transfer-${flow.id}`).gap(5).items_center().text_size(10)
          .tooltip(`${label(flow.source)} → ${label(flow.target)} · ${this.lang()==='ko'?'전송 이벤트 · 읽음 확인 아님':'Send event, not a read receipt'}`)
          .child(div().flex_none().text_color(palette[flow.lane%palette.length]).font_bold().child(flow.phase==='arrived'?'✓':'→'))
          .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(`${label(flow.source)} → ${label(flow.target)}`))
          .when(Boolean(crossMachine(flow,machineOf)),row=>row.child(div().flex_none().px(4).rounded(3).border(1).border_color(palette[flow.lane%palette.length]).text_size(9).text_color(palette[flow.lane%palette.length])
            .child(`⇄ ${this.computerLabel(crossMachine(flow,machineOf).far)}`)))
          .when(flow.count>1,row=>row.child(div().text_color(palette[flow.lane%palette.length]).child(`×${flow.count}`)))))
        .when(routes.length>2,row=>row.child(div().text_size(9).text_color(t.muted).child(this.lang()==='ko'?`+${routes.length-2}개 경로 전송 중`:`+${routes.length-2} active routes`)))
        .when((this.skippedFlows||0)>0,row=>row.child(div().id('sf-transfer-skipped').text_size(9).text_color(t.muted)
          .child(this.lang()==='ko'?`밀린 전송 ${this.skippedFlows}건은 효과 없이 건너뜀`:`${this.skippedFlows} queued sends skipped`)))))
      .when(!slim && this.sidebarNotices.length>0,e=>e.child(v_flex().id('sf-sidebar-notices').flex_none().px(10).py(6).gap(3).border_t(1).border_color(t.border)
        .children(this.sidebarNotices.map(item=>div().id(`sf-notice-${item.id}`).text_size(10).truncate()
          .when(Boolean(item.tooltip),row=>row.tooltip(item.tooltip))
          .text_color(item.tone==='blocked'?t.blocked:item.tone==='working'?t.working:t.muted).child(item.text)))))
      .child(h_flex().h(38).flex_none().px(7).items_center()
        .child(this.button('sf-settings',w.settings,()=>run('app.settings'),t))
        .child(div().flex_1())
        .when(!discoveryOnly,e=>e.child(this.button('sf-new-space','+ Space',()=>this.newWorkspace(selectedMachine),t))));
  }
}
