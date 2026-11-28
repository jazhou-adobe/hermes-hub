// PROTOTYPE · throwaway. Fake Revision contents served under /r/<token>/… exactly as the Hub would (CSP sandbox header).
// deck/<variant>/<page>.html   — 4-variant style pick, modelled on ~/Git/AI/devlive-talk/style-options.html
// tt/<page>/<state>.html       — a page × state app, modelled on training-track/design (served as the "dev server")
// bill/<page>/<state>.html     — a small settings sheet (an Open Design Review)
// shots/<page>-<state>-<w>.svg — screenshots (a screenshot-only Revision)

const page = (title: string, head: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>${head}</head><body>${body}</body></html>`;

const AGENDA = ['Why agents need a human loop', 'One Hub, many sessions', 'Rounds, not chats', 'Live demo: a design review', 'What we cut'];

const deckVariants: Record<string, (p: string) => string> = {
  notebook: (p) =>
    page(
      'Field Notebook',
      `<style>
:root{--paper:#f4f1e8;--grid:#d9e3ea;--ink:#23262b;--pen:#c2361f;--pencil:#5a5a5a}
@media (prefers-color-scheme: dark){:root{--paper:#1f2124;--grid:#2b3238;--ink:#ece7dc;--pen:#ff7a5c;--pencil:#a7a39a}}
html,body{margin:0;height:100%}body{background:var(--paper);color:var(--ink);font-family:"Bradley Hand","Noteworthy",cursive;
background-image:linear-gradient(var(--grid) 1px,transparent 1px),linear-gradient(90deg,var(--grid) 1px,transparent 1px);background-size:28px 28px}
main{padding:6vw 8vw;border-left:3px solid color-mix(in srgb,var(--pen) 50%,transparent);margin-left:5vw;min-height:100%;box-sizing:border-box}
small{font-family:ui-monospace,Menlo,monospace;color:var(--pencil);letter-spacing:.08em;font-size:12px}
h1{font-size:clamp(36px,7vw,96px);margin:.2em 0;font-weight:400}h1 s{text-decoration-color:var(--pen)}
li{font-size:clamp(20px,3vw,40px);margin:.4em 0}li::marker{color:var(--pen)}.note{color:var(--pen);font-size:clamp(16px,2vw,24px)}
</style>`,
      p === 'title'
        ? `<main><small>DEV LIVE · 2026 · FIELD NOTES</small><h1>Agents ask.<br><s>We guess.</s> We answer.</h1><p class="note">← one Hub for every session</p></main>`
        : `<main><small>AGENDA · 25 MIN</small><ol>${AGENDA.map((a) => `<li>${a}</li>`).join('')}</ol><p class="note">demo is the 4th item, keep it live</p></main>`,
    ),
  topo: (p) =>
    page(
      'Topographic Survey',
      `<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,600&family=Inter:wght@400;600&display=swap" rel="stylesheet">
<style>
:root{--cream:#efe5d3;--rust:#b4532a;--brown:#33211a}
@media (prefers-color-scheme: dark){:root{--cream:#1d1712;--rust:#e0875c;--brown:#f1e4cf}}
html,body{margin:0;height:100%}body{background:var(--cream);color:var(--brown);font-family:Inter,system-ui,sans-serif;overflow:hidden}
svg{position:fixed;inset:0;width:100%;height:100%;opacity:.45}
main{position:relative;padding:8vw}h1{font-family:Fraunces,serif;font-size:clamp(40px,8vw,120px);line-height:.95;margin:0 0 .3em;color:var(--rust)}
p,li{font-size:clamp(16px,2.2vw,30px)}ol{columns:2;column-gap:4vw}@media (max-width:600px){ol{columns:1}}
.tag{font-size:12px;letter-spacing:.2em;text-transform:uppercase}
</style>`,
      `<svg viewBox="0 0 400 300" preserveAspectRatio="none" aria-hidden="true">${[0, 1, 2, 3, 4, 5, 6].map((i) => `<path d="M0 ${60 + i * 30} C 100 ${20 + i * 34}, 220 ${110 + i * 25}, 400 ${50 + i * 32}" fill="none" stroke="currentColor" stroke-width=".6"/>`).join('')}</svg>` +
        (p === 'title'
          ? `<main><p class="tag">Elevation 0 m · Dev Live</p><h1>Mapping the<br>human loop</h1><p>Where agents stop and you decide.</p></main>`
          : `<main><p class="tag">Route · 5 waypoints</p><ol>${AGENDA.map((a) => `<li>${a}</li>`).join('')}</ol></main>`),
    ),
  mission: (p) =>
    page(
      'Mission Control, 1969',
      `<style>
html,body{margin:0;height:100%}body{background:#0d1310;color:#9df5b0;font-family:"Courier New",monospace;text-transform:uppercase}
main{padding:5vw;border:2px solid #2f6b3f;margin:2vw;min-height:calc(100% - 4vw);box-sizing:border-box}
h1{font-size:clamp(28px,6vw,84px);letter-spacing:.06em;margin:.2em 0;text-shadow:0 0 12px #3dff7a66}
.row{display:flex;justify-content:space-between;border-bottom:1px dashed #2f6b3f;padding:.5em 0;font-size:clamp(14px,2.2vw,30px)}
.go{color:#0d1310;background:#9df5b0;padding:0 .4em}.err{color:#ff8a7a;font-size:14px}
</style>
<script>
  // The design remembers which console is selected. In an opaque sandbox this throws unless the Hub injects a storage shim.
  const consoleId = localStorage.getItem('console') || 'FLIGHT';
  localStorage.setItem('console', consoleId);
  window.__console = consoleId;
</script>`,
      `<main><div class="row"><span>MOCR-2 · ${p === 'title' ? 'T-00:25:00' : 'GO / NO-GO POLL'}</span><span id="console"></span></div>
${p === 'title' ? `<h1>Houston,<br>we have<br>questions</h1>` : `<div id="poll"></div>`}
<p class="err" id="err"></p></main>
<script>
  try {
    document.getElementById('console').textContent = 'CONSOLE ' + window.__console;
    const poll = document.getElementById('poll');
    if (poll) poll.innerHTML = ${JSON.stringify(AGENDA)}.map((a) => '<div class="row"><span>' + a + '</span><span class="go">GO</span></div>').join('');
  } catch (e) { /* the head script failed, so the poll stays empty: what the Human would see */ }
</script>`,
    ),
  blueprint: (p) =>
    page(
      'Engineering Blueprint',
      `<style>
:root{--bg:#f6f8fb;--line:#1d4f91;--ink:#0f2747}
:root[data-theme="dark"]{--bg:#0b2a52;--line:#9cc3ff;--ink:#e8f1ff}
html,body{margin:0;height:100%}body{background:var(--bg);color:var(--ink);font-family:"Helvetica Neue",Arial,sans-serif;
background-image:linear-gradient(color-mix(in srgb,var(--line) 18%,transparent) 1px,transparent 1px),linear-gradient(90deg,color-mix(in srgb,var(--line) 18%,transparent) 1px,transparent 1px);background-size:40px 40px}
main{padding:6vw;display:grid;gap:2vw}h1{font-size:clamp(32px,6vw,90px);margin:0;font-weight:300;border-bottom:2px solid var(--line);padding-bottom:.2em}
.spec{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:1.5vw}.spec div{border:1px solid var(--line);padding:1em;font-size:clamp(14px,1.8vw,22px)}
.spec b{display:block;font-size:11px;letter-spacing:.2em;color:var(--line)}a{color:var(--line)}
footer{font-size:12px}
</style>
<!-- this design switches theme by [data-theme] on <html>, not by prefers-color-scheme -->`,
      `<main>${p === 'title' ? `<h1>DWG-001 · The human loop</h1><div class="spec"><div><b>SCALE</b>1 Hub : N agents</div><div><b>REV</b>Dev Live 2026</div><div><b>DRAWN BY</b>Jason Zhou</div></div>` : `<h1>DWG-002 · Agenda</h1><div class="spec">${AGENDA.map((a, i) => `<div><b>SECTION ${i + 1}</b>${a}</div>`).join('')}</div>`}
<footer>Type: Helvetica Neue · <a href="https://fonts.google.com/" target="_blank">Font credits ↗</a> (a target=_blank link)</footer></main>`,
    ),
};

const TT_CSS = `<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Manrope:wght@400;600;800&display=swap" rel="stylesheet">
<style>
:root{--bg:#f7f7f4;--card:#fff;--ink:#16181d;--mute:#6b7078;--accent:#ff5a1f;--ok:#1f9d55;--line:#e3e3de}
@media (prefers-color-scheme: dark){:root{--bg:#101215;--card:#1a1d22;--ink:#eef0f3;--mute:#9aa1ab;--accent:#ff7a45;--ok:#4ade80;--line:#2a2e35}}
*{box-sizing:border-box}html,body{margin:0}body{background:var(--bg);color:var(--ink);font-family:Manrope,system-ui,sans-serif}
header{display:flex;align-items:center;gap:16px;padding:16px 24px;border-bottom:1px solid var(--line)}header b{font-weight:800}header nav{display:flex;gap:16px;margin-left:auto;color:var(--mute)}
header nav .on{color:var(--ink);font-weight:600}main{padding:24px;display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));max-width:1200px;margin:0 auto}
.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:20px}.big{font-size:56px;font-weight:800;margin:0}.mute{color:var(--mute)}
.btn{display:inline-block;background:var(--accent);color:#fff;border-radius:999px;padding:12px 20px;font-weight:600;border:0}.ghost{background:transparent;color:var(--ink);border:1px solid var(--line)}
.ring{width:96px;height:96px;border-radius:50%;border:10px solid var(--line);border-top-color:var(--accent);border-right-color:var(--accent)}
.sk{height:16px;border-radius:8px;background:linear-gradient(90deg,var(--line),var(--card),var(--line));background-size:200% 100%;animation:s 1.2s infinite linear;margin:10px 0}@keyframes s{to{background-position:-200% 0}}
.err{border-color:#e5484d}.row{display:flex;justify-content:space-between;padding:10px 0;border-bottom:1px solid var(--line)}
@media (max-width:600px){header nav{display:none}.big{font-size:44px}}
</style>`;

const ttBody: Record<string, Record<string, string>> = {
  today: {
    default: `<div class="card"><p class="mute">Today · Tue 1 Dec</p><p class="big">5 km</p><p>Easy run · zone 2 · 32 min</p><a class="btn" href="#">Start session</a></div><div class="card"><div class="ring"></div><p><b>12-day streak</b></p><p class="mute">Best: 19 days</p></div><div class="card"><p class="mute">This week</p><div class="row"><span>Mon</span><span>6 km ✓</span></div><div class="row"><span>Wed</span><span>Intervals</span></div><div class="row"><span>Sat</span><span>Long run 14 km</span></div></div>`,
    empty: `<div class="card" style="grid-column:1/-1;text-align:center;padding:64px"><p class="big">No plan yet</p><p class="mute">Pick a goal and we build your weeks.</p><a class="btn" href="#">Choose a goal</a></div>`,
    loading: `<div class="card"><div class="sk" style="width:40%"></div><div class="sk" style="height:48px"></div><div class="sk"></div></div><div class="card"><div class="sk"></div><div class="sk" style="width:70%"></div></div>`,
  },
  session: {
    running: `<div class="card" style="grid-column:1/-1;text-align:center"><p class="mute">Easy run · 2 of 5 km</p><p class="big">14:08</p><p>Pace 5:41 /km · HR 142</p><a class="btn ghost" href="#">Pause</a></div>`,
    paused: `<div class="card" style="grid-column:1/-1;text-align:center"><p class="mute">Paused · 2.4 of 5 km</p><p class="big">16:52</p><a class="btn" href="#">Resume</a> <a class="btn ghost" href="#">End session</a></div>`,
    done: `<div class="card" style="grid-column:1/-1;text-align:center"><p class="big">Nice run.</p><p>5.0 km · 28:31 · 5:42 /km</p><a class="btn" href="#">Save</a></div><div class="card"><p class="mute">Splits</p>${[5.48, 5.39, 5.44, 5.41, 5.36].map((s, i) => `<div class="row"><span>km ${i + 1}</span><span>${s.toFixed(2).replace('.', ':')}</span></div>`).join('')}</div>`,
  },
  plan: {
    week: `<div class="card" style="grid-column:1/-1"><p class="mute">Half marathon · week 6 of 12</p>${['Mon · Rest', 'Tue · Easy 5 km', 'Wed · Intervals 6×800 m', 'Thu · Easy 6 km', 'Fri · Rest', 'Sat · Long 14 km', 'Sun · Recovery 4 km'].map((d) => `<div class="row"><span>${d.split(' · ')[0]}</span><span>${d.split(' · ')[1]}</span></div>`).join('')}</div>`,
    error: `<div class="card err" style="grid-column:1/-1"><p><b>We couldn’t load your plan.</b></p><p class="mute">Check your connection. Your sessions are saved on this device.</p><a class="btn" href="#">Try again</a></div>`,
  },
  settings: {
    default: `<div class="card"><p><b>Units</b></p><div class="row"><span>Distance</span><span>Kilometres</span></div><div class="row"><span>Pace</span><span>min/km</span></div></div><div class="card"><p><b>Coach voice</b></p><div class="row"><span>Cues</span><span>Every km</span></div><div class="row"><span>Voice</span><span>Calm</span></div></div>`,
  },
};

const tt = (p: string, s: string) =>
  page(
    `Training Track · ${p}/${s}`,
    TT_CSS,
    `<header><b>Training Track</b><nav>${['today', 'plan', 'session', 'settings'].map((n) => `<span class="${n === p ? 'on' : ''}">${n[0].toUpperCase() + n.slice(1)}</span>`).join('')}</nav></header><main>${ttBody[p]?.[s] ?? '<div class="card">Not found</div>'}</main>`,
  );

const bill = () =>
  page(
    'Billing · settings sheet',
    `<style>:root{--bg:#fff;--ink:#111;--line:#e5e5e5;--acc:#4f46e5}@media (prefers-color-scheme: dark){:root{--bg:#141414;--ink:#f2f2f2;--line:#2d2d2d;--acc:#8b85ff}}
body{margin:0;background:var(--bg);color:var(--ink);font-family:system-ui,sans-serif}.sheet{max-width:560px;margin:40px auto;border:1px solid var(--line);border-radius:14px;padding:24px}
.row{display:flex;justify-content:space-between;padding:14px 0;border-bottom:1px solid var(--line)}button{background:var(--acc);color:#fff;border:0;border-radius:8px;padding:10px 16px}</style>`,
    `<div class="sheet"><h2>Billing settings</h2><div class="row"><span>Plan</span><span>Team · $48/mo</span></div><div class="row"><span>Invoice email</span><span>ap@studio.example</span></div><div class="row"><span>Tax ID</span><span>DE 811 907 980</span></div><p><button>Save changes</button></p></div>`,
  );

const shot = (name: string, w: number) => {
  const h = Math.round(w * (w < 500 ? 2.16 : 1.33));
  const [pg] = name.split('-');
  const copy: Record<string, [string, string]> = {
    welcome: ['Build habits that stick', 'Get started'],
    notify: ['Allow reminders?', 'Allow notifications'],
    done: ['You’re all set', 'Open Today'],
  };
  const [title, cta] = copy[pg] ?? ['?', '?'];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="100%" height="100%" fill="#fbfaf7"/>
<rect x="0" y="0" width="${w}" height="44" fill="#f0eee8"/><text x="16" y="28" font-family="-apple-system,Helvetica" font-size="15" fill="#333">9:41</text>
<circle cx="${w / 2}" cy="${h * 0.3}" r="${w * 0.18}" fill="#ffd9c7"/><text x="${w / 2}" y="${h * 0.52}" text-anchor="middle" font-family="-apple-system,Helvetica" font-weight="700" font-size="${w < 500 ? 28 : 40}" fill="#1b1b1b">${title}</text>
<text x="${w / 2}" y="${h * 0.57}" text-anchor="middle" font-family="-apple-system,Helvetica" font-size="16" fill="#777">Screenshot · ${name} · ${w} px · light</text>
<rect x="${w * 0.1}" y="${h * 0.82}" width="${w * 0.8}" height="52" rx="26" fill="#ff5a1f"/><text x="${w / 2}" y="${h * 0.82 + 32}" text-anchor="middle" font-family="-apple-system,Helvetica" font-weight="600" font-size="17" fill="#fff">${cta}</text></svg>`;
};

/** Returns the body for a path under /r/<token>/, or null. */
export function fixture(path: string): { body: string; type: string } | null {
  const parts = path.split('/').filter(Boolean);
  if (parts[0] === 'deck' && parts.length === 3) {
    const v = deckVariants[parts[1]];
    return v ? { body: v(parts[2].replace('.html', '')), type: 'text/html' } : null;
  }
  if (parts[0] === 'tt' && parts.length === 3) return { body: tt(parts[1], parts[2].replace('.html', '')), type: 'text/html' };
  if (parts[0] === 'bill') return { body: bill(), type: 'text/html' };
  if (parts[0] === 'shots' && parts.length === 2) {
    const m = parts[1].match(/^(.+)-(\d+)\.svg$/);
    return m ? { body: shot(m[1], Number(m[2])), type: 'image/svg+xml' } : null;
  }
  return null;
}
