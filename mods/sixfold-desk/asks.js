import { div, View } from 'gpui-kit';
import { h_flex, v_flex, InputState, Input } from 'gpui-base';
import { exec, writeTextFile, appHome, shared, setShared, openOverlay, closeOverlay, props, panes, spaces, focused, run } from 'herdr';
import { KIND_WORDS, ASK_WORDS, SUMMARY_KEY, bridgeFrom, parseAsks, questionsOf, actionsOf, choose, complete, actionRequest, requestPath, acceptedReceipt, receiptError, detailOf, copyableTextOf, selectionOf,
  askSummary, summaryFor, groupAsks, cardsFor, queueFor, pageAfter, spaceAsks, spaceAskLayout, clampPage, reconcile, popupHeight, errorText, guidanceText, formatElapsed, autoPopupTarget, prunedOpened } from './ask-model.js';

import {subscribeJsonFile,readJsonSnapshot} from './panel-io.js';

const ROOT = '/data/sixfold';
let sequence = 0;

// Retained GPUI InputState owner for the ask popup, following panel-retained.js:
// InputState handles are created ONLY inside AskInputHost.init()/update() — never in
// render() or click handlers — and keyed by (cardId, revision, fieldKey).
const askInputRegistry = globalThis.__sixfoldAskInputs ??= new Map();
let askInputControllerSeq = 0;
const inputAlive = input => { if (!input) return false; try { input.value(); return true; } catch { return false; } };
const getInputStateApi = () => (typeof InputState !== 'undefined' ? InputState : null);
const getInputElApi = () => (typeof Input !== 'undefined' ? Input : null);

function desiredFieldsFor(card, lang) {
  if (!card) return [];
  const more = ASK_WORDS[lang] ?? ASK_WORDS.en;
  const fields = [];
  if (card.allowCustom) {
    for (const q of questionsOf(card)) {
      fields.push({ fieldKey: `custom:${q.id}`, placeholder: more.customPlaceholder });
    }
  }
  if (card.canReply && actionsOf(card).some(a => a.requiresText)) {
    fields.push({ fieldKey: 'reply', placeholder: more.replyPlaceholder });
  }
  if (card.answerable && actionsOf(card).some(a => a.allowsMessage)) {
    fields.push({ fieldKey: 'deny_message', placeholder: more.denyPlaceholder });
  }
  return fields;
}

const AskInputHost = typeof View === 'function' ? class AskInputHost extends View {
  init(p) { this.ctrlKey = p.ctrlKey; askInputRegistry.get(p.ctrlKey)?.adopt(p); }
  update(p) { this.ctrlKey = p.ctrlKey; askInputRegistry.get(p.ctrlKey)?.adopt(p); }
  render() { return div().w(0).h(0); }
} : null;

const scopeOf = card => (card ? JSON.stringify([card.id, card.revision]) : '');

