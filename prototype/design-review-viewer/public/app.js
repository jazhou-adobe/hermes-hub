// PROTOTYPE · throwaway (hermes-hub#54). The Command Center's Design Review viewer, rough and clickable.
// One in-memory store (persisted to this page's localStorage), re-rendered as HTML strings. The design frames live in a
// separate layer (#stage-layer) laid over #stage-slot, so re-rendering the panels never reloads a design.
import { seed, blankDraft } from './data.js';

// ---------- store ----------
const LS = 'drproto.v1';
const saved = JSON.parse(localStorage.getItem(LS) || 'null');
const S = saved ?? { db: seed(), ui: {}, proto: { shim: false, bridge: false, popups: false, touch: false, panel: false }, toasts: [] };
S.toasts = [];
let devUp = true;
const persist = () => localStorage.setItem(LS, JSON.stringify({ db: S.db, ui: S.ui, proto: S.proto, toasts: [] }));

const LAYOUTS = ['rail', 'sheet', 'board'];
const VIEWPORTS = [1440, 834, 390];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const key = (s) => `${s.page}/${s.state}`;
const now = () => new Date().toTimeString().slice(0, 5);
const dr = (id) => S.db.reviews.find((r) => r.id === id);
const cur = (r) => r.revisions[r.revisions.length - 1];
const isPending = (r) => cur(r).status === 'pending';

function ui(r) {
  S.ui[r.id] ??= {
    scope: key(r.scopes[0]), viewport: r.source.kind === 'screenshots' ? 390 : 1440, fit: true, theme: 'system', vmode: r.variants ? 'side' : 'single',
    variant: r.variants?.[0].id ?? null, full: false, tab: 'scope', board: true, sheet: 'half', composerVariant: '',
  };
  return S.ui[r.id];
}

// A page/state's verdict as the viewer shows it: the Draft on the pending Revision wins over the carried one.
function verdictOf(r, k) {
  const d = isPending(r) ? cur(r).draft.verdicts[k] : undefined;
  const c = r.verdicts[k];
  if (d !== undefined) return { verdict: d, draft: true, rev: cur(r).n, changed: !!c?.changedIn };
  if (!c) return { verdict: null };
  return { ...c, draft: false, changed: !!c.changedIn };
}
function verdictWords(r, k) {
  const v = verdictOf(r, k);
  if (v.draft && v.verdict) return [v.verdict === 'approve' ? 'success' : 'destructive', `${v.verdict === 'approve' ? 'Approve' : 'Reject'} · draft, Rev ${v.rev}`];
  if (v.draft && !v.verdict) return ['', 'Cleared · draft'];
  if (v.verdict === 'approve') return ['success', `Approved in Rev ${v.rev}`];
  if (v.verdict === 'reject') return ['destructive', `Rejected in Rev ${v.rev}`];
  if (v.changed) return ['warning', `Not reviewed (changed in Rev ${v.changedIn})`];
  return ['', 'Not reviewed'];
}
const approvedCount = (r) => r.scopes.filter((s) => verdictOf(r, key(s)).verdict === 'approve').length;
const threadsFor = (r, k) => r.comments.filter((c) => `${c.page}/${c.state}` === k);
const openCount = (r, k) => threadsFor(r, k).filter((c) => c.status === 'open').length + r.drafts.filter((d) => `${d.page}/${d.state}` === k).length;
const allOpen = (r) => r.comments.filter((c) => c.status === 'open').length;
const isRemoved = (r, k) => r.removed.some((s) => key(s) === k);
const STATUS = { in_review: ['pending', 'In review'], open: ['info', 'Open'], approved: ['success', 'Approved'], rejected: ['destructive', 'Rejected'], closed: ['expired', 'Closed'] };
const badge = (tone, text) => `<span class="hh-badge"${tone ? ` data-tone="${tone}"` : ''}>${esc(text)}</span>`;
const callsign = (r) => `<span class="hh-callsign" data-agent="${r.agent}" title="${esc(r.callsign)}"><span class="hh-callsign-mark" aria-hidden="true"></span><span class="hh-callsign-text">${esc(r.callsign)}</span></span>`;
// A pending Revision's carry entry for a comment: shown as "Agent says …", applied only on Send (#53).
const pendingCarry = (r, id) => (isPending(r) ? cur(r).carry.find((x) => x.comment === id) : null);
const warnBanner = (rev) => (rev.warnings?.length ? `<div class="hh-alert x-add" data-tone="warning" role="status"><span class="hh-badge" data-tone="warning">Root-relative URLs</span><strong>Some files use /… URLs that escape the Revision</strong><div class="hh-body-sm">${rev.warnings.flatMap((w) => w.files).map(esc).join(', ')}: those assets may not load. The Agent got the same warning.</div></div>` : '');

