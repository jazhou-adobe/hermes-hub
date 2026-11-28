// PROTOTYPE · throwaway. Screenshots every layout and state of the running prototype and prints console errors.
// Run: bun prototype/design-review-viewer/probe/shots.ts  (prototype server on :4791)
const PW = process.env.PW_CORE ?? `${process.env.HOME}/.npm/_npx/9833c18b2d85bc59/node_modules/playwright-core`;
const { chromium } = await import(PW); // path is runtime-selected (npx cache), so no static import
const BASE = process.env.BASE ?? 'http://127.0.0.1:4791';
const OUT = `${import.meta.dir}/../screenshots`;
const browser = await chromium.launch({ channel: 'chrome' });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const errors: string[] = [];
page.on('console', (m: { type(): string; text(): string }) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e: Error) => errors.push(e.message));
const shot = async (name: string, url: string, before?: () => Promise<void>) => {
  await page.goto(`${BASE}${url}`);
  await page.waitForTimeout(800);
  if (before) { await before(); await page.waitForTimeout(800); }
  await page.screenshot({ path: `${OUT}/${name}.png` });
  console.log('shot', name);
};
await page.goto(BASE);
await page.evaluate(() => localStorage.clear());
await shot('feed', '/?v=1#/feed');
await shot('rail-deck-side', '/?v=1#/review/dr_01jd3k8w2m');
await shot('rail-deck-overall', '/?v=1#/review/dr_01jd3k8w2m', () => page.click('[data-tab="overall"]'));
await shot('rail-tt', '/?v=1#/review/dr_01jd4p7q3x');
await shot('rail-tt-plan-week', '/?v=1#/review/dr_01jd4p7q3x', () => page.click('[data-k="plan/week"]'));
await shot('rail-tt-removed', '/?v=1#/review/dr_01jd4p7q3x', () => page.click('.px-scopes [data-k="history/default"]'));
await shot('rail-tt-history', '/?v=1#/review/dr_01jd4p7q3x', () => page.click('[data-tab="history"]'));
await shot('rail-tt-390-dark', '/?v=1#/review/dr_01jd4p7q3x', async () => { await page.click('[data-tab="scope"]'); await page.click('.px-scopes [data-k="today/default"]'); await page.click('[data-act="viewport"][data-v="390"]'); await page.click('[data-act="theme"][data-v="dark"]'); });
await shot('rail-shots', '/?v=1#/review/dr_01jd5b2c6v');
await shot('rail-open', '/?v=1#/review/dr_01jd2a9f1e');
await shot('sheet-deck', '/?v=2#/review/dr_01jd3k8w2m');
await shot('sheet-tt', '/?v=2#/review/dr_01jd4p7q3x');
await shot('board-deck', '/?v=3#/review/dr_01jd3k8w2m');
await shot('board-tt', '/?v=3#/review/dr_01jd4p7q3x');
await shot('full-deck-C', '/?v=1#/review/dr_01jd3k8w2m', () => page.click('[data-act="solo"][data-v="C"]'));
await page.keyboard.press('Escape');
await shot('send-dialog', '/?v=1#/review/dr_01jd4p7q3x', async () => { await page.click('[data-act="verdict"][data-v="approve"]'); await page.fill('#composer', 'Make the ring thicker.'); await page.click('[data-act="add-draft"]'); await page.click('.px-abar [data-act="send"]'); });
await shot('dev-down', '/?v=1#/review/dr_01jd4p7q3x', async () => { await page.click('[data-act="dlg-cancel"]'); await page.click('.px-proto-open'); await page.click('[data-act="p-dev"]'); });
await page.click('[data-act="p-dev"]');
await shot('ipad-rail', '/?v=1#/review/dr_01jd4p7q3x', () => page.click('[data-act="p-toggle"][data-k="touch"]'));
await page.click('[data-act="p-toggle"][data-k="touch"]');
await shot('ipad-sheet', '/?v=2#/review/dr_01jd4p7q3x', async () => { await page.click('[data-act="p-toggle"][data-k="touch"]'); await page.click('[data-act="p-panel"]'); });
await page.click('.px-proto-open'); await page.click('[data-act="p-toggle"][data-k="touch"]');
await shot('shim-on', '/?v=1#/review/dr_01jd3k8w2m', async () => { await page.click('[data-act="p-toggle"][data-k="shim"]'); await page.click('[data-act="p-toggle"][data-k="bridge"]'); await page.click('[data-act="p-panel"]'); await page.click('[data-act="theme"][data-v="dark"]'); });
console.log(errors.length ? `ERRORS:\n${errors.join('\n')}` : 'no console errors');
await browser.close();
