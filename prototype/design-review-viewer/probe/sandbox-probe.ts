// PROTOTYPE PROBE · throwaway. Answers three facts for hermes-hub#54 in Chrome and WebKit:
//  1. Does `color-scheme` on an <iframe> drive `prefers-color-scheme` inside an opaque sandboxed frame
//     (CSP `sandbox` header + <iframe sandbox="allow-scripts">), and does a change fire live?
//  2. Does a script injected before a design's own <meta> CSP still run? Does localStorage throw?
//  3. With and without allow-popups: does window.open / target=_blank open anything?
// Run: bun prototype/design-review-viewer/probe/sandbox-probe.ts   (needs playwright-core; see PW below)
const PW = process.env.PW_CORE ?? `${process.env.HOME}/.npm/_npx/9833c18b2d85bc59/node_modules/playwright-core`;
const { chromium, webkit } = await import(PW); // path is runtime-selected (npx cache), so no static import

const design = (extraHead = '') => `<!doctype html><html><head>${extraHead}</head><body>
<p id="t">design</p><a id="blank" href="https://example.com/" target="_blank">open</a>
<script>
  const mq = matchMedia('(prefers-color-scheme: dark)');
  const post = (m) => parent.postMessage(m, '*');
  let ls; try { localStorage.setItem('k','v'); ls = 'ok'; } catch (e) { ls = e.name; }
  post({ kind: 'load', dark: mq.matches, origin: String(self.origin), ls, injected: !!window.__injected });
  mq.addEventListener('change', () => post({ kind: 'change', dark: mq.matches }));
  addEventListener('message', (e) => { if (e.data === 'open') { let w; try { w = window.open('about:blank'); } catch (x) { w = 'threw ' + x.name; } post({ kind: 'open', result: w === null ? 'null' : typeof w }); } });
</script></body></html>`;

const server = Bun.serve({
  port: 0,
  fetch(req) {
    const u = new URL(req.url);
    if (u.pathname === '/host') {
      const cs = u.searchParams.get('cs') ?? '';
      const sb = u.searchParams.get('sb') ?? 'allow-scripts';
      const src = u.searchParams.get('src') ?? '/r/tok/design.html';
      return new Response(`<!doctype html><html><body>
<iframe id="f" ${sb ? `sandbox="${sb}"` : ''} src="${src}?sb=${encodeURIComponent(sb)}" style="${cs ? `color-scheme:${cs}` : ''}"></iframe>
<script>window.__msgs=[];addEventListener('message',e=>window.__msgs.push(e.data));</script></body></html>`, { headers: { 'content-type': 'text/html' } });
    }
    if (u.pathname.startsWith('/r/tok/')) {
      const sb = u.searchParams.get('sb') ?? 'allow-scripts';
      const headers = { 'content-type': 'text/html', 'content-security-policy': `sandbox ${sb}` };
      if (u.pathname.endsWith('/design.html')) return new Response(design(), { headers });
      if (u.pathname.endsWith('/csp.html'))
        return new Response(design(`<script>parent.postMessage({kind:'injected'},'*')</script><meta http-equiv="Content-Security-Policy" content="script-src 'none'">`), { headers });
      if (u.pathname.endsWith('/csp-nonce.html'))
        return new Response(design(`<script>parent.postMessage({kind:'injected'},'*')</script><meta http-equiv="Content-Security-Policy" content="script-src 'self'">`), { headers });
    }
    if (u.pathname === '/plain/design.html') return new Response(design(), { headers: { 'content-type': 'text/html' } });
    return new Response('nf', { status: 404 });
  },
});
const base = `http://127.0.0.1:${server.port}`;

const engines: [string, any, object][] = [
  ['chrome (installed)', chromium, { channel: 'chrome' }],
  ['chromium headless shell', chromium, {}],
  ['webkit', webkit, { executablePath: `${process.env.HOME}/Library/Caches/ms-playwright/webkit-2359/pw_run.sh` }],
];

const msgs = (p: any) => p.evaluate(() => (window as any).__msgs);
const settle = (p: any) => p.waitForTimeout(400);

for (const [name, type, opts] of engines) {
  let browser;
  try { browser = await type.launch({ headless: true, ...opts }); } catch (e: any) { console.log(`## ${name}: launch failed: ${e.message.split('\n')[0]}`); continue; }
  console.log(`## ${name} ${browser.version()}`);
  for (const emu of [null, 'light', 'dark'] as const) {
    for (const [label, q] of [['sandboxed', ''], ['same-origin no sandbox (control)', '&src=/plain/design.html&sb=']] as const) {
    for (const cs of ['', 'light', 'dark']) {
      const ctx = await browser.newContext({ colorScheme: emu });
      const p = await ctx.newPage();
      await p.goto(`${base}/host?cs=${cs}${q}`); await settle(p);
      const load = (await msgs(p)).find((m: any) => m.kind === 'load');
      console.log(`theme ${label.padEnd(9)} emulated=${String(emu).padEnd(5)} iframe color-scheme=${(cs || 'unset').padEnd(5)} -> frame prefers dark: ${load?.dark}  (origin ${load?.origin}, localStorage ${load?.ls})`);
      await ctx.close();
    }
    }
  }
  for (const emu of [null, 'light'] as const) {
    const ctx = await browser.newContext({ colorScheme: emu });
    const p = await ctx.newPage();
    await p.goto(`${base}/host?cs=light`); await settle(p);
    await p.evaluate(() => { (document.getElementById('f') as HTMLIFrameElement).style.colorScheme = 'dark'; }); await settle(p);
    await p.evaluate(() => { (document.getElementById('f') as HTMLIFrameElement).style.colorScheme = 'light'; }); await settle(p);
    const ch = (await msgs(p)).filter((m: any) => m.kind === 'change').map((m: any) => m.dark);
    console.log(`live toggle (emulated=${emu}) light->dark->light: change events ${JSON.stringify(ch)} (want [true,false])`);
    await ctx.close();
  }
  for (const page of ['csp.html', 'csp-nonce.html']) {
    const ctx = await browser.newContext();
    const p = await ctx.newPage();
    await p.goto(`${base}/host?src=/r/tok/${page}`); await settle(p);
    const all = await msgs(p);
    console.log(`inject before <meta CSP> (${page}): injected ran=${all.some((m: any) => m.kind === 'injected')}, design inline script ran=${all.some((m: any) => m.kind === 'load')}`);
    await ctx.close();
  }
  for (const sb of ['allow-scripts', 'allow-scripts allow-popups', 'allow-scripts allow-popups allow-popups-to-escape-sandbox']) {
    const ctx = await browser.newContext();
    const p = await ctx.newPage();
    const opened: string[] = [];
    ctx.on('page', (np: any) => opened.push('page'));
    await p.goto(`${base}/host?sb=${encodeURIComponent(sb)}`); await settle(p);
    const f = p.frameLocator('#f');
    await f.locator('#blank').click().catch(() => {}); await settle(p);
    await p.evaluate(() => (document.getElementById('f') as HTMLIFrameElement).contentWindow!.postMessage('open', '*')); await settle(p);
    const open = (await msgs(p)).find((m: any) => m.kind === 'open');
    console.log(`popups sandbox="${sb}": window.open -> ${open?.result}; new pages opened (link + open): ${opened.length}`);
    await ctx.close();
  }
  await browser.close();
}
server.stop();
