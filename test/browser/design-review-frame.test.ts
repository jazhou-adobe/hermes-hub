/**
 * The Revision card in Chrome (Design Reviews build R1): the design runs in an opaque sandbox that
 * can't reach the Command Center, its storage is the in-memory shim, and the Human's Approve reaches
 * the Agent as hermes.answer/v2. Opt-in like the other browser checks: `bun run test:browser`.
 */
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import puppeteer, { type Browser, type Frame } from "puppeteer-core";
import { migrate } from "../../src/db/db.ts";
import { Engine } from "../../src/hub/engine.ts";
import { startServer } from "../../src/hub/server.ts";

const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const enabled = process.env.HERMES_BROWSER_TESTS === "1" && existsSync(CHROME);

/** The design reports what it could do into data-result once its probes settle. */
const DESIGN = `<!doctype html><html><head><title>Probe</title></head><body><h1>Pricing</h1><script>
(async () => {
  const r = { origin: window.origin };
  try { localStorage.setItem("k", "v"); r.storage = localStorage.getItem("k"); } catch (e) { r.storage = "threw"; }
  try { const res = await fetch("/cc/rounds"); r.cc = res.status; } catch (e) { r.cc = "blocked"; }
  try { r.parent = String(window.parent.document.title); } catch (e) { r.parent = "blocked"; }
  document.body.dataset.result = JSON.stringify(r);
})();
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

  test("the design is isolated from the Hub, and Approve in the card sends a v2 Answer", async () => {
    writeFileSync(join(dir, "probe.html"), DESIGN);
    const res = await fetch(`${url}/v1/revisions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Hermes-Session": token },
      body: JSON.stringify({ schema: "hermes.round/v2", source: { path: join(dir, "probe.html") }, review_title: "Pricing" }),
    });
    expect(res.status).toBe(201);
    const { round_id } = await res.json();

    const page = await browser!.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    await page.goto(`${url}/`, { waitUntil: "load" });
    await page.waitForSelector("iframe.hh-design-frame");

    let frame: Frame | undefined;
    for (let i = 0; i < 50 && !frame; i++) {
      frame = page.frames().find((f) => f.url().includes("/r/") && f.url().endsWith("/probe.html"));
      if (!frame) await Bun.sleep(100);
    }
    expect(frame).toBeDefined();
    await frame!.waitForSelector("body[data-result]");
    const result = JSON.parse(await frame!.$eval("body", (b) => (b as HTMLElement).dataset.result!));
    expect(result).toEqual({ origin: "null", storage: "v", cc: "blocked", parent: "blocked" });

    await page.click(`input[name="${round_id}-verdict-pick"][value="approve"]`);
    await page.click("button[type=submit]");
    const answer = await (await fetch(`${url}/v1/rounds/${round_id}?wait=5`, { headers: { "Hermes-Session": token } })).json();
    expect(answer).toMatchObject({ schema: "hermes.answer/v2", outcome: "answered", design: { status: "approved", overall: { verdict: "approve" } } });
    await page.close();
  });
});