// ---------- routing ----------
function route() {
  const h = location.hash.replace(/^#\/?/, '').split('/');
  if (h[0] === 'review' && dr(h[1])) return { view: 'review', id: h[1] };
  if (h[0] === 'rounds') {
    const r = S.db.reviews.find((x) => x.revisions.some((v) => v.round === h[1]));
    if (r && cur(r).round === h[1]) return { view: 'review', id: r.id };
    if (r) return { view: 'oldrev', id: r.id, n: r.revisions.find((v) => v.round === h[1]).n };
  }
  if (h[0] === 'reviews') return { view: 'reviews' };
  return { view: 'feed' };
}
const go = (hash) => { location.hash = hash; };

// ---------- shell ----------
const app = document.getElementById('app');
const device = document.getElementById('device');
const layer = document.getElementById('stage-layer');

function render() {
  const rt = route();
  const touch = S.proto.touch || matchMedia('(pointer: coarse)').matches;
  document.documentElement.toggleAttribute('data-touch', touch);
  device.toggleAttribute('data-ipad', S.proto.touch);
  const pendingN = S.db.reviews.filter(isPending).length + 1;
  const body = rt.view === 'review' ? viewer(dr(rt.id)) : rt.view === 'reviews' ? reviewsPage() : rt.view === 'oldrev' ? oldRevPage(dr(rt.id), rt.n) : feedPage();
  const inViewer = rt.view === 'review';
  app.innerHTML = `
<header class="hh-app-bar">
  <span class="hh-app-bar-brand">Hub · studio-mac</span>
  <span class="hh-live-value" data-live="true">Pending · ${pendingN}</span>
  <span class="hh-app-bar-spacer"></span>
  <span class="hh-connection" data-state="live" role="status"><span class="hh-connection-lamp" aria-hidden="true"></span><span>Live</span></span>
</header>
<div class="px-shell" data-viewer="${inViewer}">
  ${inViewer ? '' : sideNav(rt)}
  <main id="main" class="px-main">${body}</main>
</div>
${protoPanel(rt)}
${S.dialog ? dialog() : ''}
<div class="px-toasts" role="status" aria-live="polite">${S.toasts.map((t) => `<div class="hh-toast" data-placement="inline">${t}</div>`).join('')}</div>`;
  requestAnimationFrame(syncStage);
}

function sideNav(rt) {
  const live = S.db.reviews.filter((r) => r.status !== 'closed').length;
  return `<nav class="hh-side-nav px-nav" aria-label="Command Center">
  <a href="#/feed" ${rt.view === 'feed' ? 'aria-current="page"' : ''}>Feed<span class="hh-side-nav-count">${S.db.reviews.filter(isPending).length + 1}</span></a>
  <a href="#/reviews" ${rt.view === 'reviews' ? 'aria-current="page"' : ''} class="x-add">Design Reviews<span class="hh-side-nav-count">${live}</span></a>
  <a href="#/feed" aria-disabled="true" title="Not in this prototype">Answered log</a>
  <a href="#/feed" aria-disabled="true" title="Not in this prototype">Agents</a>
  <a href="#/feed" aria-disabled="true" title="Not in this prototype">Settings</a>
</nav>`;
}

// ---------- Feed ----------
function feedPage() {
  const revs = S.db.reviews.filter(isPending).map((r) => ({ r, at: cur(r).received }));
  const items = [{ ordinary: true, at: '13:40' }, ...revs].sort((a, b) => a.at.localeCompare(b.at));
  const quiet = S.db.reviews.filter((r) => !isPending(r) && (r.drafts.length || r.actions.length));
  return `<div class="px-page-head"><h1 class="hh-heading-lg">Feed</h1><span class="hh-mono-sm">${items.length} Rounds in the Feed · arrival order</span></div>
<div class="px-feed">
  <aside class="hh-panel px-index" data-density="compact"><h2 class="hh-heading-md">Feed index</h2><ul class="px-index-list">
    ${items.map((it) => (it.ordinary ? `<li><a class="hh-link" href="#r_7f3a91c0">CLAUDE·api · Error shape for 422 responses</a></li>` : `<li><a class="hh-link" href="#${cur(it.r).round}">${esc(it.r.callsign)} · ${esc(it.r.title)}</a> <span class="hh-mono-sm">Design Review · Rev ${cur(it.r).n}</span></li>`)).join('')}
  </ul></aside>
  <ol class="px-feed-list">${items.map((it) => (it.ordinary ? ordinaryStub() : feedCard(it.r))).join('')}</ol>
</div>
${quiet.length ? `<section class="hh-shelf hh-stack x-add" aria-labelledby="quiet-h"><h2 class="hh-heading-md" id="quiet-h">Design Reviews with unsent Drafts · no Revision pending</h2>
${quiet.map((r) => `<div class="hh-row px-quiet">${callsign(r)}<a class="hh-link" href="#/review/${r.id}">${esc(r.title)}</a>${badge(...STATUS[r.status])}<span class="hh-body-sm">${r.drafts.length + r.actions.length} Draft${r.drafts.length + r.actions.length === 1 ? '' : 's'} · go out with the next Revision's Send</span></div>`).join('')}</section>` : ''}`;
}

function ordinaryStub() {
  return `<li class="hh-strip" id="r_7f3a91c0" data-status="pending"><div class="hh-strip-tab"><span>Pending</span><span class="hh-mono-sm">r_7f3a91c0 · received 13:40</span></div>
<div class="hh-strip-paper"><div class="hh-round"><div class="hh-round-head"><div class="hh-row"><span class="hh-callsign" data-agent="1"><span class="hh-callsign-mark" aria-hidden="true"></span><span class="hh-callsign-text">CLAUDE·api</span></span><span class="hh-mono-sm">api · feat/problem-details</span></div>
<h2 class="hh-strip-header">Error shape for 422 responses</h2><p class="hh-body-sm px-dim">An ordinary Round, for scale. Not interactive in this prototype.</p></div></div></div></li>`;
}

function feedCard(r) {
  const rev = cur(r);
  const m = r.scopes.length;
  return `<li class="hh-strip" id="${rev.round}" data-status="pending"><div class="hh-strip-tab"><span>Pending · Design Review</span><span class="hh-mono-sm">${rev.round} · Rev ${rev.n} · received ${rev.received}</span></div>
<div class="hh-strip-paper"><div class="hh-round">
  <div class="hh-round-head"><div class="hh-row">${callsign(r)}<span class="hh-mono-sm">${esc(r.project)}</span>${badge('pending', 'Waits for you · no policy')}</div>
  <h2 class="hh-strip-header">${esc(r.title)} · Rev ${rev.n}</h2><p class="hh-body hh-measure">${esc(rev.context ?? '')}</p></div>
  ${warnBanner(rev)}
  <div class="px-dq x-add">
    <div class="hh-row"><span class="hh-badge">Design</span>${badge('', r.source.label)}${r.variants ? badge('info', `${r.variants.length} variants`) : ''}
      <span class="hh-mono-sm">${approvedCount(r)} of ${m} approved · ${allOpen(r)} open comment${allOpen(r) === 1 ? '' : 's'}${rev.changed.length ? ` · ${rev.changed.length} changed since Rev ${rev.n - 1}` : ''}${r.drafts.length ? ` · ${r.drafts.length} Draft comment${r.drafts.length === 1 ? '' : 's'}` : ''}</span></div>
    <ul class="px-chips">${r.scopes.map((s) => { const [tone, w] = verdictWords(r, key(s)); const oc = openCount(r, key(s)); return `<li><button type="button" class="hh-chip px-scope-chip" data-act="open-scope" data-dr="${r.id}" data-k="${key(s)}"><span>${esc(key(s))}</span>${badge(tone, w)}${oc ? `<span class="hh-mono-sm">💬 ${oc}</span>` : ''}</button></li>`; }).join('')}
    ${r.removed.map((s) => `<li><button type="button" class="hh-chip px-scope-chip" data-act="open-scope" data-dr="${r.id}" data-k="${key(s)}"><s>${esc(key(s))}</s>${badge('expired', 'Page removed')}</button></li>`).join('')}</ul>
    <div class="hh-row"><a class="hh-button" data-variant="primary" href="#/review/${r.id}">Open viewer</a><span class="hh-body-sm px-dim">Verdicts, the pick, scores and comments are set in the viewer. Feed shows no render (no Hub thumbnails in v1).</span></div>
  </div>
  <div class="hh-answer-bar"><div class="hh-answer-bar-row">
    <button type="button" class="hh-button" data-variant="primary" data-act="send" data-dr="${r.id}">Send Answer</button>
    <button type="button" class="hh-button" data-act="dismiss" data-dr="${r.id}">Dismiss</button>
    <button type="button" class="hh-button" data-act="redirect" data-dr="${r.id}">Redirect</button>
    <span class="hh-app-bar-spacer"></span>
    <button type="button" class="hh-button" data-variant="ghost" data-act="close-dr" data-dr="${r.id}">Close review</button>
  </div></div>
</div></div></li>`;
}

// ---------- Design Reviews list ----------
function reviewsPage() {
  return `<div class="px-page-head"><h1 class="hh-heading-lg">Design Reviews</h1><span class="hh-mono-sm x-add">every Design Review, any status</span></div>
<div class="hh-table-wrap" data-density="compact"><table class="hh-table"><thead><tr><th>Design Review</th><th>Agent</th><th>Status</th><th>Latest</th><th>Approved</th><th>Open comments</th><th>Drafts</th></tr></thead><tbody>
${S.db.reviews.map((r) => `<tr><td><a class="hh-link" href="#/review/${r.id}">${esc(r.title)}</a><div class="hh-mono-sm">${r.id}</div></td><td>${callsign(r)}</td><td>${badge(...STATUS[r.status])}</td><td class="hh-mono-sm">Rev ${cur(r).n} · ${cur(r).status}</td><td class="hh-mono-sm">${approvedCount(r)} of ${r.scopes.length}</td><td class="hh-mono-sm">${allOpen(r)}</td><td class="hh-mono-sm">${r.drafts.length + r.actions.length}</td></tr>`).join('')}
</tbody></table></div>`;
}

// ---------- viewer ----------
function viewer(r) {
  const u = ui(r);
  const rev = cur(r);
  const pend = isPending(r);
  const layout = S.layout;
  const boardMode = layout === 'board' && u.board;
  return `<div class="px-viewer" data-layout="${layout}" data-board="${boardMode}" data-sheet="${u.sheet}" data-full="${u.full}">
<div class="px-vhead">
  <nav class="hh-breadcrumbs" aria-label="Breadcrumb"><ol><li><a class="hh-link" href="#/feed">Feed</a></li><li><a class="hh-link" href="#/reviews">Design Reviews</a></li><li><span aria-current="page">${r.id}</span></li></ol></nav>
  <div class="hh-row"><h1 class="hh-heading-md px-title">${esc(r.title)} · Rev ${rev.n}</h1>${badge(...STATUS[r.status])}${callsign(r)}
  <span class="hh-mono-sm">Rev ${rev.n} · ${rev.round} · ${pend ? `received ${rev.received}` : `${rev.status} ${rev.sentAt ?? ''}`}</span>
  ${r.source.kind === 'dev' ? `<span class="hh-mono-sm">HMR ${r.source.hmr} · ${r.source.sourceRef}</span>` : ''}
  <span class="hh-app-bar-spacer"></span>
  <span class="hh-mono-sm">${approvedCount(r)} of ${r.scopes.length} approved</span>
  <button type="button" class="hh-button" data-variant="ghost" data-size="sm" data-act="close-dr" data-dr="${r.id}" ${r.status === 'closed' ? 'disabled' : ''}>Close review</button></div>
${warnBanner(rev)}
</div>
${layout === 'board' ? '' : scopeNav(r)}
${toolbar(r)}
<div id="stage-slot" class="px-stage-slot" data-dr="${r.id}"></div>
${boardMode ? '' : layout === 'board' ? `<div class="px-boardback"><button type="button" class="hh-button" data-size="sm" data-act="board" data-dr="${r.id}">← Board</button><span class="hh-mono-sm">${esc(u.scope)}</span><button type="button" class="hh-button" data-variant="ghost" data-size="sm" data-act="step" data-d="-1" data-dr="${r.id}">Prev (k)</button><button type="button" class="hh-button" data-variant="ghost" data-size="sm" data-act="step" data-d="1" data-dr="${r.id}">Next (j)</button></div>` : ''}
<aside class="px-panel" aria-label="Feedback">
  ${layout === 'sheet' ? `<div class="px-sheet-handle"><button type="button" class="hh-button" data-variant="ghost" data-size="sm" data-act="sheet" data-dr="${r.id}">${u.sheet === 'peek' ? '▲ Show feedback' : u.sheet === 'half' ? '▲ Expand' : '▼ Collapse'}</button></div>` : ''}
  <div class="hh-tabs" role="tablist">${[['scope', boardMode ? 'Page/states' : `This page/state · ${openCount(r, u.scope)}`], ['overall', 'Overall'], ['history', `History · ${r.revisions.length - (pend ? 1 : 0)}`]].map(([id, l]) => `<button type="button" class="hh-tab" role="tab" aria-selected="${u.tab === id}" data-act="tab" data-tab="${id}" data-dr="${r.id}">${l}</button>`).join('')}</div>
  <div class="px-panel-body">${u.tab === 'overall' ? overallTab(r) : u.tab === 'history' ? historyTab(r) : boardMode ? boardSummary(r) : scopeTab(r)}</div>
  ${answerBar(r)}
</aside>
</div>`;
}

function scopeNav(r) {
  const u = ui(r);
  const pages = [...new Set(r.scopes.map((s) => s.page))];
  const item = (s, removed) => {
    const k = key(s);
    const [tone, w] = removed ? ['expired', 'Page removed'] : verdictWords(r, k);
    const oc = openCount(r, k);
    return `<li><button type="button" class="px-scope" aria-current="${u.scope === k}" data-act="scope" data-k="${k}" data-dr="${r.id}"><span class="px-scope-state">${removed ? `<s>${esc(s.state)}</s>` : esc(s.state)}</span>${badge(tone, w)}${oc ? `<span class="hh-mono-sm" title="open comments and drafts">💬 ${oc}</span>` : ''}</button></li>`;
  };
  return `<nav class="px-scopes" aria-label="Pages and states">
  <div class="px-progress"><span class="hh-mono-sm">${approvedCount(r)} of ${r.scopes.length} approved</span><span class="px-bar"><span style="width:${(100 * approvedCount(r)) / r.scopes.length}%"></span></span></div>
  ${pages.map((p) => `<div class="px-page"><p class="hh-label">${esc(p)}</p><ul>${r.scopes.filter((s) => s.page === p).map((s) => item(s, false)).join('')}</ul></div>`).join('')}
  ${r.removed.length ? `<div class="px-page"><p class="hh-label">Page removed</p><ul>${r.removed.map((s) => item(s, true)).join('')}</ul></div>` : ''}
</nav>`;
}

function toolbar(r) {
  const u = ui(r);
  const shots = r.source.kind === 'screenshots';
  const widths = shots ? r.source.widths[u.scope] ?? [] : VIEWPORTS;
  const seg = (act, opts, val, dis = () => false) => `<div class="px-seg" role="group">${opts.map(([v, l]) => `<button type="button" class="hh-chip" aria-pressed="${String(val) === String(v)}" data-act="${act}" data-v="${v}" data-dr="${r.id}" ${dis(v) ? 'disabled' : ''}>${l}</button>`).join('')}</div>`;
  return `<div class="px-tools" role="toolbar" aria-label="Viewer">
  ${seg('viewport', VIEWPORTS.map((w) => [w, `${w}`]), u.viewport, (w) => shots && !widths.includes(w))}
  ${seg('fit', [['1', 'Fit'], ['0', '100%']], u.fit ? '1' : '0')}
  ${shots ? `<span class="hh-mono-sm">Screenshots: light only, captured at ${widths.join(', ')}</span>` : seg('theme', [['light', '☀ Light'], ['dark', '☾ Dark'], ['system', 'System']], u.theme)}
  ${r.variants ? seg('vmode', [['side', 'Side by side'], ['single', 'One at a time']], u.vmode) : ''}
  ${r.variants && u.vmode === 'single' ? seg('variant', r.variants.map((v) => [v.id, `${v.id} · ${v.label.split(' ')[0]}`]), u.variant) : ''}
  <span class="hh-app-bar-spacer"></span>
  ${S.layout === 'board' && !u.board ? '' : ''}
  <button type="button" class="hh-button" data-size="sm" data-act="full" data-dr="${r.id}">${u.full ? 'Exit full screen (Esc)' : '⤢ Full screen (f)'}</button>
</div>`;
}

function scopeTab(r) {
  const u = ui(r);
  const k = u.scope;
  const pend = isPending(r);
  const rev = cur(r);
  const removed = isRemoved(r, k);
  const v = verdictOf(r, k);
  const [tone, words] = removed ? ['expired', 'Page removed'] : verdictWords(r, k);
  const threads = threadsFor(r, k);
  const open = threads.filter((c) => c.status === 'open');
  const closed = threads.filter((c) => c.status !== 'open');
  const drafts = r.drafts.filter((d) => `${d.page}/${d.state}` === k);
  const rubric = rev.rubric && !r.variants ? rev.rubric : null;
  return `<div class="hh-stack">
  <div class="hh-row"><h2 class="hh-heading-md">${esc(k)}</h2>${badge(tone, words)}${rev.changed.includes(k) ? badge('warning', `Changed in Rev ${rev.n}`) : ''}</div>
  ${removed ? `<div class="hh-alert" data-tone="info"><strong>Page removed in Rev ${rev.n}</strong><div class="hh-body-sm">The Agent's latest Revision has no ${esc(k)}, so there is nothing to render. Its open comments stay here and still go to the Agent.</div></div>` : `
  <section class="px-verdict"><p class="hh-label">Verdict for this page/state</p>
    ${pend ? `<div class="px-seg" role="group"><button type="button" class="hh-chip" aria-pressed="${v.verdict === 'approve'}" data-act="verdict" data-v="approve" data-dr="${r.id}">✓ Approve (a)</button><button type="button" class="hh-chip" aria-pressed="${v.verdict === 'reject'}" data-act="verdict" data-v="reject" data-dr="${r.id}">✕ Reject (r)</button>${v.draft || v.verdict ? `<button type="button" class="hh-chip" data-act="verdict" data-v="" data-dr="${r.id}">Clear</button>` : ''}</div>
    <p class="hh-body-sm px-dim">Doesn't wait on open comments: approve with comments open means "approved with changes".</p>`
    : `<p class="hh-body-sm px-dim">No Revision is pending, so verdicts are read-only. They go with the next Revision.</p>`}
  </section>
  ${rubric && pend ? `<section><p class="hh-label">Scores · ${rubric.scale.min}–${rubric.scale.max}</p>${rubric.criteria.map((c) => scoreRow(r, `${k}|${c.id}`, c.label, rubric.scale)).join('')}</section>` : ''}`}
  <section class="hh-stack"><p class="hh-label">Comments on ${esc(k)} · ${open.length} open</p>
    ${open.map((c) => threadCard(r, c)).join('')}
    ${drafts.map((d) => draftCard(r, d)).join('')}
    ${closed.length ? `<details class="px-closed"><summary class="hh-body-sm">${closed.length} closed</summary>${closed.map((c) => threadCard(r, c)).join('')}</details>` : ''}
    ${removed ? '' : composer(r)}
  </section>
</div>`;
}

function scoreRow(r, id, label, scale) {
  const d = cur(r).draft.scores[id];
  const vals = [];
  for (let i = scale.min; i <= scale.max; i++) vals.push(i);
  return `<div class="px-score"><span class="hh-body-sm">${esc(label)}</span><div class="px-seg">${vals.map((i) => `<button type="button" class="hh-chip px-score-btn" aria-pressed="${d === i}" data-act="score" data-id="${esc(id)}" data-v="${i}" data-dr="${r.id}" title="${esc(scale.labels?.[i] ?? '')}">${i}</button>`).join('')}</div></div>`;
}

function threadCard(r, c) {
  const act = r.actions.find((a) => a.comment === c.id);
  const mine = c.thread[0].by === 'human';
  const carry = pendingCarry(r, c.id);
  const closing = carry && carry.disposition !== 'reply';
  const words = closing ? [carry.disposition === 'resolved' ? 'success' : 'warning', `Agent says ${carry.disposition}`] : { open: ['pending', 'Open'], resolved: ['success', 'Resolved'], declined: ['warning', 'Agent declined'], withdrawn: ['expired', 'Withdrawn'] }[c.status];
  const entries = [...c.thread, ...(carry ? [{ by: 'agent', rev: cur(r).n, action: carry.disposition, text: carry.note }] : [])];
  const asks = c.status === 'open' && entries[entries.length - 1].action === 'reply';
  return `<article class="hh-card px-thread" data-status="${c.status}">
  <div class="hh-row">${badge(...words)}<span class="hh-mono-sm">${c.id} · Rev ${c.created} · ${c.viewport} · ${c.theme}${c.variant ? ` · variant ${c.variant}` : ''}</span>${asks ? badge('info', 'Agent asks') : ''}</div>
  <ol class="px-entries">${entries.map((e) => `<li><span class="hh-mono-sm">${e.by === 'human' ? 'You' : esc(r.callsign)} · Rev ${e.rev} · ${e.action}</span><p class="hh-body-sm">${esc(e.text)}</p></li>`).join('')}</ol>
  ${act ? `<div class="px-draft-act"><span class="hh-badge" data-tone="info">Draft · ${act.action}</span><span class="hh-body-sm">${esc(act.text || '')}</span><button type="button" class="hh-button" data-variant="ghost" data-size="sm" data-act="undo-action" data-c="${c.id}" data-dr="${r.id}">Undo</button></div>`
    : closing || c.status === 'resolved' || c.status === 'declined' ? `${closing ? `<p class="hh-body-sm px-dim">Closes when you Send, unless you reopen it.</p>` : ''}<div class="px-reopen"><textarea class="hh-input" rows="2" placeholder="Why reopen? (goes with it)" data-reopen="${c.id}"></textarea><button type="button" class="hh-button" data-size="sm" data-act="thread" data-a="reopen" data-c="${c.id}" data-dr="${r.id}">Reopen</button></div>`
    : c.status === 'open' && mine ? `<div class="hh-row"><button type="button" class="hh-button" data-variant="ghost" data-size="sm" data-act="thread" data-a="resolve" data-c="${c.id}" data-dr="${r.id}">Resolve</button><button type="button" class="hh-button" data-variant="ghost" data-size="sm" data-act="thread" data-a="withdraw" data-c="${c.id}" data-dr="${r.id}">Withdraw</button>${asks ? `<span class="hh-body-sm px-dim">To answer, write a new comment below.</span>` : ''}</div>` : ''}
</article>`;
}

function draftCard(r, d) {
  return `<article class="hh-card px-thread" data-status="draft"><div class="hh-row">${badge('info', 'Draft')}<span class="hh-mono-sm">${d.viewport ?? ''} ${d.theme ?? ''}${d.variant ? ` · variant ${d.variant}` : ''} · goes out on Send</span><span class="hh-app-bar-spacer"></span><button type="button" class="hh-button" data-variant="ghost" data-size="sm" data-act="del-draft" data-id="${d.id}" data-dr="${r.id}">Delete</button></div>
<textarea class="hh-input" rows="2" data-draft="${d.id}" data-dr="${r.id}">${esc(d.text)}</textarea></article>`;
}

function composer(r) {
  const u = ui(r);
  const ctx = `${S.layout === 'board' && u.board ? 1440 : u.viewport} · ${u.theme === 'system' ? 'system theme' : u.theme}${r.source.kind === 'dev' ? ` · HMR ${r.source.hmr}` : ''}`;
  const defV = r.variants && u.vmode === 'single' ? u.variant : '';
  return `<div class="px-composer"><label class="hh-label" for="composer">New comment on ${esc(u.scope)}</label>
<textarea id="composer" class="hh-input" rows="3" placeholder="Saved as a Draft as you type. Goes out with Send." data-composer="${r.id}">${esc(u.composerText ?? '')}</textarea>
<div class="hh-row">${r.variants ? `<select class="hh-select" data-composer-variant="${r.id}"><option value="">All variants</option>${r.variants.map((v) => `<option value="${v.id}" ${(u.composerVariant || defV) === v.id ? 'selected' : ''}>Variant ${v.id} · ${esc(v.label)}</option>`).join('')}</select>` : ''}
<span class="hh-mono-sm px-dim">stamped: ${ctx}</span><span class="hh-app-bar-spacer"></span><button type="button" class="hh-button" data-size="sm" data-act="add-draft" data-dr="${r.id}">Add comment (c)</button></div></div>`;
}

function boardSummary(r) {
  return `<div class="hh-stack"><p class="hh-body-sm px-dim">Click a tile to open it. Tiles are live, scaled frames at the chosen viewport.</p>
<ul class="px-boardlist">${[...r.scopes, ...r.removed].map((s) => { const k = key(s); const rm = isRemoved(r, k); const [t, w] = rm ? ['expired', 'Page removed'] : verdictWords(r, k); return `<li><button type="button" class="px-scope" data-act="scope" data-k="${k}" data-dr="${r.id}" data-focus="1"><span>${esc(k)}</span>${badge(t, w)}${openCount(r, k) ? `<span class="hh-mono-sm">💬 ${openCount(r, k)}</span>` : ''}</button></li>`; }).join('')}</ul></div>`;
}

function overallTab(r) {
  const rev = cur(r);
  const d = rev.draft;
  const pend = isPending(r);
  const dis = pend ? '' : 'disabled';
  const rubric = rev.rubric;
  return `<div class="hh-stack">
${pend ? '' : `<div class="hh-alert" data-tone="info"><strong>No Revision pending</strong><div class="hh-body-sm">The overall verdict, the pick and scores go with a Revision. Comments written now stay as Drafts on this Design Review.</div></div>`}
<section><p class="hh-label">Overall verdict (optional)</p>
<div class="px-seg">${[['approve', '✓ Approve'], ['reject', '✕ Reject'], ['', 'None']].map(([v, l]) => `<button type="button" class="hh-chip" aria-pressed="${(d.overall ?? '') === v}" data-act="overall" data-v="${v}" data-dr="${r.id}" ${dis}>${l}</button>`).join('')}</div>
<p class="hh-body-sm px-dim">${d.overall === 'approve' ? 'Sends Approved, even with open comments or rejected page/states. Open comments go as changes to make without another look.' : d.overall === 'reject' ? 'Sends Rejected.' : 'No overall verdict: the Design Review goes back to Open (changes requested).'}</p></section>
${r.variants ? `<section><p class="hh-label">Pick</p><div class="px-options">
${r.variants.map((v) => `<label class="hh-option"${cur(r).recommended === v.id ? ' data-recommended="true"' : ''}><input type="radio" name="pick-${r.id}" ${d.pick === v.id ? 'checked' : ''} data-act="pick" data-v="${v.id}" data-dr="${r.id}" ${dis}><span class="hh-option-text"><span class="hh-option-label">${v.id} · ${esc(v.label)}${cur(r).recommended === v.id ? ' · Agent recommends' : ''}</span></span></label>`).join('')}
<label class="hh-option"><input type="radio" name="pick-${r.id}" ${d.pick === 'mix' ? 'checked' : ''} data-act="pick" data-v="mix" data-dr="${r.id}" ${dis}><span class="hh-option-text"><span class="hh-option-label">A mix</span><span class="hh-option-detail">The Agent builds the mix; with an overall approve it does so without another Revision.</span></span></label>
${d.pick === 'mix' ? `<div class="hh-row">${r.variants.map((v) => `<label class="hh-checkbox"><input type="checkbox" ${d.mix.includes(v.id) ? 'checked' : ''} data-act="mix" data-v="${v.id}" data-dr="${r.id}"> ${v.id}</label>`).join('')}</div><textarea class="hh-input" rows="2" placeholder="What to take from each (e.g. A's layout with B's colours)" data-field="pickNote" data-dr="${r.id}">${esc(d.pickNote)}</textarea>` : ''}
<label class="hh-option"><input type="radio" name="pick-${r.id}" ${!d.pick ? 'checked' : ''} data-act="pick" data-v="" data-dr="${r.id}" ${dis}><span class="hh-option-text"><span class="hh-option-label">No pick yet</span></span></label>
</div></section>` : ''}
${rubric ? scoreGrid(r, rubric, dis) : ''}
<section><label class="hh-label" for="rnote">Note to the Agent (Round note)</label><textarea id="rnote" class="hh-input" rows="2" data-field="note" data-dr="${r.id}" ${dis}>${esc(d.note)}</textarea></section>
</div>`;
}

function scoreGrid(r, rubric, dis) {
  const d = cur(r).draft.scores;
  const cols = r.variants ? r.variants.map((v) => [v.id, v.id]) : r.scopes.map((s) => [key(s), key(s)]);
  const opts = (id) => { const o = ['<option value="">–</option>']; for (let i = rubric.scale.min; i <= rubric.scale.max; i++) o.push(`<option ${d[id] === i ? 'selected' : ''}>${i}</option>`); return o.join(''); };
  return `<section><p class="hh-label">Score grid · ${rubric.scale.min}–${rubric.scale.max}${rubric.scale.labels ? ` (${Object.entries(rubric.scale.labels).map(([n, l]) => `${n} ${l}`).join(', ')})` : ''} · ${r.variants ? 'one row per criterion, one column per variant' : 'per page/state'}</p>
<div class="hh-table-wrap px-grid" data-density="compact"><table class="hh-table"><thead><tr><th>Criterion</th>${cols.map(([, l]) => `<th class="hh-mono-sm">${esc(l)}</th>`).join('')}</tr></thead><tbody>
${rubric.criteria.map((c) => `<tr><th scope="row" class="hh-body-sm">${esc(c.label)}</th>${cols.map(([id]) => { const sid = `${id}|${c.id}`; return `<td><select class="hh-select px-cell" data-act="score-sel" data-id="${esc(sid)}" data-dr="${r.id}" ${dis}>${opts(sid)}</select></td>`; }).join('')}</tr>`).join('')}
</tbody></table></div><p class="hh-body-sm px-dim">Every score is optional.</p></section>`;
}

function historyTab(r) {
  const done = r.revisions.filter((v) => v.status !== 'pending').slice().reverse();
  if (!done.length) return `<p class="hh-body-sm px-dim">No earlier Revisions.</p>`;
  return `<div class="hh-stack"><p class="hh-body-sm px-dim">Earlier Revisions show their feedback only. Their renders are not shown again (no visual diff).</p>${done.map((v) => revFeedback(r, v)).join('')}</div>`;
}

function revFeedback(r, v) {
  const next = r.revisions.find((x) => x.n === v.n + 1);
  const s = v.sent;
  return `<article class="hh-card hh-stack"><div class="hh-row"><strong>Rev ${v.n}</strong>${badge(v.status === 'answered' ? 'success' : 'expired', v.status === 'answered' ? `Sent ${v.sentAt}` : v.status === 'superseded' ? 'Superseded' : v.status === 'dismissed' ? 'Dismissed' : v.status)}<a class="hh-link hh-mono-sm" href="#/rounds/${v.round}">${v.round}</a></div>
${s ? `${s.overall ? `<p class="hh-body-sm">Overall: <strong>${s.overall}</strong></p>` : ''}
<ul class="px-hist">${Object.entries(s.verdicts).map(([k, vv]) => `<li>${esc(k)} · ${badge(vv === 'approve' ? 'success' : 'destructive', vv)}</li>`).join('') || '<li class="px-dim">No page/state verdicts</li>'}</ul>
${s.pick ? `<p class="hh-body-sm">Pick: ${esc(typeof s.pick === 'string' ? s.pick : `mix ${s.pick.mix.join('+')}`)}</p>` : ''}
${s.comments.length ? `<p class="hh-body-sm">Comments: ${s.comments.map((id) => { const c = r.comments.find((x) => x.id === id); return c ? `${id} (${esc(c.page)}/${esc(c.state)}: "${esc(c.thread[0].text)}")` : id; }).join('; ')}</p>` : ''}
${s.note ? `<p class="hh-body-sm">Note: “${esc(s.note)}”</p>` : ''}` : v.notSent ? `<p class="hh-body-sm">Not sent: ${esc(v.notSent)}</p>` : ''}
${next?.carry?.length ? `<p class="hh-label">Agent's answer in Rev ${next.n}</p><ul class="px-hist">${next.carry.map((c) => `<li>${c.comment} · ${c.disposition}: ${esc(c.note)}</li>`).join('')}</ul>` : ''}
</article>`;
}

function oldRevPage(r, n) {
  const v = r.revisions.find((x) => x.n === n);
  return `<nav class="hh-breadcrumbs"><ol><li><a class="hh-link" href="#/review/${r.id}">${esc(r.title)}</a></li><li><span aria-current="page">${v.round}</span></li></ol></nav>
<div class="px-page-head"><h1 class="hh-heading-lg">Round detail · Rev ${n}</h1><span class="hh-mono">/rounds/${v.round}</span></div>
<div class="hh-alert" data-tone="info"><strong>Older Revision</strong><div class="hh-body-sm">Its Contents are no longer served once a newer Revision exists (and are pruned after 14 days unless it got an approve). Only its feedback is shown.</div></div>
${revFeedback(r, v)}<p><a class="hh-button" href="#/review/${r.id}">Open the Design Review</a></p>`;
}

function answerBar(r) {
  if (!isPending(r)) {
    const n = r.drafts.length + r.actions.length;
    return `<div class="hh-answer-bar px-abar"><div class="hh-answer-bar-row"><span class="hh-body-sm">${n ? `${n} Draft${n === 1 ? '' : 's'} on this Design Review · go out with the next Revision's Send` : 'No Revision pending.'}</span></div></div>`;
  }
  const t = tally(r);
  return `<div class="hh-answer-bar px-abar"><div class="hh-answer-bar-row">
<span class="hh-mono-sm">${t.verdicts} verdict${t.verdicts === 1 ? '' : 's'} · ${t.newC} new · ${t.acts} thread action${t.acts === 1 ? '' : 's'}${t.pick ? ` · pick ${t.pick}` : ''}${t.overall ? ` · overall ${t.overall}` : ''}</span><span class="hh-app-bar-spacer"></span>
<button type="button" class="hh-button" data-variant="primary" data-act="send" data-dr="${r.id}">Send Answer (⌘↵)</button>
<button type="button" class="hh-button" data-act="dismiss" data-dr="${r.id}">Dismiss</button>
<button type="button" class="hh-button" data-act="redirect" data-dr="${r.id}">Redirect</button></div></div>`;
}

function tally(r) {
  const d = cur(r).draft;
  return {
    verdicts: Object.values(d.verdicts).filter(Boolean).length,
    newC: r.drafts.filter((x) => x.text.trim()).length,
    acts: r.actions.length,
    pick: d.pick === 'mix' ? `mix ${d.mix.join('+') || '?'}` : d.pick,
    overall: d.overall,
    scores: Object.keys(d.scores).length,
  };
}

// ---------- stage (frames) ----------
function frameSrc(r, s, variant) {
  const q = new URLSearchParams();
  if (S.proto.shim) q.set('shim', '1');
  if (S.proto.bridge) q.set('bridge', '1');
  if (S.proto.popups) q.set('popups', '1');
  const qs = q.toString() ? `?${q}` : '';
  if (r.source.token === 'deck') return `/r/deck/deck/${variant.slug}/${s.page}.html${qs}`;
  if (r.source.token === 'dev-tt') return `/r/dev-tt/tt/${s.page}/${s.state}.html${qs}`;
  if (r.source.token === 'bill1') return `/r/bill1/bill/${s.page}/${s.state}.html${qs}`;
  return '';
}
const SANDBOX = () => `allow-scripts allow-forms allow-modals${S.proto.popups ? ' allow-popups' : ''}`;

function stageSpec(r) {
  const u = ui(r);
  const k = u.scope;
  const s = r.scopes.find((x) => key(x) === k);
  if (r.source.kind === 'dev' && !devUp) return { key: `down|${S.retryAt ?? ''}`, html: devDown(r) };
  if (S.layout === 'board' && u.board) {
    const tiles = r.variants ? r.scopes.flatMap((sc) => r.variants.map((v) => ({ sc, v }))) : r.scopes.map((sc) => ({ sc, v: null }));
    if (r.source.kind === 'screenshots') return { key: `board-shots|${r.id}`, html: `<div class="px-board">${r.scopes.map((sc) => `<button type="button" class="px-tile" data-act="scope" data-k="${key(sc)}" data-dr="${r.id}" data-focus="1"><img src="/r/shots1/shots/${sc.page}-${sc.state}-390.svg" alt="${key(sc)}" class="px-tile-img"><span class="px-tile-cap">${esc(key(sc))} ${tileBadge(r, key(sc))}</span></button>`).join('')}</div>` };
    const html = `<div class="px-board" style="--cols:${r.variants ? r.variants.length : 3}">${tiles.map(({ sc, v }) => `<div class="px-tile fr" data-w="board"><button type="button" class="px-tile-hit" data-act="scope" data-k="${key(sc)}" data-variant="${v?.id ?? ''}" data-dr="${r.id}" data-focus="1" aria-label="Open ${key(sc)}${v ? ` variant ${v.id}` : ''}"></button><div class="fr-box"><iframe sandbox="${SANDBOX()}" src="${frameSrc(r, sc, v)}" title="${key(sc)}" tabindex="-1" loading="lazy"></iframe></div><span class="px-tile-cap">${esc(key(sc))}${v ? ` · ${v.id}` : ''} ${tileBadge(r, key(sc))}</span></div>`).join('')}</div>`;
    return { key: `board|${r.id}|${SANDBOX()}|${frameSrc(r, r.scopes[0], r.variants?.[0])}`, html };
  }
  if (!s) return { key: `removed|${k}`, html: `<div class="px-state"><div class="hh-empty-state"><p class="hh-heading-md">Page removed</p><p class="hh-body-sm">${esc(k)} is not in Rev ${cur(r).n}. Nothing to render; its comments stay in the panel.</p></div></div>` };
  if (r.source.kind === 'screenshots') {
    const widths = r.source.widths[k] ?? [390];
    const w = widths.includes(u.viewport) ? u.viewport : widths[0];
    return { key: `shot|${k}|${w}`, html: `<figure class="fr px-shot" data-w="${w}"><figcaption class="px-cap"><span>${esc(k)} · screenshot ${w} px${w !== u.viewport ? ` (not captured at ${u.viewport})` : ''}</span><span class="px-scale hh-mono-sm"></span></figcaption><div class="fr-box"><img src="/r/shots1/shots/${s.page}-${s.state}-${w}.svg" alt="Screenshot of ${esc(k)} at ${w} px"></div></figure>` };
  }
  const variants = r.variants ? (u.vmode === 'side' ? r.variants : r.variants.filter((v) => v.id === u.variant)) : [null];
  const html = `<div class="px-frames" data-n="${variants.length}">${variants.map((v) => `<figure class="fr" data-variant="${v?.id ?? ''}"><figcaption class="px-cap"><span>${v ? `<strong>${v.id}</strong> · ${esc(v.label)}` : esc(k)}</span><span class="px-scale hh-mono-sm"></span>${v && variants.length > 1 ? `<button type="button" class="hh-button" data-variant="ghost" data-size="sm" data-act="solo" data-v="${v.id}" data-dr="${r.id}">One at a time ⤢</button>` : ''}</figcaption><div class="fr-box"><iframe sandbox="${SANDBOX()}" src="${frameSrc(r, s, v)}" title="${esc(r.title)} · ${esc(k)}${v ? ` · ${v.label}` : ''}"></iframe></div></figure>`).join('')}</div>`;
  return { key: `frames|${r.id}|${k}|${variants.map((v) => v?.id).join()}|${SANDBOX()}|${S.proto.shim}|${S.proto.bridge}`, html };
}
const tileBadge = (r, k) => { const [t, w] = verdictWords(r, k); const oc = openCount(r, k); return `${badge(t, w)}${oc ? ` <span class="hh-mono-sm">💬 ${oc}</span>` : ''}`; };

function devDown(r) {
  return `<div class="px-state"><div class="hh-alert" data-tone="warning" role="alert"><span class="hh-badge" data-tone="warning">Dev server not responding</span>
<strong>${esc(r.source.label)}</strong><div class="hh-body-sm">The preview proxy gets no answer from the Agent's dev server. It may be restarting. Comments and verdicts still work; they are stamped HMR ${r.source.hmr}, the last generation you saw.${S.retryAt ? ` Last checked ${S.retryAt}.` : ''}</div>
<div class="hh-row"><button type="button" class="hh-button" data-variant="primary" data-act="retry" data-dr="${r.id}">Retry</button></div></div></div>`;
}

let stageKey = '';
function syncStage() {
  const slot = document.getElementById('stage-slot');
  if (!slot) { layer.hidden = true; layer.innerHTML = ''; stageKey = ''; return; }
  const r = dr(slot.dataset.dr);
  const spec = stageSpec(r);
  if (spec.key !== stageKey) { layer.innerHTML = spec.html; stageKey = spec.key; }
  layer.hidden = false;
  placeStage();
}
function placeStage() {
  const slot = document.getElementById('stage-slot');
  if (!slot || layer.hidden) return;
  const r = dr(slot.dataset.dr);
  const u = ui(r);
  const a = slot.getBoundingClientRect();
  const b = device.getBoundingClientRect();
  Object.assign(layer.style, { left: `${a.left - b.left}px`, top: `${a.top - b.top}px`, width: `${a.width}px`, height: `${a.height}px` });
  for (const fr of layer.querySelectorAll('.fr')) {
    const box = fr.querySelector('.fr-box');
    const el = box.querySelector('iframe, img');
    if (!el) continue;
    const W = fr.dataset.w === 'board' ? u.viewport : Number(fr.dataset.w) || u.viewport;
    const s = fr.dataset.w === 'board' || u.fit ? Math.min(1, box.clientWidth / W) : 1;
    el.style.width = `${W}px`;
    if (el.tagName === 'IFRAME') {
      el.style.height = `${box.clientHeight / s}px`;
      // Always explicit: WebKit reads `normal` as light, and an unset value may inherit the Command Center's own `dark`.
      el.style.colorScheme = u.theme === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : u.theme;
    }
    el.style.transform = `scale(${s})`;
    if (el.tagName === 'IFRAME') el.style.left = `${Math.max(0, (box.clientWidth - W * s) / 2)}px`;
    const cap = fr.querySelector('.px-scale');
    if (cap) cap.textContent = `${W} px · ${Math.round(s * 100)}%`;
  }
}
new ResizeObserver(placeStage).observe(device);
app.addEventListener('scroll', placeStage, true);
addEventListener('resize', placeStage);

// ---------- dialog (Send / Dismiss / Redirect / Close) ----------
function dialog() {
  const { kind, id } = S.dialog;
  const r = dr(id);
  if (kind === 'send') {
    const t = tally(r);
    const value = answerValue(r);
    const open = value.comments.filter((c) => c.status === 'open').length;
    return `<div class="px-scrim"><div class="hh-dialog px-dialog" role="dialog" aria-labelledby="dlg-h" open><div class="hh-overlay-head"><h2 class="hh-heading-md" id="dlg-h">Send Rev ${cur(r).n} to ${esc(r.callsign)}?</h2></div>
<div class="hh-overlay-body hh-stack"><ul class="px-hist">
<li>${t.verdicts} page/state verdict${t.verdicts === 1 ? '' : 's'} (${approvedCountAfter(r)} of ${r.scopes.length} approved after Send)</li>
<li>Overall: ${t.overall ?? 'none → status Open (changes requested)'}</li>
${r.variants ? `<li>Pick: ${t.pick ?? 'none'}</li>` : ''}<li>${t.scores} score${t.scores === 1 ? '' : 's'}</li>
<li>${t.newC} new comment${t.newC === 1 ? '' : 's'}, ${t.acts} thread action${t.acts === 1 ? '' : 's'}; ${open} comment${open === 1 ? '' : 's'} open in the Answer</li>
${cur(r).carry.filter((c) => c.disposition !== 'reply' && !r.actions.some((a) => a.comment === c.comment)).map((c) => `<li>${c.comment} closes: Agent says ${c.disposition}</li>`).join('')}</ul>
<details><summary class="hh-body-sm">The Answer's design value</summary><pre class="px-json">${esc(JSON.stringify(value, null, 2))}</pre></details></div>
<div class="hh-overlay-foot"><button type="button" class="hh-button" data-act="dlg-cancel">Keep editing</button><button type="button" class="hh-button" data-variant="primary" data-act="dlg-send" data-dr="${r.id}">Send Answer</button></div></div></div>`;
  }
  const copy = {
    dismiss: ['Dismiss this Revision?', 'Ends Rev without feedback. Verdicts, the pick and scores are kept as "Not sent". Comment Drafts stay on the Design Review. Status → Open.', 'Optional note', 'Dismiss'],
    redirect: ['Redirect the Agent?', 'Ends this Revision; the Agent gets your instruction instead. Comment Drafts stay on the Design Review.', 'Do this instead (required)', 'Redirect'],
    close: ['Close this Design Review?', `Ends it without a verdict${isPending(r) ? ', and cancels the pending Revision' : ''}. A later Revision from the Agent reopens it.`, 'Optional note', 'Close review'],
  }[kind];
  return `<div class="px-scrim"><div class="hh-dialog px-dialog" role="alertdialog" open><div class="hh-overlay-head"><h2 class="hh-heading-md">${copy[0]}</h2></div>
<div class="hh-overlay-body hh-stack"><p class="hh-body-sm">${copy[1]}</p><textarea class="hh-input" rows="2" placeholder="${copy[2]}" id="dlg-text"></textarea></div>
<div class="hh-overlay-foot"><button type="button" class="hh-button" data-act="dlg-cancel">Cancel</button><button type="button" class="hh-button" data-variant="primary" data-act="dlg-${kind}" data-dr="${r.id}">${copy[3]}</button></div></div></div>`;
}
const approvedCountAfter = (r) => approvedCount(r);

function answerValue(r) {
  const rev = cur(r);
  const d = rev.draft;
  const changes = Object.fromEntries(r.actions.map((a) => [a.comment, a.action === 'reopen' ? 'reopened' : a.action === 'withdraw' ? 'withdrawn' : 'resolved']));
  // Left out: comments the Agent's carry closes on this Send and the Human did not reopen.
  const closedByCarry = new Set(rev.carry.filter((c) => c.disposition !== 'reply' && !changes[c.comment]).map((c) => c.comment));
  return {
    design_review_id: r.id, revision: rev.n, status: d.overall === 'approve' ? 'approved' : d.overall === 'reject' ? 'rejected' : 'open',
    ...(r.source.sourceRef ? { source_ref: r.source.sourceRef } : {}),
    overall: { verdict: d.overall, note: d.overallNote || null },
    pick: d.pick === 'mix' ? { mix: d.mix, note: d.pickNote } : d.pick ? { variant: d.pick } : null,
    variant_scores: r.variants ? Object.entries(d.scores).map(([id, value]) => { const [variant, criterion] = id.split('|'); return { variant, criterion, value }; }) : [],
    scopes: r.scopes.map((s) => { const v = verdictOf(r, key(s)); return { page: s.page, state: s.state, verdict: v.verdict ?? null, verdict_revision: v.verdict ? v.rev : null, changed: rev.changed.includes(key(s)), ...(r.source.kind === 'dev' ? { hmr_generation: r.source.hmr } : {}), scores: r.variants ? [] : Object.entries(d.scores).filter(([id]) => id.startsWith(`${key(s)}|`)).map(([id, value]) => ({ criterion: id.split('|')[1], value })) }; }),
    comments: [
      ...r.comments.filter((c) => (c.status === 'open' && !closedByCarry.has(c.id)) || changes[c.id]).map((c) => ({ id: c.id, status: changes[c.id] === 'reopened' ? 'open' : changes[c.id] ? changes[c.id] : c.status, change: changes[c.id] ?? null, page: c.page, state: c.state, variant: c.variant, text: c.thread[0].text })),
      ...r.drafts.filter((x) => x.text.trim()).map((x, i) => ({ id: `c${r.nextComment + i}`, status: 'open', change: 'new', page: x.page, state: x.state, variant: x.variant, text: x.text, viewport: x.viewport, theme: x.theme })),
    ],
    warnings: rev.warnings ?? [],
  };
}

// ---------- actions ----------
function toast(html) { S.toasts = [html]; setTimeout(() => { S.toasts = []; render(); }, 6000); }

function doSend(r) {
  const rev = cur(r);
  const d = rev.draft;
  const value = answerValue(r);
  for (const [k, v] of Object.entries(d.verdicts)) r.verdicts[k] = v ? { verdict: v, rev: rev.n } : { verdict: null };
  const created = [];
  for (const x of r.drafts.filter((x) => x.text.trim())) {
    const id = `c${r.nextComment++}`;
    created.push(id);
    r.comments.push({ id, page: x.page, state: x.state, variant: x.variant, status: 'open', created: rev.n, viewport: x.viewport, theme: x.theme, thread: [{ by: 'human', rev: rev.n, action: 'comment', text: x.text }] });
  }
  for (const c of rev.carry) {
    const cm = r.comments.find((x) => x.id === c.comment);
    cm.thread.push({ by: 'agent', rev: rev.n, action: c.disposition, text: c.note });
    if (c.disposition !== 'reply') cm.status = c.disposition;
  }
  for (const a of r.actions) {
    const c = r.comments.find((x) => x.id === a.comment);
    c.status = a.action === 'reopen' ? 'open' : a.action === 'withdraw' ? 'withdrawn' : 'resolved';
    c.thread.push({ by: 'human', rev: rev.n, action: a.action === 'reopen' ? 'reopened' : a.action === 'withdraw' ? 'withdrawn' : 'resolved', text: a.text || '' });
  }
  rev.sent = { overall: d.overall, note: d.note, verdicts: Object.fromEntries(Object.entries(d.verdicts).filter(([, v]) => v)), pick: d.pick === 'mix' ? { mix: d.mix } : d.pick, comments: created };
  rev.status = 'answered';
  rev.sentAt = now();
  rev.answer = value;
  r.drafts = [];
  r.actions = [];
  r.status = value.status;
  const next = S.db.reviews.find((x) => x !== r && isPending(x));
  toast(`${badge('success', 'Sent')}<span class="hh-body-sm">Rev ${rev.n} → ${esc(r.callsign)} · status ${STATUS[r.status][1]}</span>${next ? `<a class="hh-button" data-size="sm" href="#/review/${next.id}">Next: ${esc(next.title)}</a>` : ''}`);
}

function endRevision(r, status, text) {
  const rev = cur(r);
  rev.status = status;
  rev.sentAt = now();
  const t = tally(r);
  rev.notSent = `${t.verdicts} verdicts, pick ${t.pick ?? 'none'}, ${t.scores} scores${text ? ` · “${text}”` : ''}`;
  if (r.status === 'in_review') r.status = 'open';
}

// The prototype's stand-in for the Agent: a new Revision that answers the open comments and marks one page/state changed.
function agentRevision(r) {
  const prev = cur(r);
  const superseding = prev.status === 'pending';
  const n = prev.n + 1;
  const open = r.comments.filter((c) => c.status === 'open' && c.thread[c.thread.length - 1].by === 'human');
  const carry = open.slice(0, 2).map((c, i) => ({ comment: c.id, disposition: i === 0 ? 'resolved' : 'declined', note: i === 0 ? 'Done as you asked.' : 'Kept as is: it matches the brand guide.' }));
  const changedScope = r.scopes.find((s) => r.verdicts[key(s)]?.verdict === 'approve');
  const changed = changedScope ? [key(changedScope)] : [];
  for (const k of changed) r.verdicts[k] = { verdict: null, changedIn: n, was: r.verdicts[k].verdict };
  if (superseding) prev.status = 'superseded';
  r.revisions.push({ ...prev, n, round: `r_${Math.random().toString(36).slice(2, 14)}`, status: 'pending', received: now(), sentAt: undefined, sent: undefined, notSent: undefined,
    context: `Rev ${n}${superseding ? ` (replaces Rev ${prev.n}, your unsent verdicts carried over)` : ''}. ${carry.length ? `Answered ${carry.map((c) => c.comment).join(', ')}.` : ''} ${changed.length ? `Changed ${changed.join(', ')}.` : ''}`,
    changed, carry, draft: superseding ? prev.draft : blankDraft() });
  if (r.source.kind === 'dev') r.source.hmr += 3;
  r.status = 'in_review';
  toast(`${badge('pending', 'New Revision')}<span class="hh-body-sm">${esc(r.callsign)} · ${esc(r.title)} · Rev ${n}${superseding ? ' (supersedes)' : ''}</span>`);
}

function act(el, e) {
  const a = el.dataset.act;
  const r = el.dataset.dr ? dr(el.dataset.dr) : null;
  const u = r ? ui(r) : null;
  const d = r ? cur(r).draft : null;
  switch (a) {
    case 'open-scope': u.scope = el.dataset.k; u.board = false; go(`#/review/${r.id}`); break;
    case 'scope': u.scope = el.dataset.k; if (el.dataset.variant) { u.variant = el.dataset.variant; u.vmode = 'single'; } if (el.dataset.focus) u.board = false; u.tab = 'scope'; break;
    case 'step': step(r, Number(el.dataset.d)); break;
    case 'board': u.board = true; break;
    case 'viewport': u.viewport = Number(el.dataset.v); break;
    case 'fit': u.fit = el.dataset.v === '1'; break;
    case 'theme': u.theme = el.dataset.v; break;
    case 'vmode': u.vmode = el.dataset.v; break;
    case 'variant': u.variant = el.dataset.v; break;
    case 'solo': u.vmode = 'single'; u.variant = el.dataset.v; u.full = true; break;
    case 'full': u.full = !u.full; break;
    case 'tab': u.tab = el.dataset.tab; if (S.layout === 'sheet' && u.sheet === 'peek') u.sheet = 'half'; break;
    case 'sheet': u.sheet = { peek: 'half', half: 'full', full: 'peek' }[u.sheet]; break;
    case 'verdict': if (isPending(r)) { if (el.dataset.v) d.verdicts[u.scope] = d.verdicts[u.scope] === el.dataset.v ? undefined : el.dataset.v; else d.verdicts[u.scope] = null; if (d.verdicts[u.scope] === undefined) delete d.verdicts[u.scope]; } break;
    case 'score': d.scores[el.dataset.id] = d.scores[el.dataset.id] === Number(el.dataset.v) ? undefined : Number(el.dataset.v); if (d.scores[el.dataset.id] === undefined) delete d.scores[el.dataset.id]; break;
    case 'overall': d.overall = el.dataset.v || null; break;
    case 'pick': d.pick = el.dataset.v || null; break;
    case 'mix': d.mix = el.checked ? [...d.mix, el.dataset.v] : d.mix.filter((x) => x !== el.dataset.v); break;
    case 'add-draft': {
      const text = (u.composerText ?? '').trim();
      if (!text) return;
      const [page, state] = u.scope.split('/');
      const variant = r.variants ? (u.composerVariant || (u.vmode === 'single' ? u.variant : '')) || null : null;
      r.drafts.push({ id: `d${Date.now()}`, page, state, variant, text, viewport: S.layout === 'board' && u.board ? 1440 : u.viewport, theme: u.theme === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : u.theme });
      u.composerText = '';
      break;
    }
    case 'del-draft': r.drafts = r.drafts.filter((x) => x.id !== el.dataset.id); break;
    case 'thread': {
      const text = el.dataset.a === 'reopen' ? document.querySelector(`[data-reopen="${el.dataset.c}"]`)?.value.trim() : '';
      if (el.dataset.a === 'reopen' && !text) { document.querySelector(`[data-reopen="${el.dataset.c}"]`)?.focus(); return; }
      r.actions.push({ comment: el.dataset.c, action: el.dataset.a, text });
      break;
    }
    case 'undo-action': r.actions = r.actions.filter((x) => x.comment !== el.dataset.c); break;
    case 'send': S.dialog = { kind: 'send', id: r.id }; break;
    case 'dismiss': S.dialog = { kind: 'dismiss', id: r.id }; break;
    case 'redirect': S.dialog = { kind: 'redirect', id: r.id }; break;
    case 'close-dr': S.dialog = { kind: 'close', id: r.id }; break;
    case 'dlg-cancel': S.dialog = null; break;
    case 'dlg-send': S.dialog = null; doSend(r); break;
    case 'dlg-dismiss': endRevision(r, 'dismissed', document.getElementById('dlg-text').value); S.dialog = null; toast(`${badge('expired', 'Dismissed')}<span class="hh-body-sm">Rev ${cur(r).n}</span>`); break;
    case 'dlg-redirect': { const t = document.getElementById('dlg-text').value.trim(); if (!t) return; endRevision(r, 'redirected', t); S.dialog = null; break; }
    case 'dlg-close': if (isPending(r)) endRevision(r, 'cancelled', 'Design Review closed'); r.status = 'closed'; S.dialog = null; break;
    case 'retry': S.retryAt = new Date().toTimeString().slice(0, 8); fetch('/proto/dev').then((x) => x.json()).then((j) => { devUp = j.up; if (devUp) S.retryAt = null; stageKey = ''; render(); }); break;
    case 'p-dev': fetch('/proto/dev', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ up: !devUp }) }).then((x) => x.json()).then((j) => { devUp = j.up; S.retryAt = null; stageKey = ''; render(); }); return;
    case 'p-toggle': S.proto[el.dataset.k] = !S.proto[el.dataset.k]; stageKey = ''; break;
    case 'p-agent': agentRevision(r); break;
    case 'p-reset': localStorage.removeItem(LS); location.hash = '#/feed'; location.reload(); return;
    case 'p-panel': S.proto.panel = !S.proto.panel; break;
    default: return;
  }
  e?.preventDefault?.();
  persist();
  render();
}

