/**
 * Dev-server Revisions against real Next, Vite and Astro apps (Design Reviews build R6, revision-contents
 * spec §7): each renders in the viewer through the Preview proxy, an edit comes through its HMR bridge and
 * moves the generation that the next Verdict and Comment carry, and the frame's origin can't use the Hub's
 * `/cc/*`. Opt-in twice over, because the first run installs the three frameworks from npm:
 * `bun run test:dev-servers`. Installs are cached under the OS temp dir, keyed by version.
 */
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import puppeteer, { type Browser, type Frame, type Page } from "puppeteer-core";
import { migrate } from "../../src/db/db.ts";
import { Engine } from "../../src/hub/engine.ts";
import type { Logger } from "../../src/hub/log.ts";
import { startServer } from "../../src/hub/server.ts";

const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const enabled = process.env.HERMES_BROWSER_TESTS === "1" && process.env.HERMES_DEV_SERVER_TESTS === "1" && existsSync(CHROME);
const CACHE = join(tmpdir(), "hermes-hub-dev-servers");
/** The Node that runs the dev servers; Astro 7 needs a newer one than many Macs carry. */
const NODE = process.env.NODE_BIN ?? "node";
/** The dev servers choose their own mode: `bun test` sets NODE_ENV=test. */
const { NODE_ENV: _testMode, ...devEnv } = process.env;

function nodeAtLeast(min: string): boolean {
  const have = Bun.spawnSync([NODE, "--version"]).stdout.toString().trim().replace(/^v/, "").split(".").map(Number);
  const want = min.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((have[i] ?? 0) !== want[i]) return (have[i] ?? 0) > want[i]!;
  return true;
}

interface App {
  name: string;
  dependencies: Record<string, string>;
  /** The page's source file, relative to the app, and its contents showing `text`. */
  page: [string, (text: string) => string];
  /** Other files the app needs. */
  files: Record<string, string>;
  /** The oldest Node the framework runs on, when it is newer than most. */
  node?: string;
  /** argv after `node`, for a dev server on 127.0.0.1:<port>. */
  command: (port: number) => string[];
}

const APPS: App[] = [
  {
    name: "vite",
    dependencies: { vite: "8.4.0" },
    page: ["main.js", (text) => `document.querySelector("h1").textContent = ${JSON.stringify(text)};\n`],
    files: { "index.html": `<!doctype html><html><head><title>Vite</title></head><body><h1></h1><script type="module" src="/main.js"></script></body></html>` },
    command: (port) => ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
  },
  {
    name: "next",
    dependencies: { next: "16.4.6", react: "19.3.1", "react-dom": "19.3.1" },
    page: ["app/page.jsx", (text) => `export default function Page() {\n  return <h1>${text}</h1>;\n}\n`],
    files: { "app/layout.jsx": `export default function RootLayout({ children }) {\n  return (<html lang="en"><body>{children}</body></html>);\n}\n` },
    command: (port) => ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", String(port)],
  },
  {
    name: "astro",
    dependencies: { astro: "7.4.13" },
    page: ["src/pages/index.astro", (text) => `<html lang="en"><head><title>Astro</title></head><body><h1>${text}</h1></body></html>\n`],
    files: {},
    node: "22.23.4",
    // `--ignore-lock`: Astro otherwise detects an AI agent and backgrounds itself, out of reach of the test.
    command: (port) => ["node_modules/astro/bin/astro.mjs", "dev", "--host", "127.0.0.1", "--port", String(port), "--ignore-lock"],
  },
];

function freePort(): number {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = probe.port;
  probe.stop(true);
  return port;
}

function write(path: string, body: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
}

/** The app written fresh into its cache dir, installed on first use. */
async function prepare(app: App): Promise<string> {
  const key = Object.entries(app.dependencies).map(([n, v]) => `${n}@${v}`).join("+");
  const dir = join(CACHE, `${app.name}-${key.replace(/[^\w.@+-]/g, "_")}`);
  write(join(dir, "package.json"), JSON.stringify({ name: `hermes-${app.name}-fixture`, private: true, type: "module", dependencies: app.dependencies }, null, 2));
  for (const [path, body] of Object.entries(app.files)) write(join(dir, path), body);
  write(join(dir, app.page[0]), app.page[1]("Hello v1"));
  for (const stale of [".next", "node_modules/.vite", ".astro"]) rmSync(join(dir, stale), { recursive: true, force: true });
  if (!existsSync(join(dir, "node_modules", Object.keys(app.dependencies)[0]!))) {
    const install = Bun.spawn(["bun", "install"], { cwd: dir, stdout: "ignore", stderr: "pipe" });
    if ((await install.exited) !== 0) throw new Error(`bun install for ${app.name} failed: ${await new Response(install.stderr).text()}`);
  }
  return dir;
}

async function until<T>(get: () => Promise<T>, ok: (v: T) => boolean, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await get().catch(() => undefined as T);
    if (v !== undefined && ok(v)) return v;
    if (Date.now() > end) throw new Error(`timed out; last value ${JSON.stringify(v)}`);
    await Bun.sleep(200);
  }
}

let url = "";
let token = "";
let dir = "";
let stopServer: () => void = () => {};
/** Requests the Hub refused with 403. */
const refused: { method: string; path: string; status: number }[] = [];
let browser: Browser | undefined;

