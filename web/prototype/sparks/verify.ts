/*
 * THROWAWAY PROTOTYPE check for the Sparks preview bundle (issue #76). Run after build.ts, from the repo root:
 *   bun web/prototype/sparks/verify.ts
 * Validates manifest.json as a Revision (hermes.round/v2) and that every target exists, renders every page at 1440×900 in
 * headless Chrome (fails on console errors, page errors and failed requests), runs axe-core, and saves full-page
 * screenshots to /tmp/hermes-sparks/shots/<variant>-<page>-<state>.png.
 */
import { existsSync, mkdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import puppeteer from "puppeteer-core";
import { validateRevision } from "../../../src/schema/validate.ts";

const HERE = import.meta.dir;
const OUT = join(HERE, "out");
const SHOTS = "/tmp/hermes-sparks/shots";
mkdirSync(SHOTS, { recursive: true });

const manifest = await Bun.file(join(HERE, "manifest.json")).json();
const problems: string[] = [];
const issues = validateRevision({ schema: "hermes.round/v2", source: { path: OUT }, review_title: "Sparks screens", context: "check", ...manifest });
for (const i of issues) problems.push(`manifest: ${JSON.stringify(i)}`);

const targets: { name: string; file: string }[] = [];
for (const p of manifest.pages)
  for (const s of p.states)
    for (const [v, t] of Object.entries(s.targets as Record<string, string>)) {
      const file = resolve(OUT, t);
      if (!existsSync(file)) problems.push(`missing target ${t}`);
      targets.push({ name: `${v}-${p.id}-${s.id}`, file });
    }

const axeSource = await Bun.file(join(HERE, "../../../node_modules/axe-core/axe.min.js")).text();
// Served over HTTP like the Hub's /r/* frames (file:// would block axe's stylesheet fetches as cross-origin).
const server = Bun.serve({ port: 0, fetch: (req) => new Response(Bun.file(join(OUT, decodeURIComponent(new URL(req.url).pathname)))) });
const browser = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const axeSummary: string[] = [];
for (const t of targets) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  page.on("console", (m) => m.type() === "error" && problems.push(`${t.name}: console ${m.text()}`));
  page.on("pageerror", (e) => problems.push(`${t.name}: pageerror ${e}`));
  page.on("requestfailed", (r) => problems.push(`${t.name}: request failed ${r.url()} ${r.failure()?.errorText}`));
  page.on("response", (r) => r.status() >= 400 && problems.push(`${t.name}: HTTP ${r.status()} ${r.url()}`));
  await page.goto(`http://localhost:${server.port}/${relative(OUT, t.file)}`, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  // Dialogs pop and toasts rise in from opacity 0 (hh-pop, hh-enter); shoot the settled frame, not the first one.
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (overflow > 0) problems.push(`${t.name}: page is ${overflow}px wider than the viewport`);
  await page.screenshot({ path: `${SHOTS}/${t.name}.png`, fullPage: true });
  await page.evaluate(axeSource);
  const result = (await page.evaluate(async () => {
    // @ts-expect-error axe is injected above
    const r = await axe.run(document, { resultTypes: ["violations"] });
    return r.violations.map((v: { id: string; impact: string; nodes: { target: string[] }[] }) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => n.target.join(" ")) }));
  })) as { id: string; impact: string; nodes: string[] }[];
  for (const v of result) {
    axeSummary.push(`${t.name}: ${v.impact} ${v.id} ×${v.nodes.length}`);
    if (v.impact === "serious" || v.impact === "critical") problems.push(`${t.name}: axe ${v.impact} ${v.id} at ${v.nodes.slice(0, 3).join(" | ")}`);
  }
  await page.close();
}
await browser.close();
server.stop(true);

console.log(`${targets.length} pages rendered, screenshots in ${SHOTS}`);
console.log(axeSummary.length ? `axe violations:\n  ${axeSummary.join("\n  ")}` : "axe: no violations");
if (problems.length) {
  console.error(`PROBLEMS (${problems.length}):\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log("OK: manifest valid, no console errors, no failed requests, no serious or critical axe violations");
