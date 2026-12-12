export const WORDS = {
  ko: { blocked: '확인 필요', done: '완료', working: '작업 중', idle: '대기', input: '입력 대상', panes: '현재 작업', spaces: '작업 공간', attention: '확인 대기', empty: '확인을 기다리는 작업이 없습니다', noAgents: '에이전트 상태 보고 없음', shell: '터미널', bridge: 'TUI 연결', language: 'EN', next: '다음', zoom: '확대', settings: '설정', files: '파일', review: '변경', noFocus: '터미널을 선택하세요' },
  en: { blocked: 'Needs you', done: 'Done', working: 'Working', idle: 'Idle', input: 'INPUT TARGET', panes: 'CURRENT TAB', spaces: 'SPACES', attention: 'ATTENTION', empty: 'No tasks waiting for you', noAgents: 'No agent status reported', shell: 'Terminal', bridge: 'TUI link', language: '한국어', next: 'Next', zoom: 'Zoom', settings: 'Settings', files: 'Files', review: 'Changes', noFocus: 'Select a terminal' }
};
export function counts(list) {
  const result = { blocked: 0, done: 0, working: 0, idle: 0 };
  for (const item of list) if (item.status in result) result[item.status]++;
  return result;
}
export function attention(list) {
  // Stable source order within each status; no timers or focus-stealing sorting.
  return [...list.filter(a => a.status === 'blocked'), ...list.filter(a => a.status === 'done')];
}
// Sending wakes an idle agent about a second later; wait before calling it done.
export const HANDLED_AFTER_MS = 5000;
// The newest message each agent has dealt with: everything once it is focused,
// or once it sits idle past the wake-up. Working or blocked agents still owe theirs.
export function readThrough(events, agentList, focusedAddress, seen, now) {
  const next = {...seen};
  const completed = new Set(agentList.filter(a => a.status === 'idle' || a.status === 'done').map(a => a.address));
  // A per-target read watermark must not skip over an unconfirmed send.
  const unconfirmed = new Set(events.filter(event => Object.hasOwn(event,'started')
    && event.started !== true && event.at > (seen[event.target] ?? 0)).map(event => event.target));
  for (const event of events) {
    // Native sends can succeed without the recipient accepting a new turn.
    const observedStart = !Object.hasOwn(event,'started') || event.started === true;
    const handled = event.target === focusedAddress
      || (observedStart && !unconfirmed.has(event.target) && completed.has(event.target) && now - event.at >= HANDLED_AFTER_MS);
    if (handled && event.at > (next[event.target] ?? 0)) next[event.target] = event.at;
  }
  return next;
}
export function unreadCount(events, address, seen) {
  return events.filter(event => event.target === address && event.at > (seen[address] ?? 0)).length;
}
export function title(p) {
  return p?.title?.trim() || p?.program?.name || p?.terminal || 'Terminal';
}
export function cycle(list, current, step = 1) {
  if (!list.length) return null;
  const at = list.findIndex(p => p.pane === current);
  return list[(at + step + list.length) % list.length];
}

export function priority(list) {
  const rank = { blocked: 0, done: 1, working: 2, idle: 3 };
  return list.map((item,index)=>({item,index})).sort((a,b)=>(rank[a.item.status]??4)-(rank[b.item.status]??4)||a.index-b.index).map(x=>x.item);
}

// Footer notices: a generic slot any local tool can fill (data/sixfold/sidebar-notices.json):
//   {"notices":[{"id","text","tone":"blocked|working|dim","tooltip"}]}
// The theme only draws at most three short lines; it runs nothing for them.
const NOTICE_ID=/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export function sidebarNotices(list){
  if(!Array.isArray(list))return [];
  return list.filter(n=>n&&typeof n.id==='string'&&NOTICE_ID.test(n.id)&&typeof n.text==='string'&&n.text.trim()).slice(0,3)
    .map(n=>({id:n.id,text:n.text.trim().slice(0,80),tone:['blocked','working'].includes(n.tone)?n.tone:'dim',
      tooltip:typeof n.tooltip==='string'?n.tooltip.slice(0,600):''}));
}

export function workspaceNameTooltip(space,summaries,lang){
  if(!summaries||space.machine!=null||typeof space.id!=='string'||!Object.hasOwn(summaries,space.id))return space.name;
  const {active,attention,finished,unknown,updated_at}=summaries[space.id];
  const line=lang==='en'
    ? `Recorded snapshot · ${updated_at??'Time unknown'} · Active ${active} · Attention ${attention} · Finished ${finished} · Unknown ${unknown}`
    : `기록된 스냅샷 · ${updated_at??'시각 미상'} · 진행 중 ${active} · 확인 필요 ${attention} · 완료 ${finished} · 상태 미상 ${unknown}`;
  return `${space.name}\n${line}`;
}

export { setFallbackSpace } from './alert-model.js';
