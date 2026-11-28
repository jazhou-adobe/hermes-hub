// PROTOTYPE PROBE · throwaway. Does a host page's own `color-scheme` (Flight Director sets `:root{color-scheme:dark}`)
// reach an opaque frame whose <iframe> sets none, or `normal`? And does `color-scheme` reach a cross-origin,
// non-opaque frame (the preview-proxy case: sandbox with allow-same-origin on another port)?
const PW = process.env.PW_CORE ?? `${process.env.HOME}/.npm/_npx/9833c18b2d85bc59/node_modules/playwright-core`;
const { chromium, webkit } = await import(PW); // path is runtime-selected (npx cache), so no static import
const inner = `<!doctype html><script>parent.postMessage(matchMedia('(prefers-color-scheme: dark)').matches,'*')</script>`;
const server = Bun.serve({ port: 0, fetch(req) {
  const u = new URL(req.url);
  if (u.pathname === '/d') return new Response(inner, { headers: { 'content-type': 'text/html', 'content-security-policy': u.searchParams.get('opaque') ? 'sandbox allow-scripts' : '' } });
  const root = u.searchParams.get('root') ?? '', fcs = u.searchParams.get('fcs') ?? '', src = u.searchParams.get('src')!, sb = u.searchParams.get('sb')!;
  return new Response(`<!doctype html><style>:root{${root ? `color-scheme:${root}` : ''}}</style><iframe sandbox="${sb}" src="${src}" style="${fcs ? `color-scheme:${fcs}` : ''}"></iframe><script>window.r=[];addEventListener('message',e=>r.push(e.data))</script>`, { headers: { 'content-type': 'text/html' } });
} });
const P = server.port;
const cases = [
  ['opaque, host root dark, iframe unset', `root=dark&sb=allow-scripts&src=${encodeURIComponent(`/d?opaque=1`)}`],
  ['opaque, host root dark, iframe normal', `root=dark&fcs=normal&sb=allow-scripts&src=${encodeURIComponent(`/d?opaque=1`)}`],
  ['opaque, host root dark, iframe light', `root=dark&fcs=light&sb=allow-scripts&src=${encodeURIComponent(`/d?opaque=1`)}`],
  ['opaque, host root dark, iframe "light dark"', `root=dark&fcs=${encodeURIComponent('light dark')}&sb=allow-scripts&src=${encodeURIComponent(`/d?opaque=1`)}`],
  ['cross-origin allow-same-origin, iframe dark', `fcs=dark&sb=${encodeURIComponent('allow-scripts allow-same-origin')}&src=${encodeURIComponent(`http://localhost:${P}/d`)}`],
  ['cross-origin allow-same-origin, iframe light', `fcs=light&sb=${encodeURIComponent('allow-scripts allow-same-origin')}&src=${encodeURIComponent(`http://localhost:${P}/d`)}`],
];
for (const [name, type, opts] of [['chrome', chromium, { channel: 'chrome' }], ['webkit', webkit, { executablePath: `${process.env.HOME}/Library/Caches/ms-playwright/webkit-2359/pw_run.sh` }]] as const) {
  const b = await type.launch(opts);
  for (const os of ['light', 'dark']) {
    // colorScheme emulation overrides every frame in Chrome, so run without it and read the OS default instead.
    const ctx = await b.newContext({ colorScheme: null });
    const p = await ctx.newPage();
    if (os === 'dark') { await ctx.close(); continue; }
    const osDark = await p.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches);
    console.log(`## ${name} ${b.version()} (OS prefers dark: ${osDark})`);
    for (const [label, q] of cases) { await p.goto(`http://127.0.0.1:${P}/?${q}`); await p.waitForTimeout(400); console.log(`${label.padEnd(48)} -> frame prefers dark: ${(await p.evaluate(() => (window as unknown as { r: boolean[] }).r))[0]}`); }
    await ctx.close();
  }
  await b.close();
}
server.stop();