function createAskInputController(view, cx) {
  const ctrlKey = `ask-inputs-${++askInputControllerSeq}-${Date.now().toString(36)}`;
  const ctrl = {
    ctrlKey,
    disposed: false,
    generation: 0,
    rev: 0,
    scope: '',
    repairing: false,
    repairScope: '',
    repairAttempts: 0,
    handles: new Map(),
    values: Object.create(null),
    stale: new Set(),
    host: null,
    adopt(p) {
      if (ctrl.disposed) return;
      const scope = p.scope || '';
      const specs = Array.isArray(p.fields) ? p.fields : [];
      if (scope !== ctrl.scope) {
        ctrl.generation++;
        ctrl.scope = scope;
        ctrl.repairScope = scope;
        ctrl.repairAttempts = 0;
        for (const h of ctrl.handles.values()) { try { h?.release?.(); } catch {} }
        ctrl.handles.clear();
        ctrl.values = Object.create(null);
        ctrl.stale.clear();
      }
      const wanted = new Set(specs.map(s => s.fieldKey));
      for (const [fk, h] of [...ctrl.handles]) {
        if (!wanted.has(fk)) {
          ctrl.handles.delete(fk);
          delete ctrl.values[fk];
          ctrl.stale.delete(fk);
          try { h?.release?.(); } catch {}
        }
      }
      const inputApi = getInputStateApi();
      if (typeof inputApi?.new !== 'function') return;
      const gen = ctrl.generation;
      for (const spec of specs) {
        const existing = ctrl.handles.get(spec.fieldKey);
        if (existing && inputAlive(existing)) continue;
        const initial = typeof ctrl.values[spec.fieldKey] === 'string' ? ctrl.values[spec.fieldKey] : '';
        try {
          const handle = inputApi.new({ placeholder: spec.placeholder, value: initial });
          handle.on('change', () => {
            if (ctrl.disposed || ctrl.generation !== gen || !inputAlive(handle)) return;
            ctrl.values[spec.fieldKey] = handle.value();
            cx.notify();
          });
          if (existing) { try { existing.release?.(); } catch {} }
          ctrl.handles.set(spec.fieldKey, handle);
          ctrl.stale.delete(spec.fieldKey);
        } catch {
          ctrl.stale.add(spec.fieldKey);
        }
      }
      if (ctrl.stale.size === 0) ctrl.repairAttempts = 0;
    },
    sync(card, lang) {
      if (ctrl.disposed || !ctrl.host || typeof ctrl.host.set_props !== 'function') return;
      const scope = scopeOf(card);
      const fields = desiredFieldsFor(card, lang);
      const needsRepair = ctrl.stale.size > 0 || scope !== ctrl.scope
        || fields.some(f => !inputAlive(ctrl.handles.get(f.fieldKey)));
      if (!needsRepair) return;
      try {
        ctrl.host.set_props({ ctrlKey, scope, fields, rev: ++ctrl.rev });
      } catch { /* Popup closing or retired host; ignored safely. */ }
    },
    scheduleRepair(card, lang) {
      if (ctrl.disposed || ctrl.repairing || !card || !ctrl.host || typeof ctrl.host.set_props !== 'function') return;
      if (typeof cx?.spawn !== 'function') return;
      const targetScope = scopeOf(card);
      if (ctrl.repairScope !== targetScope) {
        ctrl.repairScope = targetScope;
        ctrl.repairAttempts = 0;
      }
      if (ctrl.repairAttempts >= 3) return;
      ctrl.repairing = true;
      ctrl.repairAttempts++;
      const gen = ctrl.generation;
      cx.spawn(async ctx => {
        try {
          await Promise.resolve();
          if (ctrl.disposed || ctrl.generation !== gen) return;
          const liveCards = view.asks ?? [];
          const liveCard = liveCards[clampPage(view.askPage ?? 0, liveCards.length)] ?? null;
          if (!liveCard || scopeOf(liveCard) !== targetScope) return;
          ctrl.sync(liveCard, lang);
          (ctx ?? cx).notify();
        } finally {
          ctrl.repairing = false;
        }
      });
    },
    element(fieldKey, card, lang = 'ko') {
      if (ctrl.disposed || !card) return null;
      const expected = scopeOf(card);
      if (ctrl.scope !== expected) {
        ctrl.scheduleRepair(card, lang);
        return null;
      }
      const handle = ctrl.handles.get(fieldKey);
      const elApi = getInputElApi();
      if (handle && inputAlive(handle) && typeof elApi?.new === 'function') {
        try { return elApi.new(handle); } catch {}
      }
      ctrl.stale.add(fieldKey);
      ctrl.scheduleRepair(card, lang);
      return null;
    },
    snapshot(fieldKey, card) {
      if (ctrl.disposed || !card || ctrl.scope !== scopeOf(card)) return '';
      const handle = ctrl.handles.get(fieldKey);
      if (handle && inputAlive(handle)) {
        const val = handle.value();
        ctrl.values[fieldKey] = val;
        return typeof val === 'string' ? val : '';
      }
      return typeof ctrl.values[fieldKey] === 'string' ? ctrl.values[fieldKey] : '';
    },
    dispose() {
      if (ctrl.disposed) return;
      ctrl.disposed = true;
      ctrl.generation++;
      ctrl.repairing = false;
      for (const h of ctrl.handles.values()) { try { h?.release?.(); } catch {} }
      ctrl.handles.clear();
      ctrl.values = Object.create(null);
      ctrl.stale.clear();
      askInputRegistry.delete(ctrlKey);
    },
  };
  askInputRegistry.set(ctrlKey, ctrl);
  if (AskInputHost && typeof cx?.new === 'function') {
    try { ctrl.host = cx.new(AskInputHost, { ctrlKey, scope: '', fields: [], rev: 0 }); } catch { ctrl.host = null; }
  }
  return ctrl;
}

const REFRESH_STUCK_MS=20000;
// Space tabs share these cards; their placement does not change automatic popups.
export function watchAsks(view, cx) {
  view.stopAsks?.();
  view.asks = null; view.askChoices = Object.create(null); view.askBusy = Object.create(null); view.askErrors = Object.create(null); view.askBridge = null;
  const directory=`${appHome()}${ROOT}`,inputs=[['bridge',bridgeFrom],['cards',parseAsks]];
  const cached=new Map(),seen=new Set(),subscriptions=[];
  let stopped=false,active=true,previous,pendingNotify=false,loading=null,loadingAt=0,version=0;
  const apply=()=>{
    if(stopped||seen.size!==inputs.length)return;
    const bridge=cached.get('bridge')??null,cards=bridge?(cached.get('cards')?.cards??null):null;
    const signature=JSON.stringify([bridge,cards]);
    if(signature!==previous){
      previous=signature;view.askBridge=bridge;
      const live=new Set((cards??[]).map(card=>`${card.id}:${card.revision}`));
      for(const old of view.asks??[])if(!live.has(`${old.id}:${old.revision}`)){
        delete view.askChoices[old.id];delete view.askErrors[old.id];
      }
      view.asks=cards;pendingNotify=true;
      publishSummary(cards);
      popupElsewhere(cards,view.askNameOf);
    }
    if(pendingNotify&&active&&view.sidebarVisible!==false){pendingNotify=false;cx.notify();}
  };
  const accept=(key,parse,snapshot)=>{
    if(stopped)return;
    seen.add(key);version++;
    if(snapshot.status==='missing')cached.set(key,null);
    else if(snapshot.status==='ready'&&Object.hasOwn(snapshot,'value')){
      const value=parse(snapshot.value);
      if(value!==null)cached.set(key,value);
    }
    // Invalid or failed reads keep the last valid display. Only a confirmed
    // missing bridge disables actions; sendAction rechecks its current bytes.
    apply();
  };
  for(const [key,parse] of inputs)subscriptions.push(subscribeJsonFile(cx,`${directory}/${key==='cards'?'cards':'bridge'}.json`,snapshot=>accept(key,parse,snapshot)));
  const refresh=(context=cx)=>{
    apply();if(stopped)return loading;
    // A read whose owner went away never settles. Past the bound it is given up
    // (the version check drops its late answer), so one lost read cannot hold
    // back every later refresh.
    if(loading){if(Date.now()-loadingAt<REFRESH_STUCK_MS)return loading;version++;loading=null;}
    const observed=version;loadingAt=Date.now();
    const mine=loading=(context??cx).spawn(async()=>{
      try{
        const values=await Promise.all(inputs.map(([key])=>readJsonSnapshot(`${directory}/${key}.json`).catch(()=>({status:'invalid'}))));
        if(stopped||version!==observed)return;
        // Commit both refreshed inputs together, rather than briefly mixing
        // the newly configured command with the previous cards envelope.
        for(let i=0;i<inputs.length;i++){
          const [key,parse]=inputs[i],snapshot=values[i];seen.add(key);
          if(snapshot.status==='missing')cached.set(key,null);
          else if(snapshot.status==='ready'&&Object.hasOwn(snapshot,'value')){
            const value=parse(snapshot.value);if(value!==null)cached.set(key,value);
          }
        }
        version++;apply();
      }finally{if(loading===mine)loading=null;}
    });return mine;
  };
  const stop=()=>{if(stopped)return;stopped=true;for(const release of subscriptions.splice(0))release();};
  view.stopAsks=stop;view.refreshAsks=refresh;
  // The owner's bounded health timer calls this: each input is compared with
  // the file on disk, so a change whose notification or read was lost still
  // reaches the cards instead of leaving answered ones on screen.
  view.verifyAsks=(context=cx)=>{if(stopped)return;for(const release of subscriptions)release.verify?.(context??cx);};
  view.setAsksActive=value=>{active=value!==false;apply();};
  return stop;
}
// A card from another space opens its pane's popup right away instead of
// waiting in the sidebar list. The shown keys live in shared state so every
// sidebar copy agrees and a closed popup stays closed.
const OPENED_KEY = 'sixfold.asks.autoOpened';
function spaceOfTerminal(terminal) {
  const pane = panes().find(p => p.terminal === terminal);
  return pane ? spaces().find(space => space.tabs.some(tab => tab.id === pane.tab))?.id ?? null : null;
}
function popupElsewhere(cards, nameOf) {
  try {
    const opened = prunedOpened(shared(OPENED_KEY), cards);
    const target = autoPopupTarget(cards, opened, spaceOfTerminal, focused()?.space);
    if (!target) {
      if (JSON.stringify(opened) !== JSON.stringify(shared(OPENED_KEY) ?? [])) setShared(OPENED_KEY, opened);
      return;
    }
    setShared(OPENED_KEY, [...new Set([...opened, ...target.keys])]);
    openAskPopup(target.terminal, nameOf?.(target.terminal) ?? target.terminal, target.cards);
  } catch { /* Display-only; the sidebar list still holds every card. */ }
}