function step(r, delta) {
  const u = ui(r);
  const all = [...r.scopes, ...r.removed].map(key);
  u.scope = all[(all.indexOf(u.scope) + delta + all.length) % all.length];
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.tagName === 'SELECT' || (el.tagName === 'INPUT' && el.type !== 'button')) return;
  if (el.disabled) return;
  act(el, e);
});
document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.matches('input[data-act]')) act(el);
  if (el.matches('select[data-act="score-sel"]')) { const r = dr(el.dataset.dr); const d = cur(r).draft; if (el.value) d.scores[el.dataset.id] = Number(el.value); else delete d.scores[el.dataset.id]; persist(); render(); }
  if (el.matches('[data-composer-variant]')) { ui(dr(el.dataset.composerVariant)).composerVariant = el.value; persist(); }
});
document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.dataset.composer) ui(dr(el.dataset.composer)).composerText = el.value;
  if (el.dataset.draft) { const r = dr(el.dataset.dr); r.drafts.find((x) => x.id === el.dataset.draft).text = el.value; }
  if (el.dataset.field) cur(dr(el.dataset.dr)).draft[el.dataset.field] = el.value;
  persist(); // autosave: Drafts survive reload
});

document.addEventListener('keydown', (e) => {
  const rt = route();
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
  if (rt.view !== 'review') return;
  const r = dr(rt.id);
  const u = ui(r);
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && isPending(r)) { S.dialog = { kind: 'send', id: r.id }; render(); return; }
  if (e.key === 'Escape') { if (S.dialog) S.dialog = null; else if (u.full) u.full = false; else return; render(); return; }
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
  const map = { j: () => step(r, 1), k: () => step(r, -1), f: () => { u.full = !u.full; }, t: () => { u.theme = { system: 'light', light: 'dark', dark: 'system' }[u.theme]; },
    v: () => { u.viewport = VIEWPORTS[(VIEWPORTS.indexOf(u.viewport) + 1) % 3]; }, c: () => { u.tab = 'scope'; render(); document.getElementById('composer')?.focus(); },
    a: () => { if (isPending(r)) cur(r).draft.verdicts[u.scope] = 'approve'; }, r: () => { if (isPending(r)) cur(r).draft.verdicts[u.scope] = 'reject'; } };
  if (!map[e.key]) return;
  e.preventDefault();
  map[e.key]();
  if (e.key !== 'c') { persist(); render(); }
});

