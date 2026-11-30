/**
 * A Revision in Chrome (Design Reviews build R5): the design runs in the viewer's opaque sandbox, which
 * can't reach the Command Center and whose storage is the in-memory shim; the Feed shows the compact card
 * (no render) whose chips open the viewer on a page × state, and whose Approve reaches the Agent as
 * hermes.answer/v2; a dismissed Revision's Comment Drafts wait on the Feed shelf. Opt-in like the other
 * browser checks: `bun run test:browser`.
 */
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type AxeCore from "axe-core";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { migrate } from "../../src/db/db.ts";
import { Engine } from "../../src/hub/engine.ts";
import { startServer } from "../../src/hub/server.ts";

const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const enabled = process.env.HERMES_BROWSER_TESTS === "1" && existsSync(CHROME);

/** The design reports what it could do into data-result once its probes settle. */
const PROBE = `<!doctype html><html><head><title>Probe</title></head><body><h1>Home</h1><script>
(async () => {
  const r = { origin: window.origin };
  try { localStorage.setItem("k", "v"); r.storage = localStorage.getItem("k"); } catch (e) { r.storage = "threw"; }
  try { const res = await fetch("/cc/rounds"); r.cc = res.status; } catch (e) { r.cc = "blocked"; }
  try { r.parent = String(window.parent.document.title); } catch (e) { r.parent = "blocked"; }
  document.body.dataset.result = JSON.stringify(r);
})();
</script></body></html>`;
/** A root-relative stylesheet: the Revision carries a `root_relative_urls` warning. */
const PRICING = `<!doctype html><html><head><title>Pricing</title><link rel="stylesheet" href="/site.css"></head><body><h1>Pricing</h1></body></html>`;

function freePort(): number {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = probe.port;
  probe.stop(true);
  return port;
}

let url = "";
let token = "";
let dir = "";
let stopServer: () => void = () => {};
let browser: Browser | undefined;

