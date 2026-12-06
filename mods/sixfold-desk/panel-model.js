import { projectTaskBranches } from './task-tree.js';
import { cleanRepositoryGraph } from './repo-flow.js';
// The sidebar's existing model boundary also exposes its pure repository
// projection/view builders; they have no native imports or collection effects.
export {repositorySection,repositoryLayout,repositoryFlowLayer,createRepositoryController,projectRepositoryGraph} from './repo-flow.js';

// Display data only. The producer owns task interpretation and lifecycle policy.
// Every event effect runs at this pace (2026-11-09: the person found 1x too fast to follow).
// 1 = the original timing: a message crossed in 1 s, a task event in 1.6 s.
export const PACE=1.5;
const paced=ms=>Math.round(ms*PACE);
export const PANEL_TIMING = Object.freeze({ tagMs: 60+paced(1640), startMs: 40, packetMs: 40+paced(1600), pingMs: paced(460), coolMs: paced(900) });
// A packet's corners: leave the row, run down the lane, enter the target row.
// Finite native targets; there is no JavaScript animation-frame timer.
export const PANEL_LEGS=Object.freeze([40,40+paced(260),40+paced(1360)]);
export const panelLeg=elapsed=>PANEL_LEGS.filter(at=>elapsed>=at).length;
// A message moves like every other event packet: same corners, same travel,
// ping and fade (2026-11-10: a faster, differently shaped send looked foreign).
export const MESSAGE_TIMING=Object.freeze({startMs:PANEL_TIMING.startMs,packetMs:PANEL_TIMING.packetMs,pingMs:PANEL_TIMING.pingMs,coolMs:PANEL_TIMING.coolMs});
// Message routes wait in one bounded line: at most `queue` single packets, then
// one «메시지 +N» bundle per sender→receiver pair (at most `bundles` at once).
// Sends past both bounds are only counted (`overflow`), never stored.
// A bundle keeps the IDs it folded (at most bundleIds each) so a correction can
// take a send back out of it; sends past that are only counted.
export const MESSAGE_ROUTE=Object.freeze({queue:8,bundles:8,bundleIds:32,gapMs:260,laneMs:1000});
const MAX = Object.freeze({ computers: 64, spaces: 128, agents: 256, issues: 512, links: 512, events: 256, bytes: 2 * 1024 * 1024 });
const STATUSES = new Set(['working', 'idle', 'blocked', 'done']);
const STATES = ['blocked', 'working', 'review', 'waiting', 'done'];
const KINDS = new Set(['assign', 'review_request', 'verdict', 'accept', 'message', 'spawn', 'close_step', 'memory', 'resume', 'error']);
// Older collectors wrote the assignment event as `dispatch`; read it as `assign`.
const KIND_ALIASES = Object.freeze({ dispatch: 'assign' });
const eventKind = kind => KIND_ALIASES[kind] || kind;
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const text = (value, limit = 160) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, limit) : '';
const id = value => typeof value === 'string' && value.length <= 160 && value.length > 0 && !/[\s\u0000-\u001f\u007f]/.test(value) ? value : '';
const integer = (value, max = 9999) => Number.isInteger(value) && value >= 0 ? Math.min(value, max) : 0;
const measurement = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.min(value, 1e12) : null;
const time = value => typeof value === 'string' ? (Number.isFinite(Date.parse(value)) ? Date.parse(value) : null) : Number.isFinite(value) && value >= 0 ? value : null;
const list = (value, limit) => Array.isArray(value) ? value.slice(0, limit) : [];
const owns = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const toolUrl=value=>typeof value==='string'&&value.length<=2048&&!/[\\\u0000-\u0020\u007f]/.test(value)&&/^https?:\/\/[^/@?#]+(?:[/?#].*)?$/i.test(value)?value:null;
const cleanMemory = value => object(value) && ['pending', 'saved', 'proposed'].includes(value.state)
  ? { state: value.state, proposals: integer(value.proposals) } : null;
const copyMemory = value => value ? { state: value.state, proposals: value.proposals } : null;
// A space's memory proposals; optional `space` and `role` split them by where each would be kept
// (this space, or its whole role group). Kept only when the producer sends them.
const cleanSpaceMemory = value => ({ proposals: integer(value?.proposals),
  ...(object(value) && Number.isInteger(value.space) && value.space >= 0 ? { space: integer(value.space) } : {}),
  ...(object(value) && Number.isInteger(value.role) && value.role >= 0 ? { role: integer(value.role) } : {}) });
// Short display text kept as sent: trimmed, no control characters, at most `max` characters.
const shortLabel = (value, max) => typeof value === 'string' && value.trim() && !/[\u0000-\u001f\u007f]/.test(value)
  && [...value.trim()].length <= max ? value.trim() : null;
// Knowledge the producer loaded into a session: a count and an optional pill label. Display only.
function cleanKnowledge(value) {
  if (!object(value) || !Number.isInteger(value.count) || value.count < 1 || value.count > 999) return null;
  const out = { count: value.count };
  if (owns(value, 'label')) {
    const text = shortLabel(value.label, 32);
    if (!text) return null;
    out.label = text;
  }
  return out;
}
// A parked (archived) session row. `reopen_id` is the opaque key a reopen request carries
// back to the producer's bridge; the panel never decides whether a session can reopen.
const REOPEN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/;
function cleanParked(value) {
  if (!object(value) || typeof value.reopen_id !== 'string' || !REOPEN_ID.test(value.reopen_id)) return null;
  if (owns(value, 'reopenable') && typeof value.reopenable !== 'boolean') return null;
  const out = { reopen_id: value.reopen_id, reopenable: value.reopenable !== false };
  if (owns(value, 'reason')) {
    const text = shortLabel(value.reason, 120);
    if (!text) return null;
    out.reason = text;
  }
  return out;
}
export const agentParked = agent => Boolean(agent?.parked) || agent?.state === 'parked';
// A space's own notifications (panel-feed.md «spaces[].alerts»). Display values only:
// an unknown read state stays null and is never counted as unread.
const ALERT_SOURCES = ['slack', 'linear', 'github'];
export function cleanSpaceAlerts(value) {
  if (!object(value) || !Array.isArray(value.items)) return null;
  const items = unique(list(value.items, 200), item => object(item) && id(item.id) && ALERT_SOURCES.includes(item.source) ? {
    id: item.id, source: item.source, ref: text(item.ref, 120), sender: text(item.sender, 80) || null,
    summary: text(item.summary, 160), at: typeof item.at === 'string' && time(item.at) !== null ? item.at : null,
    read: typeof item.read === 'boolean' ? item.read : null,
  } : null);
  const names = raw => list(raw, 64).map(entry => text(entry, 120)).filter(Boolean);
  const per = (raw, allowed) => Object.fromEntries(ALERT_SOURCES.map(source => [source, allowed.includes(raw?.[source]) ? raw[source] : null]));
  return { items, unread: items.filter(item => item.read === false).length,
    connections: Object.fromEntries(ALERT_SOURCES.map(source => [source, names(value.connections?.[source])])),
    sources: per(value.sources, ['ready', 'missing']),
    ...(object(value.mapping) ? { mapping: per(value.mapping, ['config', 'collector', 'none']) } : {}) };
}
const copySpaceAlerts = alerts => alerts ? { items: alerts.items.map(item => ({ ...item })), unread: alerts.unread,
  connections: Object.fromEntries(ALERT_SOURCES.map(source => [source, [...alerts.connections[source]]])),
  sources: { ...alerts.sources }, ...(alerts.mapping ? { mapping: { ...alerts.mapping } } : {}) } : null;
// Pending requests (panel-feed.md «asks[]»). The requesting space/agent is kept only
// when it is a space/agent of this feed; otherwise it stays unknown (null).
const ASK_KINDS = ['permission', 'question', 'plan'];
export function cleanFeedAsks(raw, spaceIds, agentIds) {
  return unique(list(raw, 200), item => object(item) && id(item.id) ? {
    id: item.id, revision: text(item.revision, 160), kind: ASK_KINDS.includes(item.kind) ? item.kind : null,
    title: text(item.title, 500), space: spaceIds.has(item.space) ? item.space : null,
    agent: spaceIds.has(item.space) && agentIds.has(item.agent) ? item.agent : null,
    answerable: item.answerable !== false,
    created_at: text(item.created_at, 40) || null,
  } : null);
}
// The Repo Flow stage DTO (panel-feed.md «repo_flow»: the same observation as repo_activity,
// kept as given). Its own model (repo-flow-model.js) validates every field when drawn; here only
// that some repository carries its own stage data (flow) is checked, so an observation without
// stages keeps the existing repository section.
const repoFlowDto = raw => object(raw?.repo_flow) && raw.repo_flow.schema === 'repo_activity_v1'
  && list(raw.repo_flow.repositories, 100).some(repo => object(repo?.flow)) ? raw.repo_flow : null;
function dateOnly(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1] ? value : null;
}
function cleanCatalogCache(value) {
  if (!object(value) || !['ready', 'stale', 'empty'].includes(value.state)) return null;
  const scopes = {};
  for (const name of ['week', 'milestone', 'all']) {
    const scope = value.scopes?.[name];
    scopes[name] = { state: ['ready', 'stale', 'missing'].includes(scope?.state) ? scope.state : 'missing', at: text(scope?.at, 80) || null };
  }
  return { state: value.state, at: text(value.at, 80) || null, scopes };
}
const copyCatalogCache = value => value ? { state: value.state, at: value.at, scopes: Object.fromEntries(['week', 'milestone', 'all'].map(name => [name, { state: value.scopes[name].state, at: value.scopes[name].at }])) } : null;
// Optional display extensions; absent properties keep the original v1 shape.
// Linear's own status of a row (the feed producer sends it, docs/panel-feed.md): a short name, a known
// type and how the issue closed. Any other value is dropped, never guessed.
const STATUS_TYPES = ['triage', 'backlog', 'unstarted', 'started', 'completed', 'canceled', 'duplicate'];
const CLOSED = ['completed', 'canceled', 'duplicate'];
const issueExtras = issue => ({
  ...(owns(issue, 'week') ? { week: issue.week === true } : {}),
  ...(owns(issue, 'pinned') ? { pinned: issue.pinned === true } : {}),
  ...(owns(issue, 'milestone_id') ? { milestone_id: id(issue.milestone_id) || null } : {}),
  ...(typeof issue.status === 'string' && text(issue.status, 80) ? { status: text(issue.status, 80) } : {}),
  ...(STATUS_TYPES.includes(issue.status_type) ? { status_type: issue.status_type } : {}),
  ...(CLOSED.includes(issue.closed) ? { closed: issue.closed } : {}),
  // Optional parent issue key (the issue window's parent/child tree); a malformed or self key is dropped.
  ...(typeof issue.parent === 'string' && ISSUE_PARENT.test(issue.parent) && issue.parent !== (issue.key ?? issue.id) ? { parent: issue.parent } : {}),
  // Optional time the issue was finished (a YYYY-MM-DD day or an ISO time); only the 오늘 마무리 fold reads it.
  ...(doneAt(issue.done_at) ? { done_at: issue.done_at } : {}),
});
const doneAt = value => typeof value === 'string' && value.length <= 40
  && (Boolean(dateOnly(value)) || /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value)));
