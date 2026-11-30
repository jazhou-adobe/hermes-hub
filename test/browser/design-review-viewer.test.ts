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
import { deflateSync } from "node:zlib";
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

/** A plain white RGB PNG of the given size, for a screenshots Design Review. */
function png(width: number, height: number): Uint8Array {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes: Uint8Array) => {
    let c = 0xffffffff;
    for (const b of bytes) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Uint8Array) => {
    const body = new Uint8Array([...new TextEncoder().encode(type), ...data]);
    const out = new DataView(new ArrayBuffer(12 + data.length));
    out.setUint32(0, data.length);
    new Uint8Array(out.buffer).set(body, 4);
    out.setUint32(8 + data.length, crc(body));
    return new Uint8Array(out.buffer);
  };
  const ihdr = new DataView(new ArrayBuffer(13));
  ihdr.setUint32(0, width);
  ihdr.setUint32(4, height);
  ihdr.setUint8(8, 8);
  ihdr.setUint8(9, 2);
  const raw = new Uint8Array(height * (1 + width * 3)).fill(255);
  for (let y = 0; y < height; y++) raw[y * (1 + width * 3)] = 0;
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", new Uint8Array(ihdr.buffer)), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array())];
  return new Uint8Array(parts.flatMap((p) => [...p]));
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

  test("Board opens a tile in Rail, History shows what was sent, screenshots show as images, and touch gets a Pages sheet", async () => {
    const site = join(dir, "board");
    mkdirSync(join(site, "a"), { recursive: true });
    mkdirSync(join(site, "b"), { recursive: true });
    for (const v of ["a", "b"]) for (const p of ["home", "pricing"]) writeFileSync(join(site, v, `${p}.html`), design(`${p} ${v}`));
    const targets = (p: string) => ({ a: `a/${p}.html`, b: `b/${p}.html` });
    const manifest = {
      schema: "hermes.round/v2",
      source: { path: site },
      review_title: "Board",
      variants: [
        { id: "a", label: "Calm" },
        { id: "b", label: "Bold" },
      ],
      pages: [
        { id: "home", label: "Home", states: [{ id: "default", label: "Default", targets: targets("home") }] },
        { id: "pricing", label: "Pricing", states: [{ id: "monthly", label: "Monthly", targets: targets("pricing") }] },
      ],
    };
    const submit = async (body: object) =>
      (await fetch(`${url}/v1/revisions`, { method: "POST", headers: { "Content-Type": "application/json", "Hermes-Session": token }, body: JSON.stringify(body) })).json();
    const rev1 = await submit(manifest);
    const send = await fetch(`${url}/cc/rounds/${rev1.round_id}/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ overall: { verdict: null, note: "Closer" }, scopes: [{ page: "pricing", state: "monthly", verdict: "approve" }], pick: { variant: "b" } }),
    });
    expect(send.status).toBe(200);
    await submit({ ...manifest, design_review_id: rev1.design_review_id });

    const page = await browser!.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    await page.goto(`${url}/reviews/${rev1.design_review_id}`, { waitUntil: "load" });
    await page.waitForSelector(".hh-viewer iframe.hh-design-frame");

    // b: one tile per page × state × variant; opening Pricing · Monthly · Bold returns to Rail there.
    await page.keyboard.press("b");
    await page.waitForSelector(".hh-viewer-tile");
    expect(await page.$$eval(".hh-viewer-tile .hh-label", (els) => els.map((e) => e.textContent))).toEqual([
      "Home · Default · Calm",
      "Home · Default · Bold",
      "Pricing · Monthly · Calm",
      "Pricing · Monthly · Bold",
    ]);
    await page.waitForSelector(".hh-viewer-tile[data-live='true'] iframe");
    await page.$eval(".hh-viewer-tile:nth-of-type(4) .hh-viewer-tile-open", (b) => (b as HTMLButtonElement).click());
    await page.waitForSelector(".hh-viewer-frames");
    expect(await page.$eval('.hh-viewer-scope[aria-current="true"] .hh-viewer-scope-name', (e) => e.textContent)).toBe("Monthly");

    // History: Rev 1's sent feedback, no render.
    await page.click("#viewer-tab-history");
    await page.waitForSelector(".hh-viewer-history");
    const history = await page.$eval(".hh-viewer-history", (e) => (e as HTMLElement).innerText);
    expect(history).toContain("Rev 1");
    expect(history).toContain("No overall verdict (changes requested): Closer");
    expect(history).toContain("Pricing · Monthly: Approved");
    expect(history).toContain("Bold");
    expect(await page.$$(".hh-viewer-history iframe, .hh-viewer-history img")).toHaveLength(0);

    // Screenshots: plain images at the preset nearest the capture (780px wide reads as 390 @2x); no Theme toggle.
    const shots = join(dir, "shots");
    mkdirSync(shots);
    writeFileSync(join(shots, "phone.png"), png(780, 40));
    const shotRev = await submit({ schema: "hermes.round/v2", source: { path: shots }, review_title: "Shots" });
    await page.goto(`${url}/reviews/${shotRev.design_review_id}`, { waitUntil: "load" });
    await page.waitForSelector(".hh-viewer img.hh-design-image");
    expect(await page.$$(".hh-viewer iframe")).toHaveLength(0);
    expect(await page.$$eval('[role="group"][aria-label="Viewport"] button', (els) => els.map((e) => e.textContent))).toEqual(["390"]);
    expect(await page.$('[role="group"][aria-label="Theme"]')).toBeNull();

    // Touch: the page × state list moves into a Pages sheet; the rail stays beside the stage.
    await page.setViewport({ width: 1180, height: 820, isMobile: true, hasTouch: true });
    await page.goto(`${url}/reviews/${rev1.design_review_id}`, { waitUntil: "load" });
    await page.waitForSelector(".hh-viewer[data-sheet='true'] iframe.hh-design-frame");
    expect(await page.$(".hh-viewer > .hh-viewer-scopes")).toBeNull();
    await page.click(".hh-viewer-head button[aria-haspopup='dialog']");
    await page.waitForSelector("dialog.hh-viewer-sheet[open] .hh-viewer-scope");
    // axe reads colours mid-fade as low contrast: let the sheet's entrance finish first.
    await page.waitForFunction(() => document.querySelector("dialog[open]")!.getAnimations({ subtree: true }).every((a) => a.playState === "finished"));
    await page.evaluate(await Bun.file(require.resolve("axe-core/axe.min.js")).text());
    const violations = await page.evaluate(async () => {
      const injected = window as unknown as { axe: typeof AxeCore };
      const result = await injected.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } });
      return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
    });
    expect(violations).toEqual([]);
    await page.close();
  }, 60_000);
});