function protoPanel(rt) {
  const r = rt.view === 'review' ? dr(rt.id) : S.db.reviews[1];
  if (!S.proto.panel) return `<button type="button" class="px-proto-open" data-act="p-panel">Prototype state</button>`;
  const t = (k, l, hint) => `<label class="px-proto-row"><input type="checkbox" ${S.proto[k] ? 'checked' : ''} data-act="p-toggle" data-k="${k}"> ${l}${hint ? `<span class="px-proto-hint">${hint}</span>` : ''}</label>`;
  return `<aside class="px-proto" aria-label="Prototype state (not the design)"><div class="px-proto-head"><strong>Prototype state</strong><button type="button" data-act="p-panel">hide</button></div>
<label class="px-proto-row"><input type="checkbox" ${devUp ? 'checked' : ''} data-act="p-dev"> Training Track dev server up</label>
${t('shim', 'Inject storage shim', 'C · Mission Control reads localStorage: blank poll without it')}
${t('bridge', 'Inject theme bridge', 'mirrors prefers-color-scheme to [data-theme]/.dark: D · Blueprint follows the toggle only with it')}
${t('popups', 'allow-popups', 'D · Blueprint has a target=_blank link')}
${t('touch', 'iPad (1180 × 820, touch targets)')}
<button type="button" class="px-proto-btn" data-act="p-agent" data-dr="${r.id}">Agent sends next Revision of “${esc(r.title.slice(0, 24))}…”</button>
<button type="button" class="px-proto-btn" data-act="p-reset">Reset all data</button></aside>`;
}