const ISSUE_PARENT = /^[A-Z][A-Z0-9]{0,9}-\d{1,7}$/;
// Only the producer's issue ledger names a catalog's source; any other value is dropped.
const catalogSource = value => value?.source === 'linear-ledger' ? { source: 'linear-ledger' } : {};
// Optional producer row state (docs/panel-feed.md). Display only: the
// panel never derives a state, a keep reason or a close deadline by itself.
export const ROW_STATES = Object.freeze(['working', 'idle', 'needs_human', 'unseen_result', 'cleanup_wait', 'closing', 'closed', 'parked']);
export const WAIT_KINDS = Object.freeze(['active', 'status', 'conversation', 'last_pane', 'pinned', 'in_use', 'review_pending', 'report_delivery', 'identity', 'review', 'acceptance', 'report', 'input', 'cleanup']);
const WAIT_LABELS = Object.freeze({status:'상태 확인',conversation:'대화 보호',last_pane:'마지막 칸',pinned:'고정 유지',in_use:'사용 중',review_pending:'검수 대기',report_delivery:'보고전달대기',identity:'신원 확인',review:'검수 확인',acceptance:'수락 대기',report:'보고 확인',input:'입력 확인',cleanup:'정리 확인'});
const MAX_CLEANUP_S = 7 * 24 * 3600;
// Optional producer text, independent of operational role. No profession catalog
// or inferred fallback: malformed metadata leaves the original row unchanged.
function cleanProfession(value) {
  if (!object(value) || typeof value.id !== 'string' || value.id.length < 1 || value.id.length > 80
      || /[\s\u0000-\u001f\u007f]/.test(value.id) || typeof value.label !== 'string'
      || value.label.length > 48 || !value.label || value.label !== value.label.trim()
      || /[\u0000-\u001f\u007f]/.test(value.label) || Object.keys(value).some(key => key !== 'id' && key !== 'label')) return null;
  return { id: value.id, label: value.label };
}
const ROLE_VIEW_KINDS = Object.freeze(['ceo', 'cos', 'clo']);
const ROLE_VIEW_MODES = Object.freeze(['resident', 'learning']);
const ROLE_VIEW_STATES = Object.freeze(['decision_wait', 'judgment_wait', 'fix_queue', 'review_queue', 'cleanup_queue', 'active', 'resetting', 'evaluating', 'consolidating', 'ratifying', 'family_wait', 'idle']);
const ROLE_VIEW_TONES = Object.freeze(['muted', 'active', 'accent', 'review', 'teal', 'warn']);
const ROLE_VIEW_FAMILIES = Object.freeze(['claude', 'codex', 'agy']);
const ROLE_VIEW_KEYS = new Set(['kind', 'mode', 'state', 'short_label', 'label', 'tone', 'detail', 'steps', 'needed_family']);
const ROLE_VIEW_STEP_KEYS = new Set(['current', 'total', 'labels']);
const ROLE_VIEW_TEXT_RE = /^[^ \u0000-\u001f\u007f\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff](?:[^\u0000-\u001f\u007f]*[^ \u0000-\u001f\u007f\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff])?$/;
const validRoleViewText = (value, max) => typeof value === 'string' && ROLE_VIEW_TEXT_RE.test(value) && [...value].length <= max;
function cleanRoleView(value) {
  if (!object(value) || Object.keys(value).some(key => !ROLE_VIEW_KEYS.has(key))) return null;
  if (!ROLE_VIEW_KINDS.includes(value.kind) || !ROLE_VIEW_MODES.includes(value.mode)
      || !ROLE_VIEW_STATES.includes(value.state) || !ROLE_VIEW_TONES.includes(value.tone)) return null;
  if (!validRoleViewText(value.short_label, 24) || !validRoleViewText(value.label, 48)) return null;
  const out = { kind: value.kind, mode: value.mode, state: value.state, short_label: value.short_label, label: value.label, tone: value.tone };
  if (owns(value, 'detail')) {
    if (!validRoleViewText(value.detail, 160)) return null;
    out.detail = value.detail;
  }
  if (owns(value, 'needed_family')) {
    if (!ROLE_VIEW_FAMILIES.includes(value.needed_family)) return null;
    out.needed_family = value.needed_family;
  }
  if (owns(value, 'steps')) {
    const s = value.steps;
    if (!object(s) || Object.keys(s).some(key => !ROLE_VIEW_STEP_KEYS.has(key))) return null;
    if (!Number.isInteger(s.current) || s.current < 0 || s.current > 4
        || !Number.isInteger(s.total) || s.total < 1 || s.total > 4 || s.current > s.total) return null;
    const steps = { current: s.current, total: s.total };
    if (owns(s, 'labels')) {
      if (!Array.isArray(s.labels) || s.labels.length > 4) return null;
      const labels = [];
      for (const item of s.labels) {
        if (!validRoleViewText(item, 20)) return null;
        labels.push(item);
      }
      steps.labels = labels;
    }
    out.steps = steps;
  }
  return out;
}
function cleanCleanup(value) {
  if (!object(value)) return null;
  const since = time(value.idle_since), due = time(value.due_at), limit = value.limit_s;
  if (since === null || due === null || !Number.isInteger(limit) || limit <= 0 || limit > MAX_CLEANUP_S || due < since) return null;
  return { idle_since: since, limit_s: limit, due_at: due };
}
const agentExtras = agent => {
  const profession = cleanProfession(agent.profession), roleGroup = cleanProfession(agent.role_group),
    roleView = cleanRoleView(agent.role_view), knowledge = cleanKnowledge(agent.knowledge), parked = cleanParked(agent.parked);
  return ({
  // An unknown state is dropped, not kept as null, so the row falls back to the
  // four-status mark exactly as an older feed does.
  ...(ROW_STATES.includes(agent.state) ? { state: agent.state } : {}),
  ...(owns(agent, 'keep_reason') ? { keep_reason: text(agent.keep_reason, 120) || null } : {}),
  ...(WAIT_KINDS.includes(agent.wait_kind) ? { wait_kind: agent.wait_kind } : {}),
  ...(owns(agent, 'cleanup') ? { cleanup: cleanCleanup(agent.cleanup) } : {}),
  ...(owns(agent, 'unread') ? { unread: integer(agent.unread) } : {}),
  ...(owns(agent, 'report_missing') ? { report_missing: agent.report_missing === true } : {}),
  ...(owns(agent, 'error') ? { error: text(agent.error, 300) || null } : {}),
  ...(owns(agent, 'usage') ? { usage: object(agent.usage) ? { label: text(agent.usage.label, 100), limited: agent.usage.limited === true } : null } : {}),
  // The producer's role of the task, the issue the task owns itself (not one borrowed from a parent task)
  // and every issue the session holds, the shown one first. Display only; absent keeps the older placement.
  ...(owns(agent, 'role') ? { role: AGENT_ROLES.includes(agent.role) ? agent.role : null } : {}),
  ...(profession ? { profession } : {}),
  // The producer's short display group for the chip, and a lead row the producer marks, which sits
  // under the Slack/Linear line instead of under an issue (2026-11-19). Display only, like role.
  ...(roleGroup ? { role_group: roleGroup } : {}),
  ...(agent.coordinator === true ? { coordinator: true } : {}),
  ...(roleView ? { role_view: roleView } : {}),
  ...(knowledge ? { knowledge } : {}),
  ...(parked ? { parked } : {}),
  ...(owns(agent, 'own_issue') ? { own_issue: text(agent.own_issue, 80) || null } : {}),
  ...(owns(agent, 'issues') ? { issues: [...new Set(list(agent.issues, 20).map(key => text(key, 80)).filter(Boolean))] } : {}),
  });
};
export const AGENT_ROLES = Object.freeze(['implement', 'review', 'integrate']);
export const ROLE_LABELS = Object.freeze({ implement: '구현', review: '검수', integrate: '통합' });
// The issues a session holds besides the one its row sits under (its own issue, else its issue).
export function agentOtherIssues(agent) {
  const here = agent?.own_issue || agent?.issue || null;
  return Array.isArray(agent?.issues) ? agent.issues.filter(key => key !== here) : [];
}
const cleanIssues = (value, limit) => unique(list(value, limit).map(issue => object(issue) ? { ...issue, id: issue.key } : null), issue => object(issue) && id(issue.id) ? {
  id: issue.id, key: issue.id, title: text(issue.title, 200), state: STATES.includes(issue.state) ? issue.state : 'waiting',
  ...issueExtras(issue),
} : null);
const copyIssues = issues => issues.map(issue => ({ id: issue.id, key: issue.key, title: issue.title, state: issue.state, ...issueExtras(issue) }));
function cleanCatalog(value, spaceId) {
  if (!object(value)) return null;
  const request = value.import_request;
  return {
    week: cleanIssues(value.week, 2048), milestone: cleanIssues(value.milestone, 2048), all: cleanIssues(value.all, 2048),
    ...catalogSource(value),
    import_request: object(request) && request.path === 'panel-issue-requests' && request.space === spaceId
      ? { path: 'panel-issue-requests', space: spaceId } : null,
    ...(owns(value, 'milestones') ? { milestones: unique(list(value.milestones, 2048), item => object(item) && id(item.id) ? {
      id: item.id, name: text(item.name, 100),
      ...(owns(item, 'due') ? { due: dateOnly(item.due) } : {}),
      ...(owns(item, 'progress') ? { progress: typeof item.progress === 'number' && Number.isFinite(item.progress) && item.progress >= 0 && item.progress <= 100 ? item.progress : null } : {}),
    } : null) } : {}),
    ...(owns(value, 'cache') ? { cache: cleanCatalogCache(value.cache) } : {}),
    ...(owns(value, 'updated_at') ? { updated_at: text(value.updated_at, 80) || null } : {}),
    ...(owns(value, 'results') ? { results: unique(list(value.results, 128), item => object(item) && typeof item.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(item.id)
      && item.space === spaceId && ['imported', 'rejected'].includes(item.status) ? {
      id: item.id, space: spaceId, status: item.status, keys: [...new Set(list(item.keys, 50).map(key => text(key, 80)).filter(Boolean))], message: text(item.message, 200),
      ...(owns(item, 'action') ? { action: ['import', 'remove'].includes(item.action) ? item.action : null } : {}),
      ...(owns(item, 'code') ? { code: text(item.code, 80) } : {}),
    } : null) } : {}),
  };
}
function unique(values, clean) {
  const seen = new Set();
  return values.flatMap(value => {
    if (typeof value?.id === 'string' && seen.has(value.id)) return [];
    const item = clean(value);
    if (!item || !item.id || seen.has(item.id)) return [];
    seen.add(item.id);
    return [item];
  });
}
function navigation(value, target) {
  if (!object(value) || !id(value[target])) return null;
  const machine = value.machine;
  if (machine !== null && (typeof machine !== 'string' || !machine || machine.length > 160 || machine.trim() !== machine || /[\u0000-\u001f\u007f]/.test(machine))) return null;
  return { [target]: value[target], machine };
}
function cleanAgent(value, knownAgents) {
  if (!object(value) || !id(value.id) || knownAgents.has(value.id)) return null;
  knownAgents.add(value.id);
  const closing = object(value.closing) && Number.isInteger(value.closing.step) && value.closing.step >= 1 && value.closing.step <= 4
    ? { step: value.closing.step, blocked_reason: text(value.closing.blocked_reason, 300), ...(owns(value.closing, 'memory') ? { memory: cleanMemory(value.closing.memory) } : {}) } : null;
  return {
    id: value.id, family: ['claude', 'codex', 'antigravity'].includes(value.family) ? value.family : 'unknown',
    title: text(value.title, 200), stage: Number.isInteger(value.stage) && value.stage >= 0 && value.stage <= 5 ? value.stage : 0,
    status: STATUSES.has(value.status) ? value.status : 'idle',
    issue: text(value.issue, 80) || null, closing, tooltip_addr: null, nav: navigation(value.nav, 'pane_id'),
    ...(owns(value, 'parent_id') ? { parent_id: id(value.parent_id) || null } : {}),
    ...(owns(value, 'subagent_kind') ? { subagent_kind: ['agent', 'task'].includes(value.subagent_kind) ? value.subagent_kind : null } : {}),
    ...agentExtras(value),
  };
}