describe.skipIf(!enabled)("dev-server Revisions in Chrome (Next, Vite, Astro)", () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "hermes-dr-dev-"));
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const port = freePort();
    url = `http://127.0.0.1:${port}`;
    const engine = new Engine(db, url, undefined, undefined, undefined, join(dir, "contents"));
    const logger: Logger = {
      log: (_level, event, fields) => {
        if (event === "http.request" && fields?.status === 403) refused.push(fields as (typeof refused)[number]);
      },
      setLevel: () => {},
    };
    const server = await startServer(engine, port, logger);
    stopServer = () => void server.stop(true);
    token = engine.upsertSession({ kind: "claude-code", session_key: "dr-dev", label: "site" }).token;
    browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
  });

  afterAll(async () => {
    await browser?.close();
    stopServer();
    rmSync(dir, { recursive: true, force: true });
  });

  for (const app of APPS) {
    test(`${app.name}: renders through the proxy, HMR moves the generation feedback carries, /cc/* refused from the frame`, async () => {
      const appDir = await prepare(app);
      const devPort = freePort();
      if (app.node && !nodeAtLeast(app.node)) throw new Error(`${app.name} needs Node >= ${app.node}; point NODE_BIN at one (\`${NODE} --version\` is older)`);
      // Outside the app: a log inside it is a watched file that changes on every request.
      const log = join(dir, `${app.name}-dev.log`);
      // Its own process group: Next forks the real server, which must die with it.
      const dev = Bun.spawn([NODE, ...app.command(devPort)], {
        cwd: appDir,
        detached: true,
        stdout: Bun.file(log),
        stderr: Bun.file(log),
        // Without `bun test`'s NODE_ENV=test: under it Astro sees an edit but sends no reload.
        env: { ...devEnv, BROWSER: "none", NEXT_TELEMETRY_DISABLED: "1", ASTRO_TELEMETRY_DISABLED: "1" },
      });
      let page: Page | undefined;
      try {
        const origin = `http://127.0.0.1:${devPort}`;
        await until(() => fetch(`${origin}/`).then((r) => r.status), (s) => s === 200).catch((err: Error) => {
          throw new Error(`${app.name} dev server never answered 200 (log: ${log}): ${err.message}`);
        });

        const submit = await fetch(`${url}/v1/revisions`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "Hermes-Session": token },
          body: JSON.stringify({ schema: "hermes.round/v2", source: { url: `${origin}/` }, review_title: app.name, source_ref: `${app.name}@test` }),
        });
        expect(submit.status).toBe(201);
        const { round_id, design_review_id } = await submit.json();

        page = await browser!.newPage();
        await page.setViewport({ width: 1280, height: 900 });
        refused.length = 0;
        await page.goto(`${url}/reviews/${design_review_id}`, { waitUntil: "domcontentloaded" });
        const isPreview = (f: Frame) => /^http:\/\/127\.0\.0\.1:\d+\//.test(f.url()) && !f.url().startsWith(`${url}/`);
        const frame = await page.waitForFrame(isPreview, { timeout: 60_000 });
        await frame.waitForFunction(() => document.querySelector("h1")?.textContent === "Hello v1", { timeout: 60_000 });
        expect(await page.$eval(".hh-viewer iframe.hh-design-frame", (f) => f.getAttribute("sandbox"))).toBe(
          "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox",
        );
        expect(new URL(frame.url()).pathname).toBe("/");

        // The frame's own origin can't use the Hub: CORS hides the answer and the Hub's guard refuses it.
        const cc = await frame.evaluate(async (hub) => {
          try {
            return (await fetch(`${hub}/cc/rounds`)).status;
          } catch {
            return "blocked";
          }
        }, url);
        expect(cc).toBe("blocked");
        // The request reached the Hub, which refused it (its own guard, not just CORS).
        await until(async () => refused, (r) => r.length > 0, 5_000);
        expect(refused).toEqual([expect.objectContaining({ method: "GET", path: "/cc/rounds", status: 403 })]);

        // An edit comes through the HMR bridge and moves the generation.
        write(join(appDir, app.page[0]), app.page[1]("Hello v2"));
        await frame.waitForFunction(() => document.querySelector("h1")?.textContent === "Hello v2", { timeout: 60_000 });
        await until(
          async () => (await fetch(`${url}/cc/previews`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ round_id }) })).json(),
          (p: { generation: number }) => p.generation >= 1,
          10_000,
        );

        // The Verdict and the Comment carry the generation the viewer saw.
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await page.keyboard.press("a");
        await page.keyboard.press("c");
        await page.waitForFunction(() => document.activeElement?.id === "viewer-composer");
        await page.keyboard.type("Heading reads v2");
        await until(
          async () => (await (await fetch(`${url}/cc/design-reviews/${design_review_id}`)).json()).comment_drafts,
          (d: { new: { text: string }[] }) => d.new[0]?.text === "Heading reads v2",
          10_000,
        );
        await page.keyboard.down("Control");
        await page.keyboard.press("Enter");
        await page.keyboard.up("Control");
        const answer = await (await fetch(`${url}/v1/rounds/${round_id}?wait=10`, { headers: { "Hermes-Session": token } })).json();
        expect(answer).toMatchObject({ outcome: "answered", design: { source_ref: `${app.name}@test`, scopes: [{ verdict: "approve" }], comments: [{ text: "Heading reads v2" }] } });
        const stamped = answer.design.scopes[0].hmr_generation;
        expect(stamped).toBeGreaterThanOrEqual(1);
        expect(answer.design.comments[0].hmr_generation).toBe(stamped);
      } finally {
        await page?.close();
        try {
          process.kill(-dev.pid, "SIGTERM");
        } catch {
          // already gone
        }
        await dev.exited;
        write(join(appDir, app.page[0]), app.page[1]("Hello v1"));
      }
    }, 240_000);
  }
});