async function revise(name: string, title: string): Promise<{ round_id: string; design_review_id: string }> {
  const site = join(dir, name);
  mkdirSync(site);
  writeFileSync(join(site, "home.html"), PROBE);
  writeFileSync(join(site, "pricing.html"), PRICING);
  const res = await fetch(`${url}/v1/revisions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Hermes-Session": token },
    body: JSON.stringify({
      schema: "hermes.round/v2",
      source: { path: site },
      review_title: title,
      pages: [
        { id: "home", label: "Home", states: [{ id: "default", label: "Default", target: "home.html" }] },
        { id: "pricing", label: "Pricing", states: [{ id: "monthly", label: "Monthly", target: "pricing.html" }] },
      ],
    }),
  });
  expect(res.status).toBe(201);
  return res.json();
}

async function axe(page: Page): Promise<string[]> {
  await page.evaluate(await Bun.file(require.resolve("axe-core/axe.min.js")).text());
  return page.evaluate(async () => {
    const injected = window as unknown as { axe: typeof AxeCore };
    const result = await injected.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } });
    return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
}

describe.skipIf(!enabled)("a Revision in the Command Center (Chrome)", () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "hermes-dr-browser-"));
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const port = freePort();
    url = `http://127.0.0.1:${port}`;
    const engine = new Engine(db, url, undefined, undefined, undefined, join(dir, "contents"));
    const server = await startServer(engine, port);
    stopServer = () => void server.stop(true);
    token = engine.upsertSession({ kind: "claude-code", session_key: "dr-frame", label: "site" }).token;
    browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
  });

  afterAll(async () => {
    await browser?.close();
    stopServer();
    rmSync(dir, { recursive: true, force: true });
  });

  test("the viewer's frame is isolated; the compact card opens the viewer and its Approve sends a v2 Answer", async () => {
    const { round_id, design_review_id } = await revise("pricing-site", "Pricing");
    const page = await browser!.newPage();
    await page.setViewport({ width: 1280, height: 900 });

    // The design runs in the viewer's opaque sandbox: no origin, shimmed storage, no Hub, no parent.
    await page.goto(`${url}/reviews/${design_review_id}?at=home/default`, { waitUntil: "load" });
    const frame = await page.waitForFrame((f) => f.url().includes("/r/") && f.url().endsWith("/home.html"));
    await frame.waitForSelector("body[data-result]");
    const result = JSON.parse(await frame.$eval("body", (b) => (b as HTMLElement).dataset.result!));
    expect(result).toEqual({ origin: "null", storage: "v", cc: "blocked", parent: "blocked" });
    expect(await page.$eval(".hh-viewer iframe.hh-design-frame", (f) => f.getAttribute("sandbox"))).not.toContain("allow-same-origin");

    // The compact card: no render, chips with their Verdict words, the facts, Open viewer, Close review.
    await page.goto(`${url}/`, { waitUntil: "load" });
    const card = `li[id="${round_id}"]`;
    await page.waitForSelector(`${card} .hh-revision-chip`);
    expect(await page.$(`${card} iframe`)).toBeNull();
    expect(await page.$eval(card, (e) => e.textContent)).toContain("Pending · Design Review");
    const chips = await page.$$eval(`${card} .hh-revision-chip`, (as) => as.map((a) => [a.getAttribute("href"), a.textContent]));
    expect(chips).toEqual([
      [`/reviews/${design_review_id}?at=home/default`, "Home · DefaultNot reviewed"],
      [`/reviews/${design_review_id}?at=pricing/monthly`, "Pricing · MonthlyNot reviewed"],
    ]);
    const facts = await page.$eval(`${card} .hh-revision-facts`, (e) => e.textContent);
    expect(facts).toContain("0 of 2 approved");
    expect(facts).toContain("0 open Comments");
    expect(facts).toContain("0 Drafts");
    expect(await page.$eval(`${card} .hh-alert`, (e) => e.textContent)).toContain("1 file use root-relative URLs and may not load: pricing.html");
    expect(await page.$eval(`${card} a.hh-link`, (a) => [a.getAttribute("href"), a.textContent])).toEqual([`/reviews/${design_review_id}`, "Open viewer"]);
    const buttons = await page.$$eval(`${card} .hh-answer-bar button`, (bs) => bs.map((b) => b.textContent?.trim()));
    expect(buttons.some((b) => b?.startsWith("Close review"))).toBe(true);
    expect(buttons.some((b) => b?.includes("Ask advisor"))).toBe(false);
    expect(await axe(page)).toEqual([]);

    // A chip opens the viewer on its page × state, in place.
    await page.click(`${card} a.hh-revision-chip[href$="pricing/monthly"]`);
    await page.waitForSelector('button.hh-viewer-scope[aria-current="true"]');
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(`/reviews/${design_review_id}?at=pricing/monthly`);
    expect(await page.$eval('button.hh-viewer-scope[aria-current="true"] .hh-viewer-scope-name', (e) => e.textContent)).toBe("Monthly");

    // Approve on the card sends the Round Draft as a v2 Answer.
    await page.goto(`${url}/`, { waitUntil: "load" });
    await page.waitForSelector(`input[name="${round_id}-verdict-pick"][value="approve"]`);
    await page.click(`input[name="${round_id}-verdict-pick"][value="approve"]`);
    await page.click(`${card} button[type=submit]`);
    const answer = await (await fetch(`${url}/v1/rounds/${round_id}?wait=5`, { headers: { "Hermes-Session": token } })).json();
    expect(answer).toMatchObject({ schema: "hermes.answer/v2", outcome: "answered", design: { status: "approved", overall: { verdict: "approve" } } });
    await page.close();
  }, 60_000);

  test("a dismissed Revision's Comment Drafts wait on the Feed shelf", async () => {
    const { round_id, design_review_id } = await revise("checkout-site", "Checkout");
    const put = await fetch(`${url}/cc/design-reviews/${design_review_id}/comment-drafts`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        new: [{ page: "home", state: "default", text: "Total is hidden", viewport: 1440, theme: "light" }],
        resolve: [],
        reopen: [],
        withdraw: [],
      }),
    });
    expect(put.ok).toBe(true);

    const page = await browser!.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    await page.goto(`${url}/`, { waitUntil: "load" });
    const card = `li[id="${round_id}"]`;
    await page.waitForSelector(`${card} .hh-revision-facts`);
    expect(await page.$eval(`${card} .hh-revision-facts`, (e) => e.textContent)).toContain("1 Draft");
    // A Pending Revision keeps its Drafts on its card, not on the shelf.
    expect(await page.$(".hh-feed-shelf")).toBeNull();

    await page.click(`${card} button[aria-controls="${round_id}-dismiss"]`);
    await page.waitForSelector(`#${round_id}-dismiss button[data-variant="destructive"]`);
    await page.click(`#${round_id}-dismiss button[data-variant="destructive"]`);
    const answer = await (await fetch(`${url}/v1/rounds/${round_id}?wait=5`, { headers: { "Hermes-Session": token } })).json();
    expect(answer).toMatchObject({ outcome: "dismissed" });

    await page.waitForSelector(".hh-feed-shelf .hh-feed-shelf-item");
    const shelf = await page.$eval(".hh-feed-shelf", (e) => e.textContent);
    expect(shelf).toContain("Drafts go out with the next Revision's Send.");
    const entries = await page.$$eval(".hh-feed-shelf-item", (lis) =>
      lis.map((li) => [li.querySelector(".hh-feed-shelf-title")?.textContent, li.querySelector(".hh-mono-sm")?.textContent, li.querySelector("a")?.getAttribute("href")]),
    );
    expect(entries).toEqual([["Checkout", "1 Draft", `/reviews/${design_review_id}`]]);
    // Not a Round: no index entry for it.
    expect(await page.$$eval(".hh-feed-index-title", (ts) => ts.map((t) => t.textContent))).not.toContain("Checkout");
    expect(await axe(page)).toEqual([]);
    await page.close();
  }, 60_000);
});