// null signals a bad snapshot; callers can preserve their last valid read.
export function cleanPanelFeed(raw) {
  if (typeof raw === 'string') {
    if (raw.length > MAX.bytes) return null;
    try { raw = JSON.parse(raw); } catch { return null; }
  }
  if (!object(raw) || raw.v !== 1 || time(raw.at) === null || !Array.isArray(raw.spaces) || !Array.isArray(raw.computers)) return null;
  const computers = unique(list(raw.computers, MAX.computers), value => object(value) && id(value.id) ? {
    id: value.id, name: text(value.name, 80), linked: value.linked === true,
    bundle: text(value.bundle, 80), traffic: { up: measurement(value.traffic?.up), down: measurement(value.traffic?.down), ...(value.traffic?.unit==='deliveries'?{unit:'deliveries'}:{}) },
  } : null);
  const knownComputers = new Set(computers.map(item => item.id));
  const knownAgents = new Set();
  const spaces = unique(list(raw.spaces, MAX.spaces), value => {
    if (!object(value) || !id(value.id)) return null;
    const agents = unique(list(value.agents, MAX.agents), agent => cleanAgent(agent, knownAgents));
    const issues = cleanIssues(value.issues, MAX.issues);
    const work = object(value.work) && text(value.work.tool, 40) ? { tool: text(value.work.tool, 40).toLowerCase(), key: text(value.work.key, 80), open: integer(value.work.open),
      ...(text(value.work.name, 120)?{name:text(value.work.name, 120)}:{}),
      ...(owns(value.work,'url')?{url:toolUrl(value.work.url)}:{}) } : null;
    const share = object(value.share) && knownComputers.has(value.computer) && knownComputers.has(value.share.computer) && value.share.computer !== value.computer && ['space', 'agent'].includes(value.share.kind)
      && (value.share.kind !== 'agent' || agents.some(agent => agent.id === value.share.agent_id))
      ? { computer: value.share.computer, kind: value.share.kind, ...(value.share.kind === 'agent' ? { agent_id: value.share.agent_id } : {}) } : null;
    return {
      id: value.id, name: text(value.name, 100), bundle: text(value.bundle, 80),
      computer: knownComputers.has(value.computer) ? value.computer : null, nav: navigation(value.nav, 'space_id'),
      share, slack: object(value.slack) && text(value.slack.channel, 80) ? { channel: text(value.slack.channel, 80) } : null,
      work, issues, memory: cleanSpaceMemory(value.memory), agents,
      ...(owns(value, 'issue_catalog') ? { issue_catalog: cleanCatalog(value.issue_catalog, value.id) } : {}),
      // The producer's short label for what the whole space is (2026-11-19); display only.
      ...(cleanProfession(value.role_group) ? { role_group: cleanProfession(value.role_group) } : {}),
      ...(cleanSpaceAlerts(value.alerts) ? { alerts: cleanSpaceAlerts(value.alerts) } : {}),
    };
  });
  for (const space of spaces) for (const agent of space.agents) if (owns(agent, 'parent_id') && (agent.parent_id === agent.id || !knownAgents.has(agent.parent_id))) agent.parent_id = null;
  const endpoints = new Set([...computers.map(item=>item.id), ...spaces.map(item => item.id), ...knownAgents]);
  const endpoint = value => id(value) && endpoints.has(value) ? value : null;
  const spaceById = new Map(spaces.map(space => [space.id, space])), collaborationPairs = new Set();
  const links = list(raw.links, MAX.links).flatMap(value => {
    if (!object(value) || value.a === value.b) return [];
    if (value.kind === 'task' && knownAgents.has(value.a) && knownAgents.has(value.b)) return [{ a: value.a, b: value.b, kind: 'task' }];
    if (value.kind !== 'collaboration') return [];
    const a = spaceById.get(value.a), b = spaceById.get(value.b);
    if (!a || !b || !a.computer || a.computer !== b.computer) return [];
    const pair = JSON.stringify([a.id, b.id].sort());
    if (collaborationPairs.has(pair)) return [];
    collaborationPairs.add(pair);
    return [{ a: a.id, b: b.id, kind: 'collaboration' }];
  });
  const events = unique(list(raw.events, MAX.events), value => object(value) && id(value.id) && KINDS.has(eventKind(value.kind)) && time(value.at) !== null ? {
    id: value.id, at: time(value.at), kind: eventKind(value.kind), from: endpoint(value.from), to: endpoint(value.to),
    label: text(value.label, 100),
    ...(typeof value.animate==='boolean'?{animate:value.animate}:{}),
    ...(owns(value, 'allocation') ? { allocation: object(value.allocation) && ['existing', 'new'].includes(value.allocation.kind)
      ? { kind: value.allocation.kind, count: integer(value.allocation.count) } : null } : {}),
    ...(owns(value, 'step') ? { step: Number.isInteger(value.step) && value.step >= 1 && value.step <= 4 ? value.step : null } : {}),
    ...(owns(value, 'memory') ? { memory: cleanMemory(value.memory) } : {}),
  } : null);
  const repositories=cleanRepositoryGraph(raw.repo_activity,knownAgents);
  const repoFlow=repoFlowDto(raw);
  return { v: 1, at: time(raw.at), reduced_motion: typeof raw.reduced_motion === 'boolean' ? raw.reduced_motion : null, computers, spaces, links, events,
    ...(repositories?{repo_activity:repositories}:{}), ...(repoFlow?{repo_flow:repoFlow}:{}),
    ...(Array.isArray(raw.asks)?{asks:cleanFeedAsks(raw.asks,new Set(spaces.map(space=>space.id)),knownAgents)}:{}) };
}

