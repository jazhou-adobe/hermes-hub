/**
 * The Design Reviews page at /reviews in Chrome (Design Reviews build R5): axe on the page, one row
 * per Design Review with its status, "N of M approved" and Draft count, the side-nav entry current,
 * and a row opening the viewer. Opt-in: `bun run test:browser`.
 */
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type AxeCore from "axe-core";
import puppeteer, { type Browser } from "puppeteer-core";
import { migrate } from "../../src/db/db.ts";
import { Engine } from "../../src/hub/engine.ts";
import { startServer } from "../../src/hub/server.ts";

const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const enabled = process.env.HERMES_BROWSER_TESTS === "1" && existsSync(CHROME);

function freePort(): number {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = probe.port;
  probe.stop(true);
  return port;
}

let url = "";
let dir = "";
let stopServer: () => void = () => {};
let browser: Browser | undefined;

async function submit(token: string, title: string, site: string): Promise<string> {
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
      rubric: { scale: { min: 1, max: 5, labels: { "1": "Poor", "5": "Great" } }, criteria: [{ id: "clarity", label: "Clarity" }] },
    }),
  });
  expect(res.status).toBe(201);
  return (await res.json()).design_review_id;
}

describe.skipIf(!enabled)("the Design Reviews page (Chrome)", () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "hermes-dr-list-"));
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const port = freePort();
    url = `http://127.0.0.1:${port}`;
    const engine = new Engine(db, url, undefined, undefined, undefined, join(dir, "contents"));
    const server = await startServer(engine, port);
    stopServer = () => void server.stop(true);
    browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
  });

  afterAll(async () => {
    await browser?.close();
    stopServer();
    rmSync(dir, { recursive: true, force: true });
  });

  test(
    "axe, one row per Design Review with status, approved and Drafts, the nav entry current, and a row opening the viewer",
    async () => {
      const session = await fetch(`${url}/v1/sessions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "claude-code", session_key: "dr-list", label: "site" }),
      });
      expect(session.status).toBe(200);
      const { token, callsign } = (await session.json()) as { token: string; callsign: string };

      const site = join(dir, "site");
      mkdirSync(site);
      writeFileSync(join(site, "home.html"), "<!doctype html><title>Home</title><h1>Home</h1>");
      writeFileSync(join(site, "pricing.html"), "<!doctype html><title>Pricing</title><h1>Pricing</h1>");
      const marketing = await submit(token, "Marketing site", site);
      const checkout = await submit(token, "Checkout flow", site);

      const drafts = await fetch(`${url}/cc/design-reviews/${checkout}/comment-drafts`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          new: [{ page: "home", state: "default", variant: null, text: "Hero copy is too long", viewport: 1440, theme: "light" }],
          resolve: [],
          reopen: [],
          withdraw: [],
        }),
      });
      expect(drafts.status).toBe(200);

      const page = await browser!.newPage();
      await page.setViewport({ width: 1440, height: 900 });
      await page.goto(`${url}/reviews`, { waitUntil: "load" });
      await page.waitForSelector(`tr[data-review="${checkout}"]`);
      await page.waitForSelector(`tr[data-review="${marketing}"]`);

      const axeSource = await Bun.file(require.resolve("axe-core/axe.min.js")).text();
      await page.evaluate(axeSource);
      const violations = await page.evaluate(async () => {
        const injected = window as unknown as { axe: typeof AxeCore };
        const result = await injected.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } });
        return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
      });
      expect(violations).toEqual([]);

      const rows = await page.$$eval("tbody tr[data-review]", (trs) =>
        trs.map((tr) => ({ id: (tr as HTMLElement).dataset.review, cells: [...tr.querySelectorAll("td")].map((td) => td.textContent!.trim()) })),
      );
      // Both rows show, the Comment Draft's Design Review touched last; columns per the table head.
      expect(rows.map((r) => r.id).sort()).toEqual([checkout, marketing].sort());
      for (const [id, title, draftWord] of [
        [marketing, "Marketing site", "None"],
        [checkout, "Checkout flow", "1 Draft"],
      ] as const) {
        const [name, status, rev, approved, comments, draftCell, at] = rows.find((r) => r.id === id)!.cells;
        expect(name).toContain(title);
        expect(status).toContain("In review");
        expect(status).toContain(callsign);
        expect(rev).toBe("Rev 1");
        expect(approved).toBe("0 of 2 pages approved");
        expect(comments).toBe("0");
        expect(draftCell).toBe(draftWord);
        expect(at).toMatch(/\d\d:\d\d/);
      }

      const nav = '#side-nav a[href="/reviews"]';
      expect(await page.$eval(nav, (a) => a.getAttribute("aria-current"))).toBe("page");

      // A row opens the viewer at /reviews/<id>; the nav entry stays current there.
      await page.click(`tr[data-review="${checkout}"] a.hh-link`);
      await page.waitForSelector("section.hh-viewer");
      expect(new URL(page.url()).pathname).toBe(`/reviews/${checkout}`);
      expect(await page.$eval(nav, (a) => a.getAttribute("aria-current"))).toBe("page");
      await page.close();
    },
    60_000,
  );
});
