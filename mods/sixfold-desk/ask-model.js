// Generic local cards and configured command prefixes. No producer-specific policy.
export const KIND_WORDS = {
  ko: { permission: '권한', question: '질문', plan: '계획', title: '확인 대기 카드', failed: '응답 실패' },
  en: { permission: 'Permission', question: 'Question', plan: 'Plan', title: 'Cards waiting', failed: 'Action failed' },
};
const KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const key = value => typeof value === 'string' && KEY.test(value);
const REQUEST = /^[a-z0-9][a-z0-9-]{0,95}$/;
const text = value => typeof value === 'string' && value.length > 0 && !/[\0\r\n]/.test(value);
// Question and option text may span lines (a question often carries its reasons
// on separate lines); only a NUL makes it unusable.
const prose = value => typeof value === 'string' && value.trim().length > 0 && !value.includes('\0');
const absolute = value => /^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(value);
const MAX_CUSTOM_LEN = 2000;
const MAX_REPLY_LEN = 4000;
const CONTROL_CHAR = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/;

export function bridgeFrom(source) {
  let data;
  try { data = typeof source === 'string' ? JSON.parse(source || 'null') : source; } catch { return null; }
  if (!text(data?.python) || !text(data?.script) || !absolute(data.script)) return null;
  if (data.args !== undefined && (!Array.isArray(data.args) || data.args.some(a => typeof a !== 'string' || a.includes('\0')))) return null;
  return { python: data.python, script: data.script, args: [...(data.args ?? [])] };
}
export function questionsOf(card) {
  return (Array.isArray(card?.questions) ? card.questions : []).filter(q => q && key(q.id) && prose(q.title)).map(q => ({
    id: q.id, title: q.title, multi: q.multi === true,
    options: (Array.isArray(q.options) ? q.options : []).filter(o => o && key(o.id) && prose(o.label)).map(o => ({
      id: o.id, label: o.label,
      ...(prose(o.description) ? { description: o.description.trim().slice(0, 200) } : {}),
    })),
  }));
}
// Server actions are the sole execution contract: preserve every valid action,
// including text replies (requiresText), deny feedback (allowsMessage), and dismiss.
export function actionsOf(card) {
  return (Array.isArray(card?.actions) ? card.actions : []).filter(a => a && key(a.id) && text(a.label)).map(a => ({
    id: a.id, label: a.label,
    requiresAnswers: a.requiresAnswers === true,
    requiresText: a.requiresText === true,
    allowsMessage: a.allowsMessage === true,
    autoSubmit: a.autoSubmit === true,
    primary: a.primary === true,
  }));
}
export function presentationOf(card) {
  const raw = card?.presentation;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const facts = (Array.isArray(raw.facts) ? raw.facts : [])
    .filter(f => f && text(f.label) && prose(f.value))
    .slice(0, 6)
    .map(f => ({ label: f.label.slice(0, 40), value: f.value.trim().slice(0, 240) }));
  return {
    badge: text(raw.badge) ? raw.badge.slice(0, 60) : null,
    headline: prose(raw.headline) ? raw.headline.trim().slice(0, 300) : null,
    reasonKind: text(raw.reasonKind) ? raw.reasonKind.slice(0, 40) : null,
    facts,
  };
}
// `answerable: false` means the request waits in its own pane (cannot be answered directly
// from the card); server `actions` still govern any allowed card action (e.g. `dismiss`).
// Missing new capability flags (older producer) default strictly to false for rolling safety.
const stamp = value => text(value) && value.length <= 40 ? value : null;
export const byAge = (a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? '');
export function parseAsks(source) {
  let data;
  try { data = typeof source === 'string' ? JSON.parse(source || 'null') : source; } catch { return null; }
  if (data?.schema !== 1 || !Array.isArray(data.cards)) return null;
  const seen = new Set();
  return { cards: data.cards.filter(card => {
    if (!card || !key(card.id) || !text(card.revision) || card.revision.length > 128
      || !text(card.title) || !['permission', 'question', 'plan'].includes(card.kind) || seen.has(card.id)) return false;
    seen.add(card.id); return true;
  }).map(card => {
    const answerable = card.answerable !== false;
    const actions = actionsOf(card);
    return {
      id: card.id, revision: card.revision, kind: card.kind,
      title: card.title,
      detail: typeof card.detail === 'string' ? card.detail : '',
      terminal: text(card.terminal) ? card.terminal : null,
      answerable,
      dismissible: card.dismissible === true && actions.some(a => a.id === 'dismiss'),
      allowCustom: card.allowCustom === true && answerable,
      canReply: (card.canReply === undefined ? actions.some(a => a.requiresText) : card.canReply === true)
        && actions.some(a => a.requiresText),
      createdAt: stamp(card.createdAt),
      questions: questionsOf(card),
      actions,
      presentation: presentationOf(card),
    };
  }).sort(byAge) };
}
export const askFor = (cards, terminal) => (cards ?? []).find(card => card.terminal && card.terminal === terminal) ?? null;
export const detailOf = card => typeof card?.detail === 'string' ? card.detail : '';
export function copyableTextOf(card) {
  const detail = detailOf(card).trim();
  if (detail) return detail;
  const qs = questionsOf(card).map(q => q.title).join('\n\n').trim();
  if (qs) return qs;
  return (card?.presentation?.headline || card?.title || '').trim();
}
export const selectionOf = (selected, id) => Object.hasOwn(selected ?? {}, id) && Array.isArray(selected[id]) ? selected[id] : [];
export function choose(selected, question, option) {
  if (!question.options.some(o => o.id === option)) return {...(selected ?? {})};
  const now = {...(selected ?? {})};
  if (!question.multi) { now[question.id] = [option]; return now; }
  const set = new Set(selectionOf(now, question.id));
  if (set.has(option)) set.delete(option); else set.add(option);
  now[question.id] = question.options.filter(o => set.has(o.id)).map(o => o.id);
  if (!now[question.id].length) delete now[question.id];
  return now;
}
function validCustomText(value, limit = MAX_CUSTOM_LEN) {
  if (typeof value !== 'string') return false;
  const normalized = value.replace(/\r\n?/g, '\n');
  if (CONTROL_CHAR.test(normalized)) return false;
  const trimmed = normalized.trim();
  return trimmed.length > 0 && trimmed.length <= limit;
}
export function complete(card, selected, custom = null) {
  const questions = questionsOf(card);
  const allowCustom = card?.allowCustom === true;
  const customMap = custom && typeof custom === 'object' ? custom : {};
  return questions.length > 0 && questions.every(q => {
    const choices = selectionOf(selected, q.id);
    const hasCustom = allowCustom && Object.hasOwn(customMap, q.id) && customMap[q.id] !== undefined && customMap[q.id] !== null;
    if (hasCustom) return choices.length === 0 && validCustomText(customMap[q.id], MAX_CUSTOM_LEN);
    return Array.isArray(choices) && choices.length > 0 && (q.multi || choices.length === 1)
      && choices.every(id => q.options.some(o => o.id === id));
  });
}
export function actionRequest(card, actionId, selected, requestId, createdAt, extra = null) {
  if (typeof requestId !== 'string' || !REQUEST.test(requestId) || !key(card?.id) || !text(card?.revision)) throw Error('Invalid local action');
  const action = actionsOf(card).find(a => a.id === actionId);
  if (!action) throw Error('Complete the card before sending');
  if (action.id === 'dismiss') {
    return { schema: 1, id: requestId, cardId: card.id, revision: card.revision, action: 'dismiss', createdAt };
  }
  if (action.requiresText) {
    const raw = typeof extra?.text === 'string' ? extra.text : '';
    if (!validCustomText(raw, MAX_REPLY_LEN)) throw Error('Complete the card before sending');
    return { schema: 1, id: requestId, cardId: card.id, revision: card.revision, action: actionId,
      text: raw.replace(/\r\n?/g, '\n').trim(), createdAt };
  }
  const customInput = extra?.custom && typeof extra.custom === 'object' ? extra.custom : null;
  if (action.requiresAnswers && !complete(card, selected, customInput)) throw Error('Complete the card before sending');
  const answers = {};
  const customAnswers = {};
  const allowCustom = card?.allowCustom === true;
  for (const q of questionsOf(card)) {
    const choices = selectionOf(selected, q.id);
    const hasCustom = allowCustom && customInput && Object.hasOwn(customInput, q.id)
      && customInput[q.id] !== undefined && customInput[q.id] !== null;
    if (hasCustom) {
      if (choices.length) throw Error('Invalid option');
      const rawCustom = String(customInput[q.id]);
      if (!validCustomText(rawCustom, MAX_CUSTOM_LEN)) throw Error('Invalid option');
      customAnswers[q.id] = rawCustom.replace(/\r\n?/g, '\n').trim();
      continue;
    }
    if (!Array.isArray(choices) || (!q.multi && choices.length > 1)
      || choices.some(id => !q.options.some(o => o.id === id))) throw Error('Invalid option');
    if (choices.length) answers[q.id] = q.options.filter(o => choices.includes(o.id)).map(o => o.id);
  }
  const req = { schema: 1, id: requestId, cardId: card.id, revision: card.revision, action: actionId, answers, createdAt };
  if (Object.keys(customAnswers).length > 0) req.customAnswers = customAnswers;
  if (action.allowsMessage && typeof extra?.message === 'string') {
    const normalizedMsg = extra.message.replace(/\r\n?/g, '\n');
    if (CONTROL_CHAR.test(normalizedMsg)) throw Error('Invalid message');
    const msg = normalizedMsg.trim();
    if (msg.length > 0) {
      if (msg.length > MAX_CUSTOM_LEN) throw Error('Invalid message');
      req.message = msg;
    }
  }
  return req;
}
export function requestPath(home, id) {
  if (typeof id !== 'string' || !REQUEST.test(id)) throw Error('Invalid request id');
  return `${home.replace(/[\\/]+$/, '')}/data/sixfold/bridge-actions/${id}.json`;
}
export function parseReceipt(stdout, id) {
  try {
    const receipt = JSON.parse(String(stdout ?? '').trim().split(/\r?\n/).filter(Boolean).at(-1) || 'null');
    if (receipt?.schema !== 1 || receipt.id !== id) return null;
    return receipt;
  } catch { return null; }
}
export function acceptedReceipt(stdout, id) {
  const receipt = parseReceipt(stdout, id);
  return Boolean(receipt && ['accepted', 'duplicate'].includes(receipt.status));
}
export function receiptError(stdout, id) {
  const receipt = parseReceipt(stdout, id);
  return typeof receipt?.error === 'string' && KEY.test(receipt.error) ? receipt.error : null;
}
export function touchesCards(paths, directory) {
  const normalized = path => String(path).replace(/\\/g, '/').replace(/\/+$/, '');
  return (paths ?? []).some(path => normalized(path) === normalized(directory)
    || ['cards.json', 'bridge.json'].includes(normalized(path).split('/').at(-1)));
}