// Pane headers and the popup are other copies of this mod: they learn about
// cards only through this summary (counts per terminal and a version), never
// through the sidebar's objects. An unchanged summary is not rewritten.
function publishSummary(cards) {
  try {
    const next = askSummary(cards);
    if (JSON.stringify(shared(SUMMARY_KEY) ?? null) !== JSON.stringify(next)) setShared(SUMMARY_KEY, next);
  } catch { /* Display-only signal; the cards file stays authoritative. */ }
}
// Every read here goes through the same typed reader (and size bound) as the
// sidebar watcher, so a card the sidebar shows is never too big to open.
const snapshot = name => readJsonSnapshot(`${appHome()}${ROOT}/${name}.json`).catch(() => ({status: 'invalid'}));
const valueOf = snap => snap?.status === 'ready' && Object.hasOwn(snap, 'value') ? snap.value : null;
class ActionError extends Error { constructor(code) { super(code); this.code = code; } }
// Error codes, not messages: command output never reaches the card.
export function sendAction(view, card, action, cx, extra = null) {
  const bridge = view.askBridge;
  if (!bridge || view.askBusy[card.id]) return;
  const gen = view.askPopupGen ?? 0;
  // Build and validate the immutable request payload synchronously from click-time snapshots
  // before entering async spawn, so released GPUI input handles are never read asynchronously.
  const id = `${Date.now().toString(36)}-${(++sequence).toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  let request;
  try {
    request = actionRequest(card, action, view.askChoices[card.id], id, new Date().toISOString(), extra);
  } catch {
    view.askErrors[card.id] = 'incomplete';
    cx.notify();
    return;
  }
  view.askBusy[card.id] = true; delete view.askErrors[card.id]; cx.notify();
  cx.spawn(async cx => {
    try {
      const current = bridgeFrom(valueOf(await snapshot('bridge')));
      if (view.askPopupDisposed || (view.askPopupGen ?? 0) !== gen) return;
      if (JSON.stringify(current) !== JSON.stringify(bridge)) throw new ActionError('changed');
      // The bridge validates the revision too; this only avoids sending an
      // answer to a card that is already gone or was revised on disk.
      const live = parseAsks(valueOf(await snapshot('cards')));
      if (view.askPopupDisposed || (view.askPopupGen ?? 0) !== gen) return;
      if (!live?.cards.some(item => item.id === card.id && item.revision === card.revision
        && (item.terminal ?? null) === (card.terminal ?? null))) throw new ActionError('stale');
      const path = requestPath(appHome(), id);
      await writeTextFile(path, JSON.stringify(request), null);
      const result = await exec(bridge.python, [bridge.script, ...bridge.args, path]);
      if (view.askPopupDisposed || (view.askPopupGen ?? 0) !== gen) return;
      if (result.code !== 0 || !acceptedReceipt(result.stdout, id)) {
        throw new ActionError(receiptError(result.stdout, id) ?? 'failed');
      }
      const prevCards = view.asks ?? [];
      const prevPage = clampPage(view.askPage ?? 0, prevCards.length);
      const prevActive = prevCards[prevPage] ?? null;
      const nextCards = prevCards.filter(item => item.id !== card.id || item.revision !== card.revision);
      if (view.askCustomMode && !nextCards.some(item => item.id === card.id)) delete view.askCustomMode[card.id];
      view.askSent?.add(card.id);
      const stillOnSent = !prevActive || (prevActive.id === card.id && prevActive.revision === card.revision);
      const nextPage = stillOnSent ? 0 : pageAfter(prevCards, prevPage, nextCards);
      view.asks = nextCards;
      view.askPage = clampPage(nextPage, nextCards.length);
      view.askInputs?.sync(nextCards[view.askPage] ?? null, view.askPopupLang ?? 'ko');
    } catch (error) {
      if (!view.askPopupDisposed && (view.askPopupGen ?? 0) === gen) {
        view.askErrors[card.id] = error instanceof ActionError ? error.code : 'failed';
      }
    } finally {
      if (!view.askPopupDisposed) {
        delete view.askBusy[card.id];
        cx.notify();
        view.refreshAsks?.(cx);
      }
    }
  });
}
// Asks the configured bridge to reopen a parked session. The request names only the producer's
// opaque `reopen_id`; whether and how the session comes back is the producer's decision.
// `view.reopenBusy` holds one flag per id while a request runs; `view.reopenErrors` the last code.
const REOPEN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/;
export function sendReopenAction(view, reopenId, cx, bridge = view.askBridge) {
  if (typeof reopenId !== 'string' || !REOPEN_ID.test(reopenId) || !bridge) return false;
  view.reopenBusy ??= {}; view.reopenErrors ??= {};
  if (view.reopenBusy[reopenId]) return false;
  const id = `${Date.now().toString(36)}-${(++sequence).toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  const request = { schema: 1, id, action: 'reopen', reopenId, createdAt: new Date().toISOString() };
  view.reopenBusy[reopenId] = true; delete view.reopenErrors[reopenId]; cx.notify();
  cx.spawn(async cx => {
    try {
      const current = bridgeFrom(valueOf(await snapshot('bridge')));
      if (JSON.stringify(current) !== JSON.stringify(bridge)) throw new ActionError('changed');
      const path = requestPath(appHome(), id);
      await writeTextFile(path, JSON.stringify(request), null);
      const result = await exec(bridge.python, [bridge.script, ...bridge.args, path]);
      if (result.code !== 0 || !acceptedReceipt(result.stdout, id)) {
        throw new ActionError(receiptError(result.stdout, id) ?? 'failed');
      }
    } catch (error) {
      view.reopenErrors[reopenId] = error instanceof ActionError ? error.code : 'failed';
    } finally {
      delete view.reopenBusy[reopenId];
      cx.notify();
    }
  });
  return true;
}
const stop = el => el.on_mouse_down('left', (_e, cx) => cx.stop_propagation()).on_mouse_up('left', (_e, cx) => cx.stop_propagation());
function button(id, text, color, t, action, enabled = true) {
  return stop(div().id(id).px(10).py(4).rounded(4).border(1).border_color(enabled ? color : t.border)
    .text_size(11).text_color(enabled ? color : t.dim).cursor_pointer()
    .on_click((_e, cx) => { cx.stop_propagation(); if (enabled) action(cx); }).child(text));
}
const kindLabel = (lang, kind) => (KIND_WORDS[lang] ?? KIND_WORDS.en)[kind] ?? kind;
export const hasAsks = view => Array.isArray(view.asks) && view.asks.length > 0;

// Opens one pane's cards in a popup at the pointer, or with `queue` {terminals, names}
// every card of those panes, oldest first (a space tab). Only a click opens it:
// nothing here moves pane focus, and closing it answers nothing.
export function openAskPopup(terminal, name, cards, queue = null) {
  const own = {role: 'ask', terminal: terminal ?? null, name: name ?? ''};
  if (queue && Array.isArray(queue.terminals)) {
    own.terminals = queue.terminals.map(t => t ?? null);
    own.names = Object.fromEntries(Object.entries(queue.names ?? {}).filter(([, v]) => typeof v === 'string'));
  }
  return openOverlay({mod: 'sixfold-desk', kind: 'popup', width: 580, height: popupHeight(cards?.[0]), props: own});
}
// Only on the person's click: select the pane's tab, then the pane. Returns false when the pane is gone.
export function goToPane(terminal) {
  const pane = terminal ? panes().find(p => p.terminal === terminal) : null;
  if (!pane) return false;
  if (pane.tab) run('tab.select', {id: pane.tab});
  run('pane.focus', {pane: pane.pane});
  return true;
}

// The pane header's decision button: clearly coloured, with the kind and count.
export function paneAskButton(p, t, lang, name) {
  const pane = summaryFor(shared(SUMMARY_KEY), p.terminal);
  if (!pane) return null;
  const label = `${kindLabel(lang, pane.kind)}${pane.n > 1 ? ` ${pane.n}` : ''}`;
  return stop(h_flex().id(`sf-pane-ask-${p.pane}`).flex_none().h(22).px(9).rounded(4).bg(t.blocked).text_color(t.background)
    .text_size(11).font_bold().items_center().cursor_pointer()
    .tooltip(lang === 'ko' ? '이 페인의 확인 요청 열기' : 'Open this pane\'s requests')
    .on_click((_e, cx) => { cx.stop_propagation(); openAskPopup(p.terminal, name, null); })
    .child(`▲ ${label}`));
}

// Sidebar: a compact per-pane summary only. Each row opens that pane's popup,
// so every card stays reachable even when its pane is not on screen.
const GROUP_ROWS = 6;
export function askSection(view, t, lang, nameOf) {
  const words = KIND_WORDS[lang] ?? KIND_WORDS.en, more = ASK_WORDS[lang] ?? ASK_WORDS.en;
  const groups = groupAsks(view.asks), total = (view.asks ?? []).length;
  return v_flex().id('sf-asks').flex_none().px(10).py(7).gap(4).bg(t.surface).border_t(1).border_color(t.border)
    .child(h_flex().gap(5).items_center().child(div().flex_1().text_size(10).font_bold().text_color(t.muted).child(words.title))
      .child(div().text_size(10).text_color(t.blocked).child(String(total))))
    // Every group is listed in a bounded area that scrolls (about six rows
    // tall), so the sidebar stays small and no group is ever out of reach.
    .child(v_flex().id('sf-ask-groups').gap(4).max_h(GROUP_ROWS * 30).overflow_y_scrollbar().children(groups.map((group, gi) => {
      const first = group.cards[0], name = group.terminal ? nameOf(group.terminal) : more.unassigned;
      const failed = group.cards.some(card => view.askErrors?.[card.id]);
      const badge = first.presentation?.badge || kindLabel(lang, first.kind);
      return stop(h_flex().id(`sf-ask-group-${gi}`).flex_none().gap(5).items_center().px(6).py(3).rounded(4).bg(t.chrome).border(1)
        .border_color(failed ? t.blocked : t.border).cursor_pointer()
        .tooltip(group.cards.map(card => `${card.presentation?.badge || kindLabel(lang, card.kind)} · ${card.presentation?.headline || card.title}${card.answerable === false ? ` (${more.paneOnly})` : ''}`).join('\n'))
        .on_click((_e, cx) => { cx.stop_propagation(); openAskPopup(group.terminal, name, group.cards); })
        .child(div().flex_none().px(4).rounded(3).bg(t.blocked).text_color(t.background).text_size(9).child(badge))
        .child(div().flex_none().max_w(110).truncate().text_size(10).text_color(t.foreground).child(name))
        .child(div().flex_1().min_w(0).truncate().text_size(10).text_color(t.dim).child(first.presentation?.headline || first.title))
        .when(group.cards.length > 1, e => e.child(div().flex_none().text_size(10).text_color(t.blocked).child(more.count(group.cards.length)))));
    })))
    .when(groups.length > GROUP_ROWS, e => e.child(div().text_size(9).text_color(t.muted).child(more.more(groups.length))));
}

// Mount beside a measured space card in a parent that contains its right
// gutter. Feed IDs are comparison keys only. onOpen receives display metadata;
// the caller resolves a verified target and opens the existing response UI.
// No click, dismissal or disappearance here sends a response.
export function spaceAskView(requests, space, t, lang, {bounds, onOpen, panes = 1} = {}) {
  const cards = spaceAsks(requests, space), layout = spaceAskLayout(bounds);
  if (!cards.length || !layout) return null;
  const ko = lang === 'ko', canOpen = typeof onOpen === 'function';
  const label = ko ? '확인 대기' : 'Waiting';
  const kind = cards[0].kind && cards.every(card => card.kind === cards[0].kind) ? kindLabel(lang, cards[0].kind) : (ko ? '요청' : 'Ask');
  const preview = cards.slice(0, 8).map(card => (card.title || kindLabel(lang, card.kind) || label) + (card.answerable === false ? (ko ? ' · 페인에서' : ' · in pane') : ''));
  if (cards.length > 8) preview.push(ko ? `외 ${cards.length - 8}건` : `+${cards.length - 8} more`);
  if (panes > 1) preview.push(ko ? `${panes}개 페인 · 오래된 요청부터 하나씩` : `${panes} panes · oldest request first, one at a time`);
  const inPane = cards.filter(card => card.answerable === false).length;
  if (inPane) preview.push(ko ? `${inPane}건은 페인에서 직접 답하기` : `${inPane} to answer in the pane`);
  let tab = stop(v_flex().id(`sf-space-ask-${space}`).absolute().left(layout.left).top(layout.top)
    .w(layout.width).h(layout.height).overflow_hidden().items_center().justify_center().gap(5)
    .px(2).border(1).border_l(3).border_color(t.blocked).rounded(5).bg(t.chrome).text_color(t.blocked)
    .tooltip(`${label} · ${cards.length}\n${preview.join('\n')}`)
    .child(div().flex_none().text_size(12).font_bold().child('◆'))
    .child(div().flex_none().max_w(37).truncate().text_size(9).font_bold().child(kind))
    .child(div().flex_none().text_size(10).font_bold().child(ko ? '확인' : 'Wait'))
    .when(ko, el => el.child(div().flex_none().text_size(10).font_bold().child('대기')))
    .child(div().flex_none().text_size(11).font_bold().child(String(cards.length))))
    .on_click((_event, cx) => { cx.stop_propagation(); if (canOpen) onOpen(cards, cx); });
  if (canOpen) tab = tab.cursor_pointer();
  return tab;
}

function customAnswersSnapshot(view, card) {
  const modes = view.askCustomMode?.[card.id];
  if (!modes || !card.allowCustom) return null;
  const out = {};
  for (const q of questionsOf(card)) {
    if (modes[q.id]) {
      out[q.id] = view.askInputs?.snapshot(`custom:${q.id}`, card) ?? '';
    }
  }
  return Object.keys(out).length ? out : null;
}

// The popup copy reads the neutral files itself (no subscription of its own);
// the sidebar's summary version tells it when to read again.
function loadPopup(view, cx, lang = 'ko') {
  if (view.askPopupDisposed) return;
  if (view.askLoading) { view.askReload = true; return; }
  const terminal = props()?.terminal ?? null, terminals = Array.isArray(props()?.terminals) ? props().terminals : null;
  const gen = view.askPopupGen ?? 0;
  view.askLoading = true;
  cx.spawn(async cx => {
    try {
      do {
        view.askReload = false;
        // Recorded first, so a failed read is retried on the next summary
        // change or explicit retry, never by every render.
        view.askLoadedV = shared(SUMMARY_KEY)?.v ?? '';
        const [b, c] = await Promise.all([snapshot('bridge'), snapshot('cards')]);
        if (view.askPopupDisposed || (view.askPopupGen ?? 0) !== gen) return;
        const bridge = b.status === 'ready' ? bridgeFrom(valueOf(b)) : null;
        const parsed = bridge && c.status === 'ready' ? parseAsks(valueOf(c)) : null;
        // Only a missing bridge file hides cards. Unreadable, oversized or
        // half-written bridge or cards files are a failed read: keep the last
        // valid display and offer a retry.
        if (![b, c].every(x => x.status === 'missing' || x.status === 'ready') || (b.status === 'ready' && !bridge)
          || (bridge && c.status === 'ready' && parsed === null)) { view.askLoadFailed = true; continue; }
        const next = bridge ? (terminals ? queueFor(parsed?.cards, terminals) : cardsFor(parsed?.cards, terminal)) : [];
        // A card that vanished after a send we could not confirm is not an
        // expiry: keep saying the outcome is unconfirmed.
        const unconfirmed = Object.keys(view.askErrors).filter(id => !next.some(card => card.id === id));
        for (const id of unconfirmed) view.askUnconfirmed.push((view.asks ?? []).find(card => card.id === id)?.title ?? id);
        const result = reconcile(view.asks, next, view.askChoices, new Set([...view.askSent, ...unconfirmed]));
        // Sticky until the person chooses again: a later re-read must not hide it.
        view.askChoices = result.choices; view.askRevised = Boolean(view.askRevised) || (view.asks !== null && result.revised);
        view.askExpired = (view.askExpired ?? 0) + (view.asks !== null ? result.expired : 0);
        for (const id of Object.keys(view.askErrors)) if (!next.some(card => card.id === id)) delete view.askErrors[id];
        for (const id of Object.keys(view.askCustomMode ?? {})) {
          const prev = (view.asks ?? []).find(x => x.id === id);
          const cur = next.find(x => x.id === id);
          if (!cur || (prev && prev.revision !== cur.revision)) delete view.askCustomMode[id];
        }
        // The card on screen stays while it is open; once it is gone the oldest one shows.
        view.askPage = view.asks === null ? 0 : pageAfter(view.asks, view.askPage, next);
        view.asks = next; view.askBridge = bridge; view.askLoadFailed = false;
        view.askPage = clampPage(view.askPage, next.length);
        const active = next[view.askPage] ?? null;
        view.askInputs?.sync(active, lang);
      } while (view.askReload && !view.askPopupDisposed);
    } finally {
      view.askLoading = false;
      if (!view.askPopupDisposed) cx.notify();
    }
  });
}

export function disposeAskPopup(view) {
  if (!view) return;
  view.askPopupDisposed = true;
  view.askPopupGen = (view.askPopupGen ?? 0) + 1;
  view.askCopiedKey = null;
  view.askInputs?.dispose();
  view.askInputs = null;
}

export function initAskPopup(view, cx, lang = 'ko') {
  if (view.askPopupReady) return;
  view.askPopupReady = true; view.askPopupDisposed = false; view.askPopupGen = 1; view.askPopupLang = lang;
  view.asks = null; view.askChoices = Object.create(null); view.askCustomMode = Object.create(null);
  view.askBusy = Object.create(null); view.askErrors = Object.create(null);
  view.askSent = new Set(); view.askUnconfirmed = []; view.askPage = 0; view.askExpired = 0;
  view.askInputs = createAskInputController(view, cx);
  view.refreshAsks = context => loadPopup(view, context ?? cx, lang);
  view.disposeAskPopup = () => disposeAskPopup(view);
  loadPopup(view, cx, lang);
}

export function askPopup(view, t, lang, cx) {
  view.askPopupLang = lang;
  if (!view.askPopupReady) {
    initAskPopup(view, cx, lang);
  } else if ((shared(SUMMARY_KEY)?.v ?? '') !== view.askLoadedV && !view.askLoading) {
    loadPopup(view, cx, lang);
  }
  const words = KIND_WORDS[lang] ?? KIND_WORDS.en, more = ASK_WORDS[lang] ?? ASK_WORDS.en;
  const cards = view.asks ?? [], page = clampPage(view.askPage, cards.length), card = cards[page] ?? null;
  const names = props()?.names ?? {}, queued = Array.isArray(props()?.terminals);
  const paneName = card && queued ? (names[card.terminal ?? ''] || card.terminal || more.unassigned) : null;
  const name = [props()?.name || props()?.terminal || more.unassigned, paneName].filter(Boolean).join(' · '), overlay = props()?.overlay;
  const close = () => { disposeAskPopup(view); if (overlay) closeOverlay(overlay); };
  const switchPage = (nextPage, context) => {
    view.askPage = nextPage;
    view.askInputs?.sync(cards[nextPage] ?? null, lang);
    context.notify();
  };
  const badgeText = card ? (card.presentation?.badge || kindLabel(lang, card.kind)) : '';
  const elapsed = card ? formatElapsed(card.createdAt, lang) : '';
  const copyText = card ? copyableTextOf(card) : '';
  const canCopy = Boolean(card && copyText && typeof cx?.write_to_clipboard === 'function');
  const isCopied = Boolean(card && view.askCopiedKey === scopeOf(card));
  const header = h_flex().gap(8).items_center().px(14).py(10).border_b(1).border_color(t.border)
    .when(Boolean(card), e => e.child(div().flex_none().px(6).py(1).rounded(3).bg(t.blocked).text_color(t.background).text_size(11).font_bold()
      .child(badgeText)))
    .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(name))
    .when(Boolean(elapsed), e => e.child(div().flex_none().text_size(10).text_color(t.dim).child(elapsed)))
    .when(cards.length > 1, e => e.child(h_flex().gap(4).items_center()
      .child(button('sf-ask-prev', '‹', t.foreground, t, c => switchPage(page - 1, c), page > 0))
      .child(div().text_size(11).text_color(t.muted).child(more.queue ? more.queue(page + 1, cards.length) : `${page + 1}/${cards.length}`))
      .child(button('sf-ask-next', '›', t.foreground, t, c => switchPage(page + 1, c), page < cards.length - 1))))
    .when(canCopy, e => e.child(button(`sf-ask-copy-${card.id}`, isCopied ? more.copied : more.copy,
      isCopied ? (t.working ?? t.accent) : t.muted, t, c => {
        try { c.write_to_clipboard(copyText); view.askCopiedKey = scopeOf(card); c.notify(); } catch {}
      })))
    .child(button('sf-ask-close', more.close, t.muted, t, () => close()));
  const notices = v_flex().gap(3).px(14)
    .when(Boolean(view.askRevised), e => e.child(div().text_size(11).text_color(t.blocked).child(more.revised)))
    .when(view.askExpired > 0, e => e.child(div().text_size(11).text_color(t.muted).child(`${more.expired}: ${view.askExpired}`)))
    .children(view.askUnconfirmed.map((title, i) => div().id(`sf-ask-unconfirmed-${i}`).text_size(11).text_color(t.blocked).child(`${more.unconfirmed}: ${title}`)))
    .when(view.askSent.size > 0 && !card, e => e.child(div().text_size(11).text_color(t.done ?? t.accent).child(more.sent)))
    // A failed re-read keeps the last cards on screen but says so, with a retry.
    .when(view.asks !== null && Boolean(view.askLoadFailed), e => e.child(h_flex().gap(8).items_center()
      .child(div().flex_1().min_w(0).text_size(11).text_color(t.blocked).child(more.refreshFailed))
      .child(button('sf-ask-reload', more.retry, t.foreground, t, c => loadPopup(view, c, lang)))));
  let body;
  if (view.asks === null) body = view.askLoadFailed
    ? h_flex().gap(8).items_center().px(14).py(12).child(div().text_size(12).text_color(t.blocked).child(more.loadFailed))
      .child(button('sf-ask-retry', more.retry, t.foreground, t, c => loadPopup(view, c, lang)))
    : div().px(14).py(12).text_size(12).text_color(t.muted).child(more.loading);
  else if (!card) body = div().px(14).py(12).text_size(12).text_color(t.muted).child(more.none);
  else {
    const busy = Boolean(view.askBusy[card.id]), selected = view.askChoices[card.id] ?? {}, questions = questionsOf(card), actions = actionsOf(card);
    const customModes = view.askCustomMode[card.id] ?? {};
    const customSnap = customAnswersSnapshot(view, card);
    const error = view.askErrors[card.id];
    const headline = card.presentation?.headline || card.title;
    const facts = card.presentation?.facts ?? [];
    const hasPane = Boolean(card.terminal && typeof panes === 'function' && panes().some(p => p.terminal === card.terminal));
    const replyAction = actions.find(a => a.requiresText);
    const denyMessageAction = actions.find(a => a.allowsMessage);
    const replySnap = replyAction ? (view.askInputs?.snapshot('reply', card) ?? '') : '';
    const replyBox = replyAction ? view.askInputs?.element('reply', card, lang) : null;
    const denyBox = denyMessageAction ? view.askInputs?.element('deny_message', card, lang) : null;
    const showGuidance = card.answerable === false || card.presentation?.reasonKind === 'approval_wait'
      || (card.kind !== 'question' && !actions.some(a => a.id === 'allow'));
    // overflow_y_scroll, not ..._scrollbar: the popup sizes to its content, and the
    // scrollbar variant collapses this body to zero height there (seen in a real render).
    body = v_flex().id(`sf-ask-body-${card.id}`).flex_1().min_h(0).overflow_y_scroll().gap(10).px(14).py(10)
      .child(div().text_size(14).text_color(t.foreground).font_bold().child(headline))
      .when(facts.length > 0, e => e.child(v_flex().gap(3).px(10).py(7).rounded(4).bg(t.surface).border(1).border_color(t.border)
        .children(facts.map((f, fi) => h_flex().id(`sf-ask-fact-${card.id}-${fi}`).gap(8).items_start()
          .child(div().flex_none().w(68).text_size(11).font_bold().text_color(t.muted).child(f.label))
          .child(div().flex_1().min_w(0).text_size(11).text_color(t.foreground).child(f.value))))))
      // Full approval arguments stay unfolded (never hidden behind a toggle before Allow).
      .when(Boolean(detailOf(card)), e => e.child(div().px(10).py(8).rounded(4).bg(t.surface).border(1).border_color(t.border)
        .text_size(12).text_color(t.foreground).child(detailOf(card))))
      .children(questions.map((q, qi) => {
        const isCustom = Boolean(card.allowCustom && customModes[q.id]);
        const customBox = isCustom ? view.askInputs?.element(`custom:${q.id}`, card, lang) : null;
        return v_flex().gap(4)
          .child(div().text_size(12).text_color(t.muted).child(q.multi ? `${q.title} (${lang === 'ko' ? '여러 개 선택' : 'choose any'})` : q.title))
          .children(q.options.map((option, oi) => {
            const on = !isCustom && selectionOf(selected, q.id).includes(option.id);
            return stop(h_flex().id(`sf-ask-${card.id}-q${qi}-o${oi}`).gap(8).items_start().px(10).py(6).rounded(4).border(1)
              .border_color(on ? t.accent : t.border).bg(on ? t.selected : t.background).cursor_pointer()
              .on_click((_e, c) => {
                c.stop_propagation(); if (busy) return;
                if (view.askCustomMode[card.id]) delete view.askCustomMode[card.id][q.id];
                const choices = choose(view.askChoices[card.id], q, option.id); view.askChoices[card.id] = choices; view.askRevised = false;
                const snap = customAnswersSnapshot(view, card);
                const submit = questions.length === 1 && !q.multi && !snap && complete(card, choices, null) && actions.find(a => a.autoSubmit);
                if (submit) sendAction(view, card, submit.id, c); else c.notify();
              })
              .child(div().flex_none().text_size(12).text_color(on ? t.accent : t.dim).child(q.multi ? (on ? '☑' : '☐') : (on ? '●' : '○')))
              .child(v_flex().flex_1().min_w(0).gap(2)
                .child(div().text_size(12).text_color(busy ? t.dim : t.foreground).child(option.label))
                .when(Boolean(option.description), d => d.child(div().text_size(11).text_color(t.muted).child(option.description)))));
          }))
          .when(card.allowCustom && q.options.length > 0, e => e.child(v_flex().gap(5)
            .child(stop(h_flex().id(`sf-ask-${card.id}-q${qi}-custom`).gap(8).items_center().px(10).py(6).rounded(4).border(1)
              .border_color(isCustom ? t.accent : t.border).bg(isCustom ? t.selected : t.background).cursor_pointer()
              .on_click((_e, c) => {
                c.stop_propagation(); if (busy) return;
                view.askCustomMode[card.id] = { ...(view.askCustomMode[card.id] ?? {}), [q.id]: true };
                if (view.askChoices[card.id]) {
                  const nextChoices = { ...view.askChoices[card.id] };
                  delete nextChoices[q.id];
                  view.askChoices[card.id] = nextChoices;
                }
                view.askRevised = false;
                view.askInputs?.sync(card, lang);
                c.notify();
              })
              .child(div().flex_none().text_size(12).text_color(isCustom ? t.accent : t.dim).child(isCustom ? '●' : '○'))
              .child(div().flex_1().min_w(0).text_size(12).text_color(busy ? t.dim : t.foreground).child(more.customOption))))
            .when(Boolean(isCustom && customBox), box => box.child(stop(div().px(8).py(4).rounded(4).bg(t.background).border(1).border_color(t.accent)
              .child(customBox.w_full().h(30).text_size(12).text_color(t.foreground)))))));
      }))
      .when(Boolean(replyAction && replyBox), e => e.child(v_flex().id(`sf-ask-reply-wrap-${card.id}`).gap(4)
        .child(stop(div().px(8).py(4).rounded(4).bg(t.background).border(1).border_color(t.border)
          .child(replyBox.w_full().h(32).text_size(12).text_color(t.foreground))))))
      .when(Boolean(denyMessageAction && denyBox), e => e.child(v_flex().id(`sf-ask-deny-msg-wrap-${card.id}`).gap(4)
        .child(stop(div().px(8).py(4).rounded(4).bg(t.background).border(1).border_color(t.border)
          .child(denyBox.w_full().h(28).text_size(11).text_color(t.foreground))))))
      .when(showGuidance, e => e.child(v_flex().id(`sf-ask-in-pane-${card.id}`).gap(6).px(10).py(8).rounded(4).border(1).border_color(t.blocked)
        .child(div().text_size(12).text_color(t.blocked).child(guidanceText(lang, card)))
        .when(hasPane, row => row.child(h_flex().child(
          button(`sf-ask-go-${card.id}`, more.goPane, t.working, t, () => { if (goToPane(card.terminal)) close(); }))))))
      .child(h_flex().flex_wrap().gap(6).items_center().pt(2)
        .children(actions.map((action, i) => {
          const enabled = !busy
            && (!action.requiresAnswers || complete(card, selected, customSnap))
            && (!action.requiresText || replySnap.trim().length > 0);
          return button(`sf-ask-${card.id}-action-${i}`, action.label,
            action.primary ? t.working : (action.id === 'dismiss' ? t.muted : t.foreground),
            t, c => {
              const extra = {};
              if (action.requiresAnswers) {
                const snap = customAnswersSnapshot(view, card);
                if (snap) extra.custom = snap;
              }
              if (action.requiresText) extra.text = view.askInputs?.snapshot('reply', card) ?? '';
              if (action.allowsMessage) extra.message = view.askInputs?.snapshot('deny_message', card) ?? '';
              sendAction(view, card, action.id, c, extra);
            }, enabled);
        }))
        .when(hasPane && !showGuidance, e => e.child(button(`sf-ask-go-inline-${card.id}`, more.goPane, t.muted, t, () => { if (goToPane(card.terminal)) close(); })))
        .when(busy, e => e.child(div().text_size(11).text_color(t.muted).child(more.sending))))
      .when(Boolean(error), e => e.child(div().px(10).py(6).rounded(4).border(1).border_color(t.blocked)
        .text_size(11).text_color(t.blocked).child(`${words.failed}: ${errorText(lang, error)}`)));
  }
  return v_flex().id('sf-ask-popup').size_full().bg(t.popover ?? t.chrome).text_color(t.foreground)
    .when(Boolean(view.askInputs?.host), e => e.child(view.askInputs.host))
    .child(header).child(notices).child(body)
    .child(div().px(14).py(8).border_t(1).border_color(t.border).text_size(10).text_color(t.dim).child(more.closeHint));
}