export function reconcilePanelFeed(raw, previous = null) {
  const incoming = raw === null || raw === undefined || raw === '' ? null : cleanPanelFeed(raw);
  const last = previous?.feed ?? (previous?.v === 1 ? previous : null);
  const feed = incoming ?? last;
  // `at` is the data's timestamp, not a producer heartbeat. An unchanged feed
  // remains valid indefinitely; only a read failure indicates unavailable data.
  const status = !incoming ? (raw === null || raw === undefined || raw === '' ? 'missing' : 'invalid') : 'ready';
  return { feed, status, stale: false, changed: Boolean(incoming && JSON.stringify(incoming) !== JSON.stringify(last)) };
}

// Only the producer's explicit native target may attach native metadata. Feed
// IDs are unrelated opaque keys, and display names are never navigation hints.
export function panelSpaces(feed, nativeSpaces = null, machine = undefined) {
  const key = (spaceId, machine) => JSON.stringify([spaceId, machine]);
  const native = new Map();
  for (const space of nativeSpaces ?? []) {
    const machine = space.machine ?? null;
    const prefix = machine === null ? null : `${machine}/`;
    const nativeId = prefix && typeof space.id === 'string' && space.id.startsWith(prefix) ? space.id.slice(prefix.length) : space.id;
    const identity = key(nativeId, machine);
    native.set(identity, native.has(identity) ? null : space);
  }
  return (feed?.spaces ?? []).filter(space => machine === undefined || space.computer === machine).map(space => ({ ...space, native: space.nav ? native.get(key(space.nav.space_id, space.nav.machine)) ?? null : null }));
}
// Explicit local collaboration endpoints only; names are display labels, never
// relationship evidence. A producer can end a relationship by removing its link.
export function panelSpacePartners(feed, spaceID) {
  const spaces = new Map((feed?.spaces ?? []).map(space => [space.id, space]));
  const source = spaces.get(spaceID), seen = new Set(), partners = [];
  if (!source?.computer) return partners;
  for (const link of feed?.links ?? []) {
    if (link.kind !== 'collaboration') continue;
    const targetID = link.a === spaceID ? link.b : link.b === spaceID ? link.a : null;
    const target = spaces.get(targetID);
    if (!target || target === source || target.computer !== source.computer || seen.has(target.id)) continue;
    seen.add(target.id);partners.push({ id: target.id, name: target.name, computer: target.computer });
  }
  return partners;
}
export function agentState(agent) {
  if (agent.closing?.blocked_reason || agent.status === 'blocked' || agent.report_missing === true || agent.error) return 'blocked';
  // 완료 = the feed's status 'done' alone. The producer sends it for a record row without a pane
  // whose task finished (stage 5) and for a pane its close scan will clean up. A finished task
  // whose pane is still kept arrives idle or working; its stage and keep_reason say why. `nav` is
  // not a pane test: a live pane whose session is not confirmed has nav null (review 2026-11-10).
  if (agent.status === 'done') return 'done';
  if (agent.stage === 3) return 'review';
  if (agent.stage === 4) return 'waiting';
  return agent.status === 'working' ? 'working' : 'waiting';
}
// The producer's seven-state value, or null when the feed predates it. A null
// row keeps the four-status mark; nothing here guesses the missing state.
export const agentRowState = agent => ROW_STATES.includes(agent?.state) ? agent.state : null;
const CLOSE_STEPS = ['보고 작성', '경험·결정 저장', '기억함 제안', '닫힘'];
const span = seconds => seconds >= 3600 && seconds % 3600 === 0 ? `${seconds / 3600}시간` : seconds >= 60 ? `${Math.round(seconds / 60)}분` : `${seconds}초`;
const cleanupTimer = agent => {
  const state = agentRowState(agent);
  return agent?.cleanup && (state === 'cleanup_wait' || state === 'unseen_result') ? agent.cleanup : null;
};
// True when the row carries a reason line. It does not depend on the clock, so
// row heights and layout stay fixed while the countdown changes.
export function agentHasReason(agent) {
  const state = agentRowState(agent);
  return Boolean(agent?.keep_reason || cleanupTimer(agent)
    || state === 'closing' && agent.closing && !agent.closing.blocked_reason
    || state === 'closed' && agent.closing?.memory?.state === 'saved');
}
// Reason text without the state label, and the next time the countdown text
// changes. Remaining minutes are counted on this clock from the producer's
// absolute `due_at`; the feed carries no pre-counted seconds.
export function agentReason(agent, now = Date.now()) {
  if (!agentHasReason(agent)) return { text: '', nextAt: null };
  const state = agentRowState(agent), timer = cleanupTimer(agent), parts = [];
  if (agent.keep_reason) parts.push(agent.keep_reason);
  else if (state === 'closing' && agent.closing) parts.push(CLOSE_STEPS[agent.closing.step - 1]);
  else if (state === 'closed') parts.push('기억함에 저장됨');
  let nextAt = null;
  if (timer) {
    const left = timer.due_at - now;
    if (left > 0) {
      const minutes = Math.ceil(left / 60000);
      if (!agent.keep_reason) parts.push(`${span(timer.limit_s)} 쉬면 닫힘`);
      parts[parts.length - 1] += ` (남은 ${minutes}분)`;
      nextAt = timer.due_at - (minutes - 1) * 60000;
    } else if (!parts.some(part => part.includes('다음 정리 때 닫힘'))) parts.push('다음 정리 때 닫힘');
  }
  return { text: parts.join(' · '), nextAt };
}
// The short cleanup label drawn inside a one-line row (docs/panel-feed.md), from
// the producer's state only: 정리 대기 (with the time left on this clock),
// 보관 중 (close requested: the session is saving its report), 닫는 중 (the
// report is saved, or a memory proposal is pending: the pane closes next) and
// 닫힘. Other rows, a blocked closing and feeds without `state` get null.
const shortLeft = ms => {
  const minutes = Math.ceil(ms / 60000);
  return minutes < 60 ? `${minutes}분` : `${Math.ceil(minutes / 60)}시간`;
};
export function agentCleanupLabel(agent, now = Date.now()) {
  const state = agentRowState(agent);
  // An unseen result with a cleanup timer is closed on time too (the producer's
  // TIMER_STATES); live closes go straight from it to closed, so it says so.
  if (state === 'cleanup_wait' || state === 'unseen_result' && agent.cleanup) {
    const due = agent.cleanup?.due_at;
    const left = Number.isFinite(due) ? due - now : 0;
    return { kind: 'cleanup_wait', text: left > 0 ? `정리 대기 ${shortLeft(left)}` : '정리 대기' };
  }
  if (state === 'closing' && agent.closing && !agent.closing.blocked_reason) {
    return { kind: state, text: agent.closing.step === 1 ? '보관 중' : '닫는 중' };
  }
  if (state === 'closed') return { kind: state, text: '닫힘' };
  return null;
}
// A compact category for explicit producer evidence only. Unknown reasons remain
// visible without guessing completion, acceptance or permission to close.
export function agentWaitLabel(agent) {
  if (agent?.role_view?.mode === 'resident') return null;
  if (agent?.wait_kind === 'active') return null;
  // A working row draws its live stage bar; a keep reason is about closing a
  // resting pane, so it waits in the tooltip until the row rests.
  if (agent?.status === 'working') return null;
  // Native blocked: the pane waits for the person's permission or answer right now. That
  // comes before any closing category (a review row waiting to be cleaned up that asks for
  // permission read «정리 확인», 2026-11-20); the category stays in the tooltip.
  if (agent?.status === 'blocked') return '권한 확인';
  if (owns(WAIT_LABELS, agent?.wait_kind)) return WAIT_LABELS[agent.wait_kind];
  const reason = agent?.closing?.blocked_reason || agent?.keep_reason || '';
  const state = agentRowState(agent);
  if (!reason) {
    if (state === 'needs_human') return '입력 필요';
    if (state === 'unseen_result') return '결과 확인';
    return null;
  }
  // Unknown/missing categories retain the reason without interpreting producer policy.
  return '상태 확인';
}
// The producer supplies recent-first arrays. Stable sorting keeps that order
// within each display state; opaque IDs and extra fields carry no date meaning.
const byState = (a, b) => STATES.indexOf(a.state) - STATES.indexOf(b.state) || a.index - b.index;
const sortedAgents = agents => agents.map((agent, index) => ({ agent, state: agentState(agent), index })).sort(byState).map(item => item.agent);
function treeAgents(agents, expandedParents) {
  const tree = projectTaskBranches(agents, { parentOf: agent => agent.parent_id, expandedParents });
  return { agents: tree.rows.map(row => row.entry), hidden: tree.hidden, folds: tree.folds,
    rowMeta: new Map(tree.rows.map(row => [row.entry.id, { depth: row.depth, parent: row.parent?.id ?? null, childCount: row.childCount }])) };
}
// Linear's own kind of an issue row (docs/panel-feed.md): 'started', 'closed' (completed, canceled,
// duplicate) or 'unstarted' (todo, backlog, triage). The provider's status_type wins, then `closed`,
// then the status name. null when the feed names no status: such a row stays visible as before.
// The producer's `state` is never read here; it is the panel's own progress, not the issue's status.
const CLOSED_TYPES = new Set(['completed', 'canceled', 'duplicate']);
export function issueLinearKind(issue) {
  const type = issue?.status_type;
  if (type === 'started') return 'started';
  if (CLOSED_TYPES.has(type)) return 'closed';
  if (type === 'unstarted' || type === 'backlog' || type === 'triage') return 'unstarted';
  if (CLOSED.includes(issue?.closed)) return 'closed';
  const name = typeof issue?.status === 'string' ? issue.status : '', lower = name.toLowerCase();
  if (!name) return null;
  if (/cancel|duplicate|done|complete/.test(lower) || /취소|중복|완료/.test(name)) return 'closed';
  if (/progress|review/.test(lower) || /진행|검토|리뷰/.test(name)) return 'started';
  if (/backlog|todo|triage/.test(lower) || /백로그|할 ?일/.test(name)) return 'unstarted';
  return null;
}
// This computer's calendar day, YYYY-MM-DD.
export const localDay = (at = Date.now()) => {
  const d = new Date(at), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const doneDay = issue => !issue?.done_at ? null : dateOnly(issue.done_at) || localDay(Date.parse(issue.done_at));
// One row per key from the space's ledger catalog (week, then milestone, then all).
function ledgerRows(space) {
  const rows = new Map();
  for (const scope of ['week', 'milestone', 'all']) for (const row of space?.issue_catalog?.[scope] ?? []) if (!rows.has(row.key)) rows.set(row.key, row);
  return rows;
}
// A space issue sent without a status takes the ledger row's (status, type, how it closed), and its
// finish time; a status the issue names itself is never mixed with another row's.
function withLedger(issue, row) {
  if (!row) return issue;
  const extra = {};
  if (!['status', 'status_type', 'closed'].some(field => owns(issue, field))) for (const field of ['status', 'status_type', 'closed']) if (owns(row, field)) extra[field] = row[field];
  if (!owns(issue, 'done_at') && owns(row, 'done_at')) extra.done_at = row.done_at;
  if (!issue.title && row.title) extra.title = row.title;
  return Object.keys(extra).length ? { ...issue, ...extra } : issue;
}
// A row that keeps a hidden issue on screen and is never folded away: working, drawn as blocked (status,
// report missing, error, blocked closing), or waiting for a person (needs_human, an unseen result, input).
const active = agent => agent.status === 'working' || agentState(agent) === 'blocked'
  || agent.state === 'needs_human' || agent.state === 'unseen_result' || agent.wait_kind === 'input';
const working = agent => agent.status === 'working' && agent.closing?.step !== 4;
// The issue row's right-hand label: working panes are counted from the rows themselves, so an issue
// whose panes all went idle never reads 작업 중 (the producer's issue state can lag behind).
const ISSUE_LABELS = { blocked: '막힘', working: '쉬는 중', review: '검수', waiting: '대기', done: '✓ 완료' };
export function issueRowLabel(group) {
  const issue = group?.issue;
  if (!issue) return '';
  if (issue.state === 'blocked') return '막힘';
  if (group.working > 0) return `작업 중 ${group.working}`;
  if (group.kind === 'closed') return '✓ 마무리';
  if (group.kind === 'started') return '쉬는 중';
  return ISSUE_LABELS[issue.state] || '대기';
}
// Children of a visible parent whose own issue is unknown (own_issue sent as null) stay under that
// parent, folded behind its +N row until the parent is expanded.
function foldUnknown(agents, unknown, expandedParents) {
  const byId = new Map(agents.map(agent => [agent.id, agent])), hidden = new Set();
  for (let changed = true; changed;) {
    changed = false;
    for (const agent of agents) {
      if (hidden.has(agent.id) || !byId.has(agent.parent_id) || agent.parent_id === agent.id) continue;
      if (active(agent)) continue;
      if (unknown.has(agent.id) && !expandedParents.has(agent.parent_id) || hidden.has(agent.parent_id)) { hidden.add(agent.id); changed = true; }
    }
  }
  const tree = treeAgents(agents.filter(agent => !hidden.has(agent.id)), expandedParents);
  const counts = new Map(), totals = new Map();
  for (const agent of agents) {
    if (unknown.has(agent.id) && !active(agent) && byId.has(agent.parent_id)) totals.set(agent.parent_id, (totals.get(agent.parent_id) || 0) + 1);
    if (!hidden.has(agent.id)) continue;
    let up = agent.parent_id;
    for (let guard = 0; hidden.has(up) && guard < agents.length; guard++) up = byId.get(up).parent_id;
    counts.set(up, (counts.get(up) || 0) + 1);
  }
  for (const [parent, total] of totals) {
    if (hidden.has(parent) || !tree.rowMeta.has(parent)) continue;
    const count = counts.get(parent) || 0, folded = tree.folds.find(fold => fold.parent === parent);
    if (folded) { Object.assign(folded, { hidden: folded.hidden + count, count: folded.count + count, unknown: total }); continue; }
    const rows = tree.agents, at = rows.findIndex(row => row.id === parent), depth = tree.rowMeta.get(parent).depth;
    let end = at;
    while (end + 1 < rows.length && tree.rowMeta.get(rows[end + 1].id).depth > depth) end++;
    tree.folds.push({ parent, after: rows[end].id, hidden: count, count, expanded: expandedParents.has(parent), unknown: total });
  }
  tree.hidden += hidden.size;
  return tree;
}
export function agentGroups(space, { includeClosedIds = new Set(), expandedIssueSpaces = new Set(), expandedParents = new Set(), today = localDay() } = {}) {
  const ledger = ledgerRows(space);
  const listed = new Map((space?.issues ?? []).map(issue => [issue.key, withLedger(issue, ledger.get(issue.key))]));
  const all = space?.agents ?? [], parents = new Map(all.map(agent => [agent.id, agent]));
  const shown = agent => agent.closing?.step !== 4 || agent.closing.blocked_reason || includeClosedIds.has(agent.id);
  // Lead rows (`coordinator: true`, as the producer marks them) belong to no issue: the card lists them,
  // with their own sub-tasks as a tree, under its Slack/Linear line. A finished sub-task leaves.
  const leadOf = agent => {
    if (agentParked(agent)) return null;
    for (let at = agent, seen = new Set(); at && !seen.has(at.id); seen.add(at.id), at = parents.get(at.parent_id))
      if (!agentParked(at) && at.coordinator === true) return at;
    return null;
  };
  const underLead = new Set(all.filter(leadOf).map(agent => agent.id));
  const leadTree = treeAgents(sortedAgents(all.filter(agent => underLead.has(agent.id) && shown(agent)
    && (agent.coordinator === true || agentState(agent) !== 'done'))), expandedParents);
  // Parked (archived) rows are never folded away as closed: they sit at the bottom of the card,
  // after the working rows and outside every issue block, in the producer's order.
  const parkedTree = treeAgents(all.filter(agent => agentParked(agent)), expandedParents);
  const leads = { coordinators: leadTree.agents, coordinatorFolds: leadTree.folds, parked: parkedTree.agents, parkedFolds: parkedTree.folds };
  const input = all.filter(agent => !underLead.has(agent.id) && !agentParked(agent));
  // Where a row belongs: its own issue when the producer names one, else the issue it carries. A row
  // whose own issue is explicitly unknown (null) and that has a parent sits in its parent's bucket, folded.
  const unknown = new Set();
  const keyOf = agent => owns(agent, 'own_issue') && agent.own_issue ? agent.own_issue : agent.issue;
  const resolved = new Map();
  const resolve = (agent, seen = new Set()) => {
    if (resolved.has(agent.id)) return resolved.get(agent.id);
    const parent = parents.get(agent.parent_id);
    let key = keyOf(agent);
    if (owns(agent, 'own_issue') && !agent.own_issue && parent && parent !== agent && !seen.has(parent.id)) {
      seen.add(agent.id);key = resolve(parent, seen);unknown.add(agent.id);
    }
    resolved.set(agent.id, key ?? null);
    return key ?? null;
  };
  for (const agent of input) resolve(agent);
  // Issues the space does not list but an agent row sits under: built from the ledger's title and status.
  // An explicit own issue the ledger does not know still gets its key-only row; any other key that nothing
  // knows keeps the older placement under 이슈 없음. Another issue a session only holds makes no row
  // (2026-11-20): once the pane that worked on it is cleaned up, its issue leaves the space.
  const extra = new Map();
  for (const agent of input) {
    const here = resolved.get(agent.id);
    for (const key of [here]) {
      if (!key || listed.has(key) || extra.has(key)) continue;
      const row = ledger.get(key);
      if (row) extra.set(key, { ...row, from_ledger: true });
      else if (key === here && agent.own_issue === key) extra.set(key, { id: key, key, title: '', state: 'waiting', from_ledger: true });
    }
  }
  const known = new Map([...listed, ...extra]);
  const bucket = agent => space?.work && known.has(resolved.get(agent.id)) ? resolved.get(agent.id) : null;
  const agents = sortedAgents(input.filter(agent => {
    const parent = parents.get(agent.parent_id);
    // Only explicit children in this display bucket disappear on completion.
    // Other issue/space bindings remain independent roots. Filtering before
    // tree projection also removes completed branches from +N counts; active
    // descendants of an ended child remain visible as roots.
    if (parent && parent !== agent && bucket(parent) === bucket(agent) && agentState(agent) === 'done') return false;
    return shown(agent);
  }));
  const empty = { groupsHidden: 0, issueHidden: 0, issuesExpanded: false, groupsExpandable: false, issuesFiltered: 0, doneFold: null };
  if (!space?.work) {
    const tree = treeAgents(agents, expandedParents);
    return { grouped: false, groups: [], ...leads, ...empty, ...tree, rowMeta: new Map([...leadTree.rowMeta, ...parkedTree.rowMeta, ...tree.rowMeta]) };
  }
  // Every issue to work on is shown, each with its panes right under it; Linear's status alone hides one
  // (2026-11-17): a finished issue (completed, canceled, duplicate) leaves the list, and the ones finished
  // today wait in the folded 오늘 마무리 row; a not-yet-started one shows only while a pane works on it.
  // A row with a working, blocked or waiting-for-a-person pane always stays. Who sent the work never matters.
  const doneExpanded = expandedIssueSpaces.has(space.id);
  const main = [], done = [];
  let filtered = 0;
  [...known.values()].forEach((issue, index) => {
    const own = agents.filter(agent => bucket(agent) === issue.key);
    const kind = issueLinearKind(issue), count = own.filter(working).length, live = own.some(active);
    // Sorted by what the panes do now: a 'working' issue without a working pane waits, a waiting one with one works.
    const sortState = issue.state === 'working' && !count ? 'waiting' : issue.state === 'waiting' && count ? 'working' : issue.state;
    const entry = { issue, own, kind, working: count, index, state: sortState };
    if (kind === 'closed' && !live) { if (doneDay(issue) === today) done.push(entry);else filtered++; }
    else if (kind === 'unstarted' && !live) filtered++;
    else main.push(entry);
  });
  const build = (entry, section) => ({ issue: entry.issue, section, kind: entry.kind, working: entry.working,
    ...foldUnknown(entry.own, unknown, expandedParents) });
  const groups = main.sort(byState).map(entry => build(entry, 'main'));
  const unassigned = agents.filter(agent => !bucket(agent));
  if (unassigned.length) groups.push({ issue: null, section: 'main', kind: null, working: unassigned.filter(working).length, ...treeAgents(unassigned, expandedParents) });
  if (doneExpanded) groups.push(...done.sort(byState).map(entry => build(entry, 'done')));
  filtered += doneExpanded ? 0 : done.length;
  return { grouped: true, groups, ...leads, agents: groups.flatMap(group => group.agents), hidden: groups.reduce((sum, group) => sum + group.hidden, 0),
    ...empty, issuesFiltered: filtered, doneFold: done.length ? { count: done.length, expanded: doneExpanded } : null,
    rowMeta: new Map([...leadTree.rowMeta, ...parkedTree.rowMeta, ...groups.flatMap(group => [...group.rowMeta])]), folds: groups.flatMap(group => group.folds) };
}

const sameReferences = (a, b) => a?.length === b.length && b.every((value, index) => value === a[index]);
const sameMapReferences = (a, entries) => a?.size === entries.length && entries.every(([key, value]) => a.get(key) === value);
const copyNavigation = (nav, target) => nav ? { [target]: nav[target], machine: nav.machine } : null;
function copyDisplayAgent(agent) {
  return {
    id: agent.id, family: agent.family, title: agent.title, stage: agent.stage, status: agent.status,
    issue: agent.issue, closing: agent.closing ? { step: agent.closing.step, blocked_reason: agent.closing.blocked_reason,
      ...(owns(agent.closing, 'memory') ? { memory: copyMemory(agent.closing.memory) } : {}) } : null,
    tooltip_addr: null, nav: copyNavigation(agent.nav, 'pane_id'),
    ...(owns(agent, 'parent_id') ? { parent_id: agent.parent_id } : {}),
    ...(owns(agent, 'subagent_kind') ? { subagent_kind: agent.subagent_kind } : {}),
    ...agentExtras(agent),
  };
}
function copyDisplaySpace(space, agents) {
  return {
    id: space.id, name: space.name, bundle: space.bundle, computer: space.computer, nav: copyNavigation(space.nav, 'space_id'),
    share: space.share ? { computer: space.share.computer, kind: space.share.kind, ...(space.share.kind === 'agent' ? { agent_id: space.share.agent_id } : {}) } : null,
    slack: space.slack ? { channel: space.slack.channel } : null,
    work: space.work ? { tool: space.work.tool, key: space.work.key, open: space.work.open,...(owns(space.work,'name')?{name:space.work.name}:{}),...(owns(space.work,'url')?{url:space.work.url}:{}) } : null,
    issues: copyIssues(space.issues),
    memory: cleanSpaceMemory(space.memory), agents,
    ...(space.role_group ? { role_group: { id: space.role_group.id, label: space.role_group.label } } : {}),
    ...(space.alerts ? { alerts: copySpaceAlerts(space.alerts) } : {}),
    ...(owns(space, 'issue_catalog') ? { issue_catalog: space.issue_catalog ? {
      week: copyIssues(space.issue_catalog.week), milestone: copyIssues(space.issue_catalog.milestone), all: copyIssues(space.issue_catalog.all),
      ...catalogSource(space.issue_catalog),
      import_request: space.issue_catalog.import_request ? { ...space.issue_catalog.import_request } : null,
      ...(owns(space.issue_catalog, 'milestones') ? { milestones: space.issue_catalog.milestones.map(item => ({ id: item.id, name: item.name,
        ...(owns(item, 'due') ? { due: item.due } : {}), ...(owns(item, 'progress') ? { progress: item.progress } : {}),
      })) } : {}),
      ...(owns(space.issue_catalog, 'cache') ? { cache: copyCatalogCache(space.issue_catalog.cache) } : {}),
      ...(owns(space.issue_catalog, 'updated_at') ? { updated_at: space.issue_catalog.updated_at } : {}),
      ...(owns(space.issue_catalog, 'results') ? { results: space.issue_catalog.results.map(item => ({ id: item.id, space: item.space, status: item.status, keys: [...item.keys], message: item.message,
        ...(owns(item, 'action') ? { action: item.action } : {}), ...(owns(item, 'code') ? { code: item.code } : {}),
      })) } : {}),
    } : null } : {}),
  };
}
function copyDisplayMetadata(feed) {
  return {
    v: feed.v, at: feed.at, reduced_motion: feed.reduced_motion,
    ...(feed.repo_activity?{repo_activity:cleanRepositoryGraph(feed.repo_activity,new Set(feed.spaces.flatMap(space=>space.agents.map(agent=>agent.id))))}:{}),
    ...(feed.repo_flow?{repo_flow:feed.repo_flow}:{}),
    ...(feed.asks?{asks:feed.asks.map(ask=>({...ask}))}:{}),
    computers: feed.computers.map(computer => ({ id: computer.id, name: computer.name, linked: computer.linked, bundle: computer.bundle, traffic: { ...computer.traffic } })),
    links: feed.links.map(link => ({ a: link.a, b: link.b, kind: link.kind })),
    events: feed.events.map(event => ({ id: event.id, at: event.at, kind: event.kind, from: event.from, to: event.to, label: event.label,
      ...(typeof event.animate==='boolean'?{animate:event.animate}:{}),
      ...(owns(event, 'allocation') ? { allocation: event.allocation ? { kind: event.allocation.kind, count: event.allocation.count } : null } : {}),
      ...(owns(event, 'step') ? { step: event.step } : {}),
      ...(owns(event, 'memory') ? { memory: copyMemory(event.memory) } : {}),
    })),
  };
}

// Project a sanitized immutable snapshot into reusable display entities. The
// signatures contain display content only; they never interpret an opaque ID.
// Per-space groups are recomputed only for changed content or a changed final
// closing-tag visibility, rather than on each redraw or animation boundary.
export function projectPanelFeed(feed, previous = null, { includeClosedIds = new Set(), expandedIssueSpaces = new Set(), expandedParents = new Set(), now = Date.now() } = {}) {
  // The 오늘 마무리 fold depends on this computer's day, so a new day recomputes the groups.
  const today = localDay(now);
  if (!feed) return null;
  const old = previous?._cache;
  const retainedKey = closedIds => JSON.stringify([...includeClosedIds].filter(id => closedIds.has(id)).sort());
  const expansionKey = (spaceIds, agentIds) => JSON.stringify([[...expandedIssueSpaces].filter(id => spaceIds.has(id)).sort(), [...expandedParents].filter(id => agentIds.has(id)).sort()]);
  if (old?.input === feed && old.today === today && old.retained === retainedKey(old.closedIds) && old.expansion === expansionKey(old.spaceIds, old.agentIds)) {
    return { ...previous, stats: { agentsChanged: 0, agentsReused: previous.agents.size, spacesChanged: 0, spacesReused: previous.spaces.length, groupsComputed: 0, groupsReused: previous.groups.size, signaturesComputed: 0 } };
  }
  const agents = new Map(), spaces = new Map(), groupEntries = [], agentEntries = [];
  const closedIds = new Set();
  const stats = { agentsChanged: 0, agentsReused: 0, spacesChanged: 0, spacesReused: 0, groupsComputed: 0, groupsReused: 0, signaturesComputed: 0 };
  const projectedSpaces = feed.spaces.map(space => {
    const projectedAgents = space.agents.map(agent => {
      const signature = JSON.stringify(agent);
      stats.signaturesComputed++;
      const before = old?.agents.get(agent.id);
      const value = before?.signature === signature ? before.value : copyDisplayAgent(agent);
      stats[value === before?.value ? 'agentsReused' : 'agentsChanged']++;
      agents.set(agent.id, { signature, value });
      agentEntries.push([agent.id, value]);
      if (value.closing?.step === 4 && !value.closing.blocked_reason) closedIds.add(value.id);
      return value;
    });
    const signature = JSON.stringify(space);
    stats.signaturesComputed++;
    const before = old?.spaces.get(space.id);
    const value = before?.signature === signature ? before.value : copyDisplaySpace(space, projectedAgents);
    stats[value === before?.value ? 'spacesReused' : 'spacesChanged']++;
    const retained = projectedAgents.filter(agent => agent.closing?.step === 4 && includeClosedIds.has(agent.id)).map(agent => agent.id).sort();
    const visibility = JSON.stringify([retained, expandedIssueSpaces.has(space.id), projectedAgents.filter(agent => expandedParents.has(agent.id)).map(agent => agent.id).sort(), today]);
    const groups = before?.value === value && before.visibility === visibility ? before.groups : agentGroups(value, { includeClosedIds, expandedIssueSpaces, expandedParents, today });
    stats[groups === before?.groups ? 'groupsReused' : 'groupsComputed']++;
    spaces.set(space.id, { signature, value, visibility, groups });
    groupEntries.push([space.id, groups]);
    return value;
  });
  const stableSpaces = sameReferences(previous?.spaces, projectedSpaces) ? previous.spaces : projectedSpaces;
  const metadata = JSON.stringify({ ...feed, spaces: undefined });
  stats.signaturesComputed++;
  const stableFeed = old?.metadata === metadata
    ? stableSpaces === previous.spaces ? previous.feed : { ...previous.feed, spaces: stableSpaces }
    : { ...copyDisplayMetadata(feed), spaces: stableSpaces };
  return {
    feed: stableFeed, spaces: stableSpaces,
    agents: sameMapReferences(previous?.agents, agentEntries) ? previous.agents : new Map(agentEntries),
    groups: sameMapReferences(previous?.groups, groupEntries) ? previous.groups : new Map(groupEntries), stats,
    _cache: { agents, spaces, metadata, input: feed, today, closedIds, retained: retainedKey(closedIds), spaceIds: new Set(spaces.keys()), agentIds: new Set(agents.keys()), expansion: expansionKey(new Set(spaces.keys()), new Set(agents.keys())) },
  };
}

export function createPanelProjection() {
  let previous = null;
  return { project(feed, options) { previous = projectPanelFeed(feed, previous, options); return previous; }, reset() { previous = null; } };
}

export function panelEventLabel(event){
  // Mockup ㉑: «일 나누기 · N개» only when one task is split into several; one assignment
  // keeps the producer's own words («일 맡김»).
  if(event.kind==='assign')return event.allocation?.count>1?`일 나누기 · ${event.allocation.count}개`:event.label||'일 맡김';
  if(event.kind==='spawn')return '새 에이전트';
  if(event.label)return event.label;
  if(event.allocation?.kind==='new')return '조정: 새로 열어 맡김';
  if(event.allocation?.kind==='existing')return event.allocation.count>1?`계획: 일 ${event.allocation.count}개로 나눔`:'조정: 일 맡김';
  return {assign:'조정: 일 맡김',spawn:'조정: 새로 열어 맡김',review_request:'검수 요청',verdict:'검수 완료',accept:'수락',resume:'다시 작업 중',error:'작업 오류',
    close_step:['','보고 작성','경험·결정 저장','기억함 제안','닫힘'][event.step]||'닫기 진행'}[event.kind]||'';
}

// Pass the returned state back as previous. The initial snapshot is a watermark,
// so reopening a sidebar never replays old sends or old stage changes.
export function panelEventStates(feed, now, { previous = null, motion = true } = {}) {
  const animate = motion && feed?.reduced_motion !== true;
  const incoming = feed?.events ?? [];
  const seen = new Set(previous?.seen ?? incoming.map(event => event.id));
  const pending = new Map(previous?.pending ?? []);
  const agentStages=new Map(),stageNames=['대기','배분 중','작업 중','검수 중','수락 대기','수락됨'];  // 완료 is the cleanup target only (agentState)
  let stageRevision=previous?.stageRevision||0,bundleRevision=previous?.bundleRevision||0,overflow=previous?.overflow||0;
  for(const agent of (feed?.spaces||[]).flatMap(space=>space.agents)){
    const rv=agent.role_view;
    const closed=agent.state==='closed'||agent.closing?.step===4;
    const signature=closed?JSON.stringify(['closed']):rv?JSON.stringify(['rv',rv.state,agent.closing?.step||0]):JSON.stringify([agent.stage,agent.closing?.step||0]);
    agentStages.set(agent.id,signature);
    if(previous?.agentStages?.has(agent.id)&&previous.agentStages.get(agent.id)!==signature){
      const label=closed?'닫힘':agent.closing?['','보고 작성','경험·결정 저장','기억함 제안','닫힘'][agent.closing.step]:rv?rv.label:stageNames[agent.stage];
      const event={id:`stage-${++stageRevision}`,kind:'stage_change',from:agent.id,to:null,label,sourceAt:now,at:now,routeAt:now,drawRoute:false};
      pending.set(event.id,event);
    }
  }
  for (const event of incoming) {
    if (seen.has(event.id)) {
      // Corrections can revoke a route, but never replay an old ID.
      if(event.animate===false||!event.from||!event.to){
        const old=pending.get(event.id);if(old)pending.set(event.id,{...old,drawRoute:false});
        // A folded send is revoked out of its bundle: fewer, or none left to draw.
        for(const [key,item] of pending){
          if(!item.bundle||!item.ids.includes(event.id))continue;
          const ids=item.ids.filter(id=>id!==event.id);
          if(ids.length)pending.set(key,{...item,ids,count:ids.length,label:`메시지 +${ids.length}`});else pending.delete(key);
        }
      }
      continue;
    }
    seen.add(event.id);
    // Polling can observe a send well after its source timestamp. Start native
    // transitions on first observation so the packet's initial phase is drawn.
    const label=panelEventLabel(event);
    const route=event.animate!==false&&event.from&&event.to&&event.from!==event.to;
    if(!route&&!label)continue;
    let routeAt=now,routeLane=0,drawRoute=Boolean(route);
    if(event.kind==='message'&&route&&animate){
      // Everything still waiting or travelling, bundles included, so a later send
      // never overtakes an earlier one. Only single messages count toward the cap.
      const lineup=[...pending.values()].filter(item=>item.kind==='message'&&item.drawRoute&&item.routeAt+MESSAGE_TIMING.packetMs>now)
        .sort((a,b)=>a.routeAt-b.routeAt);
      const slot=()=>{
        const last=lineup.at(-1);let at=Math.max(now,last?last.routeAt+MESSAGE_ROUTE.gapMs:now);
        const free=[0,1].map(lane=>Math.max(now,...lineup.filter(item=>item.routeLane===lane).map(item=>item.routeAt+MESSAGE_ROUTE.laneMs)));
        const lane=free[0]<=free[1]?0:1;return {at:Math.max(at,free[lane]),lane};
      };
      if(lineup.filter(item=>!item.bundle).length>=MESSAGE_ROUTE.queue){
        // Bounded: an overflowing send joins the not-yet-started bundle of the
        // same sender and receiver (one entry, a count), drawn after the queue.
        const open=lineup.find(item=>item.bundle&&item.from===event.from&&item.to===event.to&&item.routeAt>now);
        if(open){
          if(open.ids.length>=MESSAGE_ROUTE.bundleIds){overflow++;continue;}
          const ids=[...open.ids,event.id];pending.set(open.id,{...open,ids,count:ids.length,label:`메시지 +${ids.length}`,lastSourceAt:event.at});continue;
        }
        // The cap counts every bundle still held, arrived (ping, fade) included,
        // so at most bundles x bundleIds IDs are ever kept.
        let held=0;for(const item of pending.values())if(item.bundle)held++;
        if(held>=MESSAGE_ROUTE.bundles){overflow++;continue;}
        const {at,lane}=slot(),id=`bundle-${++bundleRevision}`;
        pending.set(id,{id,kind:'message',bundle:true,ids:[event.id],count:1,from:event.from,to:event.to,label:'메시지 +1',
          sourceAt:event.at,lastSourceAt:event.at,at,routeAt:at,routeLane:lane,drawRoute:true});
        continue;
      }
      ({at:routeAt,lane:routeLane}=slot());
    }
    pending.set(event.id,{...event,label,sourceAt:event.at,at:now,routeAt,routeLane,drawRoute});
  }
  const active = [], tags = new Map(), spawning = new Set(), packets = [], connections = [];
  const endpointComputers=new Map(),agentIDs=new Set(),computerNames=new Map((feed?.computers||[]).map(c=>[c.id,c.name]));
  for(const computer of feed?.computers||[])endpointComputers.set(computer.id,computer.id);
  for(const space of feed?.spaces||[]){endpointComputers.set(space.id,space.computer);for(const agent of space.agents){agentIDs.add(agent.id);endpointComputers.set(agent.id,space.computer);}}
  let nextAt = null;
  const wake = at => { if (at > now && (nextAt === null || at < nextAt)) nextAt = at; };
  for (const [key, event] of pending) {
    const elapsed = now - event.at;
    const timing=event.kind==='message'?MESSAGE_TIMING:PANEL_TIMING;
    const routeAt=event.routeAt??event.at,routeElapsed=now-routeAt;
    const sourceComputer=endpointComputers.get(event.from),targetComputer=endpointComputers.get(event.to);
    const incoming=event.kind==='message'&&event.drawRoute!==false&&event.animate!==false&&agentIDs.has(event.to)
      &&sourceComputer&&targetComputer&&sourceComputer!==targetComputer?computerNames.get(sourceComputer):null;
    const incomingAt=routeAt+(animate?timing.packetMs:0);
    const end = event.kind==='stage_change'?event.at+PANEL_TIMING.tagMs
      :Math.max(event.label?event.at+PANEL_TIMING.tagMs:0,routeAt + timing.packetMs + timing.pingMs + timing.coolMs,incoming?incomingAt+PANEL_TIMING.tagMs:0);
    if (now >= end) { pending.delete(key); continue; }
    if (elapsed < 0) { wake(event.at); continue; }
    active.push({ ...event, elapsed });
    if (event.label && elapsed < PANEL_TIMING.tagMs) {
      const target = event.kind === 'spawn' ? event.to : event.from;
      const old = tags.get(target);
      if (target && (!old || old.sourceAt < event.sourceAt || (old.sourceAt === event.sourceAt && old.at <= event.at))) tags.set(target, { ...event, elapsed });
      wake(event.at + PANEL_TIMING.tagMs);
    }
    // A message whose sender is no agent row (the producer had no caller: null,
    // or only its space / computer) is never drawn as some agent's send. Its
    // receiver says the sender is unconfirmed.
    if(event.kind==='message'&&!incoming&&agentIDs.has(event.to)&&!agentIDs.has(event.from)&&elapsed<PANEL_TIMING.tagMs){
      const old=tags.get(event.to);
      if(!old||old.sourceAt<=event.sourceAt)tags.set(event.to,{...event,id:`unconfirmed-${event.id}`,label:'← 발신 미확인',elapsed});
      wake(event.at+PANEL_TIMING.tagMs);
    }
    if(incoming){
      if(now>=incomingAt&&now<incomingAt+PANEL_TIMING.tagMs)tags.set(event.to,{...event,id:`incoming-${event.id}`,label:`← ${incoming}`,elapsed:now-incomingAt});
      wake(incomingAt);wake(incomingAt+PANEL_TIMING.tagMs);
    }
    if (event.animate!==false && (event.kind === 'spawn'||event.allocation?.kind==='new') && event.to && elapsed < PANEL_TIMING.tagMs) {
      spawning.add(event.to);
      if(animate)wake(event.at+PANEL_TIMING.startMs);
    }
    if (event.drawRoute!==false&&event.animate!==false&&event.from&&event.to&&['message', 'assign', 'spawn', 'memory'].includes(event.kind)) {
      if(routeElapsed<0){wake(routeAt);wake(end);continue;}
      connections.push({ ...event, at:routeAt,elapsed:routeElapsed, phase: 'static' });
      if (animate) {
        const phase = routeElapsed < timing.startMs ? 'start' : routeElapsed < timing.packetMs ? 'travel' : routeElapsed < timing.packetMs + timing.pingMs ? 'ping' : 'fade';
        packets.push({ ...event, observedAt:event.at,at:routeAt,elapsed:routeElapsed,phase, travelMs: timing.packetMs - timing.startMs, progress: Math.max(0, Math.min(1, (routeElapsed - timing.startMs) / (timing.packetMs - timing.startMs))) });
        wake(phase === 'start' ? routeAt + timing.startMs : phase === 'travel' ? routeAt + timing.packetMs : phase === 'ping' ? routeAt + timing.packetMs + timing.pingMs : end);
      }
    }
    wake(end);
  }
  return { seen: [...seen].slice(-4096), pending: [...pending], active, tags, spawning, packets, connections, nextAt, motion: animate,agentStages,stageRevision,bundleRevision,overflow };
}