export function formatElapsed(createdAt, lang, nowMs = Date.now()) {
  if (!createdAt) return '';
  const ts = Date.parse(createdAt);
  if (!Number.isFinite(ts)) return '';
  const mins = Math.max(0, Math.floor((nowMs - ts) / 60000));
  const ko = lang === 'ko';
  if (mins < 1) return ko ? '방금' : 'just now';
  if (mins < 60) return ko ? `${mins}분 전` : `${mins}m ago`;
  const days = Math.floor(mins / 1440);
  const hours = Math.floor((mins % 1440) / 60);
  const rem = mins % 60;
  if (days > 0) return ko ? `${days}일${hours ? ` ${hours}시간` : ''}째` : `${days}d${hours ? ` ${hours}h` : ''}`;
  return ko ? `${hours}시간${rem ? ` ${rem}분` : ''}째` : `${hours}h${rem ? ` ${rem}m` : ''}`;
}

// Pane-scoped presentation. The sidebar watcher publishes only a summary
// (terminal -> count/kind and a version); pane headers and the popup read it,
// and the popup re-reads the neutral cards file itself when the version moves.
export const SUMMARY_KEY = 'sixfold.asks.summary';
export const ASK_WORDS = {
  ko: {
    open: '열기', close: '닫기', copy: '복사', copied: '복사됨 ✓',
    inPane: '이 요청은 해당 페인에서 직접 확인하거나 답해야 합니다.',
    reasons: {
      waiting_terminal: '대기 시간이 지나 페인 프롬프트로 넘어갔습니다. 그 페인에서 직접 답하세요. 답하면 이 카드는 자동으로 사라집니다.',
      approval_wait: '승인 카드가 필요한 작업입니다. 오케스트레이터가 띄운 승인 카드에서 승인하세요.',
      pane_choice: '그 페인 화면에 선택 창이 열려 있습니다. 페인으로 이동해 답하거나, 이미 처리했다면 확인함으로 닫으세요.',
      turn_question: '그 페인이 확인을 기다리고 있습니다. 페인으로 이동해 확인하거나, 필요 없으면 확인함으로 닫으세요.',
      stall_prompt: '그 페인이 권한·선택 프롬프트에서 멈춰 있습니다. 페인으로 이동해 처리하거나 확인함으로 닫으세요.',
      report_reply: '아래 입력창에 답장을 보내거나 페인으로 이동해 답하세요. 확인만 했다면 확인함으로 닫을 수 있습니다.',
    },
    goPane: '페인으로 이동', paneOnly: '페인에서 답하기',
    customOption: '직접 입력', customPlaceholder: '직접 답변을 입력하세요…',
    replyPlaceholder: '이 페인에 보낼 답장을 입력하세요…',
    denyPlaceholder: '거절 사유 또는 수정 지시 (선택)',
    queue: (i, n) => `${i}/${n} · 오래된 순`,
    closeHint: '닫아도 거절·답변되지 않습니다. 머리줄 버튼이나 왼쪽 목록에서 다시 열 수 있습니다.',
    none: '이 페인에 남은 확인 요청이 없습니다.', loading: '불러오는 중…', loadFailed: '카드를 읽지 못했습니다.',
    refreshFailed: '최신 내용을 읽지 못했습니다 — 아래는 마지막으로 읽은 내용입니다.', retry: '다시 읽기',
    sending: '전송 중…', sent: '응답을 접수했습니다.',
    expired: '처리되었거나 만료된 요청', unconfirmed: '응답 접수를 확인하지 못함 — 에이전트 페인에서 결과를 확인하세요',
    revised: '요청 내용이 바뀌어 선택을 초기화했습니다.', unassigned: '소속 미확인',
    errors: {
      failed: '전송 실패 — 다시 시도하세요',
      changed: '연결 설정이 바뀌었습니다 — 다시 열어 주세요',
      stale: '요청이 바뀌었거나 만료되었습니다 — 최신 내용을 확인하세요',
      incomplete: '모든 질문에 답하거나 내용을 입력한 뒤 보내세요',
      approval_wait: '승인 카드가 필요한 요청이라 여기서는 닫거나 답할 수 없습니다',
      command_text: '/, !, #으로 시작하는 명령 문구는 보낼 수 없습니다',
      invalid_text: '보낼 수 없는 문자열입니다 (빈 글·제어문자·길이 초과)',
      pane_busy: '그 페인이 현재 작업 중이거나 입력창이 비어 있지 않습니다',
      pane_moved: '그 페인이 다른 세션으로 바뀌어 전송하지 않았습니다',
      unconfirmed: '전송 결과를 확인하지 못했습니다 — 페인에서 확인하세요',
      duplicate_text: '방금 보낸 것과 같은 내용이라 다시 보내지 않았습니다',
      custom_not_allowed: '이 카드에서는 직접 입력할 수 없습니다',
    },
    count: n => `${n}건`, more: n => `${n}개 페인 · 목록을 스크롤해 모두 보기`,
  },
  en: {
    open: 'Open', close: 'Close', copy: 'Copy', copied: 'Copied ✓',
    inPane: 'This request needs to be handled directly in its pane.',
    reasons: {
      waiting_terminal: 'This card timed out and moved to its pane prompt. Answer it there; the card clears automatically once settled.',
      approval_wait: 'This task is waiting on a user-approval card raised by the orchestrator.',
      pane_choice: 'A choice prompt is open in that pane. Go to the pane to answer, or dismiss if already handled.',
      turn_question: 'That pane appears to be waiting on you. Go to the pane to check, or dismiss if not needed.',
      stall_prompt: 'That pane is paused on a permission or choice prompt. Go to the pane, or dismiss if already handled.',
      report_reply: 'Type a reply below to send to that pane, go to the pane, or dismiss if no longer needed.',
    },
    goPane: 'Go to pane', paneOnly: 'Answer in pane',
    customOption: 'Custom answer', customPlaceholder: 'Type your answer…',
    replyPlaceholder: 'Type a reply to send to this pane…',
    denyPlaceholder: 'Reason or feedback on deny (optional)',
    queue: (i, n) => `${i}/${n} · oldest first`,
    closeHint: 'Closing does not deny or answer. Reopen it from the pane header or the sidebar.',
    none: 'No requests left for this pane.', loading: 'Loading…', loadFailed: 'Could not read the cards.',
    refreshFailed: 'Could not read the latest — showing the last read.', retry: 'Retry',
    sending: 'Sending…', sent: 'Response accepted.',
    expired: 'Handled or expired', unconfirmed: 'Response not confirmed — check the agent pane',
    revised: 'The request changed; choices were reset.', unassigned: 'Unassigned',
    errors: {
      failed: 'Send failed — try again',
      changed: 'Connection changed — reopen the card',
      stale: 'The request changed or expired — check the latest',
      incomplete: 'Answer every question or enter text before sending',
      approval_wait: 'Waiting on a user-approval card; cannot reply or dismiss here',
      command_text: 'Replies starting with /, !, or # are blocked',
      invalid_text: 'Invalid text (empty, control chars, or too long)',
      pane_busy: 'The target pane is busy or has unsent text',
      pane_moved: 'The pane now runs another session; nothing sent',
      unconfirmed: 'Delivery unconfirmed — check the target pane',
      duplicate_text: 'Identical reply already sent to this card',
      custom_not_allowed: 'Custom input is not allowed on this card',
    },
    count: n => `${n}`, more: n => `${n} panes · scroll the list for all`,
  },
};
export const errorText = (lang, code) => {
  const words = (ASK_WORDS[lang] ?? ASK_WORDS.en).errors;
  return words[code] ?? words.failed;
};
export const guidanceText = (lang, card) => {
  const more = ASK_WORDS[lang] ?? ASK_WORDS.en;
  const rk = card?.presentation?.reasonKind;
  if (rk && more.reasons?.[rk]) return more.reasons[rk];
  return more.inPane;
};
const termKey = card => card?.terminal ?? '';
export function groupAsks(cards) {
  const groups = new Map();
  for (const card of cards ?? []) {
    const key = termKey(card);
    if (!groups.has(key)) groups.set(key, {terminal: card.terminal ?? null, cards: []});
    groups.get(key).cards.push(card);
  }
  return [...groups.values()];
}
export const cardsFor = (cards, terminal) => (cards ?? []).filter(card => termKey(card) === (terminal ?? ''));
// One queue over several panes (a space tab): every card of those panes, oldest first.
export function queueFor(cards, terminals) {
  const wanted = new Set((Array.isArray(terminals) ? terminals : []).map(t => (typeof t === 'string' ? t : '')));
  return (cards ?? []).filter(card => wanted.has(termKey(card))).sort(byAge);
}
// The card to show after a re-read: the one on screen while it is still there, else the oldest.
export function pageAfter(previous, page, next) {
  const id = (previous ?? [])[page]?.id, at = id === undefined ? -1 : (next ?? []).findIndex(card => card.id === id);
  return at >= 0 ? at : 0;
}

