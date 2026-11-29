/**
 * The Design Review viewer at /reviews/<id> in Chrome (Design Reviews build R5, Rail slice): axe on the
 * page, the viewer keys, the theme reaching `prefers-color-scheme` inside the opaque frame, and a Send
 * that carries a page × state Verdict and a drafted Comment. Opt-in: `bun run test:browser`.
 */
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type AxeCore from "axe-core";
import puppeteer, { type Browser, type Frame, type Page } from "puppeteer-core";
import { migrate } from "../../src/db/db.ts";
import { Engine } from "../../src/hub/engine.ts";
import { startServer } from "../../src/hub/server.ts";

const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const enabled = process.env.HERMES_BROWSER_TESTS === "1" && existsSync(CHROME);

/** Reports its `prefers-color-scheme` into data-dark, live, so a theme change shows without a reload. */
const design = (name: string) => `<!doctype html><html><head><title>${name}</title></head><body><h1>${name}</h1><script>
const mq = matchMedia("(prefers-color-scheme: dark)");
const put = () => { document.body.dataset.dark = String(mq.matches); };
put(); mq.addEventListener("change", put);
</script></body></html>`;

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

async function designFrame(page: Page, suffix: string): Promise<Frame> {
  for (let i = 0; i < 50; i++) {
    const frame = page.frames().find((f) => f.url().includes("/r/") && f.url().endsWith(suffix));
    if (frame) return frame;
    await Bun.sleep(100);
  }
  throw new Error(`no frame ending ${suffix}`);
}

async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean): Promise<T> {
  let v = await read();
  for (let i = 0; i < 50 && !ok(v); i++) {
    await Bun.sleep(100);
    v = await read();
  }
  return v;
}

describe.skipIf(!enabled)("the Design Review viewer (Chrome)", () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "hermes-dr-viewer-"));
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const port = freePort();
    url = `http://127.0.0.1:${port}`;
    const engine = new Engine(db, url, undefined, undefined, undefined, join(dir, "contents"));
    const server = await startServer(engine, port);
    stopServer = () => void server.stop(true);
    token = engine.upsertSession({ kind: "claude-code", session_key: "dr-viewer", label: "site" }).token;
    browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
  });

  afterAll(async () => {
    await browser?.close();
    stopServer();
    rmSync(dir, { recursive: true, force: true });
  });

  test("axe, keys, theme in the opaque frame, and a Send with a scope Verdict and a Comment", async () => {
    const site = join(dir, "site");
    mkdirSync(site);
    writeFileSync(join(site, "home.html"), design("Home"));
    writeFileSync(join(site, "pricing.html"), design("Pricing"));
    const res = await fetch(`${url}/v1/revisions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Hermes-Session": token },
      body: JSON.stringify({
        schema: "hermes.round/v2",
        source: { path: site },
        review_title: "Site",
        pages: [
          { id: "home", label: "Home", states: [{ id: "default", label: "Default", target: "home.html" }] },
          { id: "pricing", label: "Pricing", states: [{ id: "monthly", label: "Monthly", target: "pricing.html" }] },
        ],
        rubric: { scale: { min: 1, max: 5, labels: { "1": "Poor", "5": "Great" } }, criteria: [{ id: "clarity", label: "Clarity" }] },
      }),
    });
    expect(res.status).toBe(201);
    const { round_id, design_review_id } = await res.json();

    const page = await browser!.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    // No emulateMediaFeatures: it overrides prefers-color-scheme in every frame and would mask the iframe's color-scheme. Headless Chrome is light.
    await page.goto(`${url}/reviews/${design_review_id}`, { waitUntil: "load" });
    await page.waitForSelector(".hh-viewer iframe.hh-design-frame");

    const axeSource = await Bun.file(require.resolve("axe-core/axe.min.js")).text();
    await page.evaluate(axeSource);
    const violations = await page.evaluate(async () => {
      const injected = window as unknown as { axe: typeof AxeCore };
      const result = await injected.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } });
      return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
    });
    expect(violations).toEqual([]);

    // Theme: Light then Dark reach the opaque frame's prefers-color-scheme live, without a reload.
    const home = await designFrame(page, "/home.html");
    await home.waitForSelector("body[data-dark]");
    const dark = () => home.$eval("body", (b) => (b as HTMLElement).dataset.dark);
    await page.click('[role="group"][aria-label="Theme"] button:nth-of-type(1)');
    expect(await until(dark, (v) => v === "false")).toBe("false");
    await page.click('[role="group"][aria-label="Theme"] button:nth-of-type(2)');
    expect(await until(dark, (v) => v === "true")).toBe("true");
    expect(await home.evaluate(() => window.origin)).toBe("null");

    // j moves to Pricing · Monthly; a approves it in the Round Draft.
    await page.keyboard.press("j");
    await page.waitForSelector('.hh-viewer-scope[aria-current="true"]');
    expect(await page.$eval('.hh-viewer-scope[aria-current="true"] .hh-viewer-scope-name', (e) => e.textContent)).toBe("Monthly");
    await designFrame(page, "/pricing.html");
    await page.keyboard.press("a");
    const draft = await until(
      async () => (await (await fetch(`${url}/cc/rounds/${round_id}`)).json()).view.draft,
      (d) => d?.design?.scopes?.[0]?.verdict === "approve",
    );
    expect(draft.design.scopes).toEqual([{ page: "pricing", state: "monthly", verdict: "approve" }]);

    // c focuses the composer; typing saves a Comment Draft on the Design Review.
    await page.keyboard.press("c");
    await page.waitForFunction(() => document.activeElement?.id === "viewer-composer");
    await page.keyboard.type("Annual toggle is hard to find");
    const drafts = await until(
      async () => (await (await fetch(`${url}/cc/design-reviews/${design_review_id}`)).json()).comment_drafts,
      (d) => d.new.length === 1 && d.new[0].text === "Annual toggle is hard to find",
    );
    expect(drafts.new[0]).toMatchObject({ page: "pricing", state: "monthly", viewport: 1440, theme: "dark" });

    // ⌘↵ (Ctrl here) sends from inside the text field.
    await page.keyboard.down("Control");
    await page.keyboard.press("Enter");
    await page.keyboard.up("Control");
    const answer = await (await fetch(`${url}/v1/rounds/${round_id}?wait=5`, { headers: { "Hermes-Session": token } })).json();
    expect(answer).toMatchObject({
      schema: "hermes.answer/v2",
      outcome: "answered",
      design: {
        status: "open",
        overall: { verdict: null },
        scopes: [
          { page: "home", state: "default", verdict: null },
          { page: "pricing", state: "monthly", verdict: "approve", verdict_revision: 1 },
        ],
        comments: [{ id: "c1", change: "new", page: "pricing", state: "monthly", text: "Annual toggle is hard to find", theme: "dark" }],
      },
    });
    await page.waitForSelector(".hh-viewer [role=status]");
    expect(await page.$eval(".hh-viewer [role=status]", (e) => e.textContent)).toContain("Revision sent");
    expect(await page.$eval(".hh-viewer-head .hh-badge", (e) => e.textContent)).toBe("Open");
    await page.close();
  }, 60_000);
});