// ---------- picker (verbatim harness chrome, PICKER.md) ----------
const picker = document.querySelector('.proto-picker');
const highlight = picker.querySelector('.proto-picker-highlight');
const items = [...picker.querySelectorAll('.proto-picker-item')];
let current = 0;
function moveHighlight() { const el = items[current]; highlight.style.width = `${el.offsetWidth}px`; highlight.style.transform = `translateX(${el.offsetLeft}px)`; }
function setActive(i) {
  if (i < 0 || i >= LAYOUTS.length) return;
  current = i;
  items.forEach((el, j) => { el.toggleAttribute('data-active', j === i); if (j === i) el.setAttribute('aria-current', 'true'); else el.removeAttribute('aria-current'); });
  moveHighlight();
  const url = new URL(location);
  url.searchParams.set('v', i + 1);
  history.replaceState(null, '', url);
  S.layout = LAYOUTS[i];
  stageKey = '';
  render();
}
items.forEach((el, i) => el.addEventListener('click', () => setActive(i)));
addEventListener('resize', moveHighlight);
document.addEventListener('keydown', (e) => {
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const num = parseInt(e.key, 10);
  if (num >= 1 && num <= LAYOUTS.length) setActive(num - 1);
  else if (e.key === 'ArrowRight') setActive((current + 1) % LAYOUTS.length);
  else if (e.key === 'ArrowLeft') setActive((current - 1 + LAYOUTS.length) % LAYOUTS.length);
});

addEventListener('hashchange', () => { S.dialog = null; render(); });
fetch('/proto/dev').then((x) => x.json()).then((j) => { devUp = j.up; render(); });
setActive((parseInt(new URLSearchParams(location.search).get('v'), 10) || 1) - 1);
requestAnimationFrame(() => requestAnimationFrame(() => picker.setAttribute('data-ready', '')));