// Display requests use opaque feed IDs, not native navigation targets. Only an
// explicit owner attaches a request to a space; names and focus are not hints.
export function spaceAsks(requests, space) {
  if (!key(space) || !Array.isArray(requests)) return [];
  const counts = new Map();
  for (const item of requests) if (key(item?.id)) counts.set(item.id, (counts.get(item.id) ?? 0) + 1);
  return requests.filter(item => item && key(item.id) && counts.get(item.id) === 1
    && Object.hasOwn(item, 'space') && item.space === space).map(item => ({
    id: item.id, space, agent: key(item.agent) ? item.agent : null,
    kind: ['permission', 'question', 'plan'].includes(item.kind) ? item.kind : null,
    title: text(item.title) ? item.title.slice(0, 500) : '',
    answerable: item.answerable !== false, createdAt: stamp(item.created_at),
  })).sort(byAge);
}
export const SPACE_ASK_WIDTH = 45;
export const SPACE_ASK_GAP = 1;
// Bounds and the returned position share the parent's coordinate system. The
// caller reserves the right gutter and updates bounds on layout/scroll changes.
export function spaceAskLayout(bounds) {
  if (!bounds || !['x', 'y', 'w', 'h'].every(k => Number.isFinite(bounds[k])) || bounds.w <= 0 || bounds.h <= 0) return null;
  const left = bounds.x + bounds.w + SPACE_ASK_GAP;
  return Number.isFinite(left) ? {left, top: bounds.y, width: SPACE_ASK_WIDTH, height: bounds.h} : null;
}
function digest(value) {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) { h ^= value.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36);
}
// null cards (no bridge) publish an empty summary: the feature stays hidden.
export function askSummary(cards) {
  const panes = {};
  for (const group of groupAsks(cards)) panes[group.terminal ?? ''] = {n: group.cards.length, kind: group.cards[0].kind};
  // Include terminal, answerable, action ids, and input capabilities so any capability or
  // presentation change immediately wakes an open popup without mutating revision on elapsed time.
  const live = (cards ?? []).map(card => JSON.stringify([
    card.id, card.revision, card.terminal ?? null, card.answerable !== false,
    (card.actions ?? []).map(a => a.id), card.allowCustom === true, card.canReply === true,
    card.presentation?.reasonKind ?? null,
  ])).join('|');
  return {v: live ? digest(live) : '', panes};
}
export function summaryFor(summary, terminal) {
  const pane = summary && typeof summary === 'object' && summary.panes && typeof summary.panes === 'object'
    && Object.hasOwn(summary.panes, terminal ?? '') ? summary.panes[terminal ?? ''] : null;
  return pane && Number.isInteger(pane.n) && pane.n > 0 && ['permission', 'question', 'plan'].includes(pane.kind) ? pane : null;
}
export const clampPage = (page, length) => length > 0 ? Math.min(Math.max(0, Number.isInteger(page) ? page : 0), length - 1) : 0;
// Reconciles the popup's displayed cards with a fresh read: choices for a
// card whose revision moved are dropped, and cards that vanished without our
// own accepted send are reported as handled elsewhere or expired.
export function reconcile(previous, next, choices, sent) {
  const before = new Map((previous ?? []).map(card => [card.id, card.revision]));
  const after = new Map((next ?? []).map(card => [card.id, card.revision]));
  const kept = Object.create(null);
  let revised = false;
  for (const [id, value] of Object.entries(choices ?? {})) {
    if (!after.has(id)) continue;
    if (before.has(id) && before.get(id) !== after.get(id)) { revised = true; continue; }
    kept[id] = value;
  }
  const expired = [...before.keys()].filter(id => !after.has(id) && !(sent ?? new Set()).has(id)).length;
  return {choices: kept, revised, expired};
}
// Popup height in px for one card: enough for its text and options, bounded
// so the popup never covers the whole window (the body scrolls beyond it).
export function popupHeight(card) {
  if (!card) return 420; // opened from a pane header: content unknown, the body scrolls
  const lines = t => Math.max(1, Math.ceil(String(t ?? '').length / 70)) + (String(t ?? '').match(/\n/g)?.length ?? 0);
  const facts = card.presentation?.facts?.length ?? 0;
  let h = 165 + lines(card.presentation?.headline || card.title) * 18
    + (facts ? facts * 22 + 16 : 0)
    + (card.detail ? Math.min(lines(card.detail), 14) * 16 + 18 : 0);
  for (const q of questionsOf(card)) {
    h += 26 + lines(q.title) * 16 + q.options.reduce((sum, o) => sum + 12 + lines(o.label) * 17 + (o.description ? 16 : 0), 0);
    if (card.allowCustom) h += 46;
  }
  if (card.canReply || actionsOf(card).some(a => a.allowsMessage)) h += 46;
  return Math.max(220, Math.min(640, Math.round(h)));
}

// A card from a pane outside the focused space is easy to miss in the sidebar
// list, so its pane's popup opens by itself once. `opened` holds the
// `id:revision` keys already shown this way; closing a popup never reopens
// it, and a revised card counts as new. One pane per call: the rest stay in
// the list and open on later calls. Cards whose space is unknown count as
// elsewhere, cards in the focused space never pop up.
export const askKey = card => `${card.id}:${card.revision}`;
export function autoPopupTarget(cards, opened, spaceOf, focusedSpace) {
  const shown = new Set(opened ?? []);
  for (const group of groupAsks(cards)) {
    if (!group.terminal) continue;
    const space = spaceOf(group.terminal) ?? null;
    if (space !== null && space === (focusedSpace ?? null)) continue;
    const fresh = group.cards.filter(card => !shown.has(askKey(card)));
    if (fresh.length) return {terminal: group.terminal, cards: group.cards, keys: group.cards.map(askKey)};
  }
  return null;
}
// Keep only keys of cards still alive, so the record never grows without bound.
export const prunedOpened = (opened, cards) => {
  const live = new Set((cards ?? []).map(askKey));
  return [...new Set(opened ?? [])].filter(key => live.has(key));
};
