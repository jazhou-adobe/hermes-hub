/**
 * The Design Review viewer in Playwright WebKit and Chromium (Design Reviews build R5): the viewer's theme reaches
 * `prefers-color-scheme` inside the opaque frame live, and the frame's popups open as top-level pages outside the
 * sandbox while the `/r/*` CSP keeps them opaque (design-review-viewer spec: Theme, Frames; ADR 0005).
 * Opt-in: `bun run test:browser`. Browsers come from the Playwright cache that playwright-core's browsers.json pins.
 */
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, type BrowserType, chromium, type Frame, webkit } from "playwright-core";
import { migrate } from "../../src/db/db.ts";
import { Engine } from "../../src/hub/engine.ts";
import { startServer } from "../../src/hub/server.ts";

const enabled = process.env.HERMES_BROWSER_TESTS === "1";

/** Reports its `prefers-color-scheme` into data-dark, live; a token set once per document detects reloads. */
const home = `<!doctype html><html><head><title>Home</title></head><body><h1>Home</h1>
<a id="pop" target="_blank" href="other.html">Other</a>
<button id="open" type="button" onclick="window.open('other.html')">Open</button>
<script>
document.body.dataset.token = String(Math.random());
const mq = matchMedia("(prefers-color-scheme: dark)");
const put = () => { document.body.dataset.dark = String(mq.matches); };
put(); mq.addEventListener("change", put);
</script></body></html>`;
const other = `<!doctype html><html><head><title>Other</title></head><body><h1>Other</h1></body></html>`;

function freePort(): number {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = probe.port;
  probe.stop(true);
  return port;
}

/** Waits for the frame's live data-dark to reach `want`, then asserts it, so a miss reports the observed value. */
async function expectDark(frame: Frame, want: "true" | "false"): Promise<void> {
  await frame.waitForSelector(`body[data-dark="${want}"]`, { state: "attached", timeout: 5_000 }).catch(() => {});
  expect(await frame.$eval("body", (b) => (b as HTMLElement).dataset.dark)).toBe(want);
}

let url = "";
let dir = "";
let reviewId = "";
let stopServer: () => void = () => {};
const browsers: Browser[] = [];

const engines: [string, BrowserType][] = [
  ["WebKit", webkit],
  ["Chromium", chromium],
];

describe.skipIf(!enabled)("the Design Review viewer in WebKit and Chromium", () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "hermes-dr-engines-"));
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const port = freePort();
    url = `http://127.0.0.1:${port}`;
    const engine = new Engine(db, url, undefined, undefined, undefined, join(dir, "contents"));
    const server = await startServer(engine, port);
    stopServer = () => void server.stop(true);
    const token = engine.upsertSession({ kind: "claude-code", session_key: "dr-engines", label: "site" }).token;

    const site = join(dir, "site");
    mkdirSync(site);
    writeFileSync(join(site, "home.html"), home);
    writeFileSync(join(site, "other.html"), other);
    const res = await fetch(`${url}/v1/revisions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Hermes-Session": token },
      body: JSON.stringify({
        schema: "hermes.round/v2",
        source: { path: site },
        review_title: "Site",
        pages: [{ id: "home", label: "Home", states: [{ id: "default", label: "Default", target: "home.html" }] }],
        rubric: { scale: { min: 1, max: 5, labels: { "1": "Poor", "5": "Great" } }, criteria: [{ id: "clarity", label: "Clarity" }] },
      }),
    });
    expect(res.status).toBe(201);
    reviewId = (await res.json()).design_review_id;
  });

  afterAll(async () => {
    await Promise.all(browsers.map((b) => b.close()));
    stopServer();
    rmSync(dir, { recursive: true, force: true });
  });

  for (const [name, launcher] of engines) {
    test(
      `${name}: theme reaches prefers-color-scheme in the opaque frame; popups open outside the sandbox`,
      async () => {
        const browser = await launcher.launch({ headless: true });
        browsers.push(browser);
        // colorScheme: null — no media emulation while the explicit themes run. Chromium applies emulated media to
        // every frame, overriding the iframe's own `color-scheme`, which would mask what the viewer sets.
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: null });
        const page = await context.newPage();
        const viewerUrl = `${url}/reviews/${reviewId}`;
        await page.goto(viewerUrl, { waitUntil: "load" });

        const el = await page.waitForSelector(".hh-viewer iframe.hh-design-frame", { state: "attached" });
        const frame = (await el.contentFrame())!;
        await frame.waitForURL(/\/home\.html$/);
        await frame.waitForSelector("body[data-dark][data-token]", { state: "attached" });
        const docToken = () => frame.$eval("body", (b) => (b as HTMLElement).dataset.token);
        const loaded = await docToken();
        const theme = (label: "Light" | "Dark" | "System") =>
          page.getByRole("group", { name: "Theme" }).getByRole("button", { name: label, exact: true }).click();

        // The frame is opaque.
        expect(await frame.evaluate(() => window.origin)).toBe("null");

        // Explicit themes beat the Command Center's own scheme: the viewer's color-scheme drives the frame. Start
        // with the theme opposite to the Command Center's, so a frame that merely inherited it would fail.
        const ccDark = await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches);
        const [opposite, same] = ccDark ? (["Light", "Dark"] as const) : (["Dark", "Light"] as const);
        await theme(opposite);
        await expectDark(frame, ccDark ? "false" : "true");
        await theme(same);
        await expectDark(frame, ccDark ? "true" : "false");
        await theme(opposite);
        await expectDark(frame, ccDark ? "false" : "true");

        // System follows the Command Center's scheme, live (now emulated on the page, so it can flip).
        await page.emulateMedia({ colorScheme: "dark" });
        await theme("System");
        await expectDark(frame, "true");
        await page.emulateMedia({ colorScheme: "light" });
        await expectDark(frame, "false");
        await page.emulateMedia({ colorScheme: "dark" });
        await expectDark(frame, "true");

        // None of that reloaded the frame.
        expect(await docToken()).toBe(loaded);

        // Popups: a target=_blank link and window.open each open a top-level page; the Command Center stays put.
        for (const selector of ["#pop", "#open"]) {
          const [popup] = await Promise.all([context.waitForEvent("page"), frame.click(selector)]);
          await popup.waitForLoadState("load");
          expect(new URL(popup.url()).pathname).toMatch(/^\/r\/[^/]+\/other\.html$/);
          expect(await popup.evaluate(() => window.parent === window && window.top === window)).toBe(true);
          expect(await popup.evaluate(() => window.origin)).toBe("null");
          expect(page.url()).toBe(viewerUrl);
          await popup.close();
        }
        expect(page.url()).toBe(viewerUrl);
        expect(await docToken()).toBe(loaded);

        await context.close();
      },
      60_000,
    );
  }
});
