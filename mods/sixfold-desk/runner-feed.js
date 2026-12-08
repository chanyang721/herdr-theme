import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { appHome, exec, window } from 'herdr';
import { subscribeJsonFile } from './panel-io.js';

const ACTIVE = new Set(['queued', 'running', 'verifying', 'reviewing']);

function userHomeDir() {
  const base = String(appHome() || '').replace(/\\/g, '/').replace(/\/+$/, '');
  return base.replace(/\/\.config\/herdr-app$/i, '');
}

export function runnerIndexPath() {
  const base = String(appHome() || '').replace(/\\/g, '/').replace(/\/+$/, '');
  return `${base}/data/sixfold/runner-v2.json`;
}

function openExternalUrl(url) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return;
  const isWin = (typeof window === 'function' && window()?.platform === 'windows') || /^[A-Za-z]:\//.test(userHomeDir());
  try {
    if (isWin) exec('cmd.exe', ['/c', 'start', '', url]);
    else exec('open', [url]);
  } catch { /* ignore */ }
}

export function watchRunnerFeed(view, cx) {
  view.runnerRuns = [];
  const stop = subscribeJsonFile(cx, runnerIndexPath(), snapshot => {
    const list = snapshot.status === 'ready' && Array.isArray(snapshot.value?.runs)
      ? snapshot.value.runs.slice(0, 6)
      : [];
    const sig = JSON.stringify(list);
    if (sig === view._runnerFeedSig) return;
    view._runnerFeedSig = sig;
    view.runnerRuns = list;
    if (view.sidebarVisible !== false) {
      if (view.invalidateSidebar) view.invalidateSidebar();
      else cx.notify();
    }
  });
  (view.fileSubscriptions ??= []).push(stop);
  return stop;
}

const STATUS_META = {
  queued:      { dot: '○', ko: '대기', en: 'queued' },
  running:     { dot: '●', ko: '구현', en: 'impl' },
  verifying:   { dot: '●', ko: '테스트', en: 'test' },
  reviewing:   { dot: '●', ko: '리뷰', en: 'review' },
  pr_ready:    { dot: '✓', ko: 'PR', en: 'PR' },
  verified:    { dot: '✓', ko: '통과', en: 'ok' },
  needs_human: { dot: '!', ko: '확인', en: 'check' },
  failed:      { dot: '!', ko: '실패', en: 'fail' },
};

function toneColor(status, t) {
  if (ACTIVE.has(status)) return t.working || t.accent;
  if (status === 'pr_ready' || status === 'verified') return t.done || t.ansi2 || t.accent;
  if (status === 'needs_human' || status === 'failed') return t.blocked || t.accent;
  return t.muted;
}

export function runnerSection(runs, t, lang = 'ko') {
  if (!Array.isArray(runs) || runs.length === 0) return null;
  const activeCount = runs.filter(r => ACTIVE.has(r.status)).length;
  const title = lang === 'ko'
    ? `RUNNER V2${activeCount ? ` · 실행 ${activeCount}` : ''}`
    : `RUNNER V2${activeCount ? ` · ${activeCount} active` : ''}`;

  return v_flex().id('sf-runner-v2').flex_none().px(7).pb(6).gap(3)
    .child(div().px(5).pt(8).pb(3).text_size(10).font_bold().text_color(t.dim).child(title))
    .children(runs.map(r => {
      const meta = STATUS_META[r.status] || { dot: '·', ko: r.status || '', en: r.status || '' };
      const color = toneColor(r.status, t);
      const badge = lang === 'ko' ? meta.ko : meta.en;
      const tip = [
        `${r.repo} · ${r.run_id}`,
        r.branch ? `branch: ${r.branch}` : '',
        `status: ${r.status}${r.review_rounds ? ` (review ${r.review_rounds}r)` : ''}`,
        r.task || '',
        r.pr_url ? `PR (클릭하여 열기): ${r.pr_url}` : '',
        r.block_reason ? `사유: ${r.block_reason}` : '',
      ].filter(Boolean).join('\n');
      return h_flex().id(`sf-runner-${r.run_id}`).h(28).flex_none().px(7).gap(6).items_center().rounded(4)
        .bg(t.surface).hover(s => s.bg(t.hover)).tooltip(tip)
        .when(Boolean(r.pr_url), el => el.cursor_pointer().on_click(() => openExternalUrl(r.pr_url)))
        .child(div().flex_none().text_size(10).font_bold().text_color(color).child(meta.dot))
        .child(div().flex_none().px(4).rounded(3).bg(t.chrome).text_size(9).text_color(t.muted).child(String(r.repo || '').slice(0, 12)))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.foreground).child(r.task || r.run_id))
        .child(div().flex_none().px(4).rounded(3).text_size(9).font_bold().text_color(color).child(badge));
    }));
}
