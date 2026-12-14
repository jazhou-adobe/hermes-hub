/**
 * Dev-server sources (Design Reviews build R6, revision-contents spec §1 and §7): the submit probe, the
 * Preview proxy's rewrites and guard, the enter-token handoff, the HMR bridge and generation counter,
 * "Dev server not responding", and the generation stamped on Comments and Verdicts. A fake dev server
 * stands in for Next/Vite/Astro; the real ones run in `test/browser/design-review-dev-servers.test.ts`.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import type { Server, ServerWebSocket } from "bun";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate } from "../src/db/db.ts";
import { Engine, type HubEvent } from "../src/hub/engine.ts";
import { startServer } from "../src/hub/server.ts";
import { validateRevisionAnswer } from "../src/schema/validate.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function freePort(): number {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = probe;
  probe.stop(true);
  return port;
}

interface FakeDevServer {
  origin: string;
  port: number;
  /** Every HTTP request's headers, in order. */
  seen: Headers[];
  /** Every HMR socket's handshake headers and the messages it received from the browser side. */
  sockets: { headers: Headers; protocol: string; received: string[]; ws: ServerWebSocket<{ headers: Headers; received: string[] }> }[];
  broadcast(message: string): void;
  stop(): void;
}

/** A dev server in miniature: a page, a redirect, a framing-hostile header set, and an HMR socket. */
function fakeDevServer(): FakeDevServer {
  const seen: Headers[] = [];
  const sockets: FakeDevServer["sockets"] = [];
  const server = Bun.serve<{ headers: Headers; received: string[] }>({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req, srv) {
      seen.push(req.headers);
      const path = new URL(req.url).pathname;
      if (req.headers.get("upgrade") === "websocket") {
        const protocol = (req.headers.get("sec-websocket-protocol") ?? "").split(",")[0]!.trim();
        return srv.upgrade(req, { data: { headers: req.headers, received: [] }, headers: protocol ? { "Sec-WebSocket-Protocol": protocol } : {} }) ? undefined : new Response("no", { status: 400 });
      }
      if (path === "/old") return new Response(null, { status: 307, headers: { Location: `http://localhost:${srv.port}/pricing?billing=annual` } });
      const headers = new Headers({
        "Content-Type": "text/html; charset=utf-8",
        "X-Frame-Options": "DENY",
        "Content-Security-Policy": "frame-ancestors 'none'; img-src 'self'",
      });
      headers.append("Set-Cookie", "hermes_preview=clobbered; Path=/");
      headers.append("Set-Cookie", "app=1; Path=/");
      return new Response(`<!doctype html><title>${path}</title><h1>${path}</h1>`, { headers });
    },
    websocket: {
      open(ws) {
        sockets.push({ headers: ws.data.headers, protocol: ws.data.headers.get("sec-websocket-protocol") ?? "", received: ws.data.received, ws });
      },
      message(ws, msg) {
        ws.data.received.push(String(msg));
      },
    },
  });
  return {
    origin: `http://127.0.0.1:${server.port}`,
    port: server.port!,
    seen,
    sockets,
    broadcast: (m) => {
      for (const s of sockets) s.ws.send(m);
    },
    stop: () => server.stop(true),
  };
}

async function hub(): Promise<{ url: string; token: string; events: HubEvent[]; engine: Engine }> {
  const dir = mkdtempSync(join(tmpdir(), "hermes-preview-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const port = freePort();
  const url = `http://127.0.0.1:${port}`;
  const engine = new Engine(db, url, undefined, undefined, undefined, join(dir, "contents"));
  const events: HubEvent[] = [];
  engine.subscribe((e) => events.push(e));
  const server: Server<undefined> = await startServer(engine, port);
  cleanups.push(() => server.stop(true));
  const res = await fetch(`${url}/v1/sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "script", session_key: crypto.randomUUID(), label: "designer" }),
  });
  return { url, token: (await res.json()).token, events, engine };
}

const submit = (url: string, token: string, doc: unknown) =>
  fetch(`${url}/v1/revisions`, { method: "POST", headers: { "Content-Type": "application/json", "Hermes-Session": token }, body: JSON.stringify(doc) });
const post = (url: string, path: string, body: unknown) =>
  fetch(`${url}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

const PAGES = [
  { id: "home", label: "Home", states: [{ id: "default", label: "Default", target: "./" }] },
  { id: "pricing", label: "Pricing", states: [{ id: "annual", label: "Annual", target: "pricing?billing=annual" }] },
];

/** A submitted dev-server Revision and the preview it frames. */
async function previewOf(h: { url: string; token: string }, dev: FakeDevServer, to?: string) {
  const res = await submit(h.url, h.token, { schema: "hermes.round/v2", source: { url: `${dev.origin}/` }, review_title: "Pricing", source_ref: "feat/pricing@abc123", pages: PAGES });
  expect(res.status).toBe(201);
  const rev = await res.json();
  const p = await post(h.url, "/cc/previews", { round_id: rev.round_id, ...(to ? { to } : {}) });
  expect(p.status).toBe(200);
  return { rev, preview: (await p.json()) as { origin: string; up: boolean; enter_url: string; generation: number } };
}

function wsOpen(url: string, protocols: string[], headers: Record<string, string> = {}): Promise<WebSocket> {
  const ws = new WebSocket(url, { protocols, headers } as never);
  return new Promise((resolve, reject) => {
    ws.onopen = () => resolve(ws);
    ws.onerror = () => reject(new Error(`websocket ${url} failed`));
  });
}

async function until(check: () => boolean, ms = 2_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(10);
  }
}

describe("dev-server Revisions (revision-contents spec §1, §7)", () => {
  test("the submit probe: a closed port fails source_unreachable; https and remote hosts are unsupported_source", async () => {
    const h = await hub();
    const closed = await submit(h.url, h.token, { schema: "hermes.round/v2", source: { url: `http://127.0.0.1:${freePort()}/` }, review_title: "T" });
    expect(closed.status).toBe(422);
    expect(await closed.json()).toMatchObject({ code: "source_unreachable", pointer: "/source/url" });
    const https = await submit(h.url, h.token, { schema: "hermes.round/v2", source: { url: "https://localhost:5173/" }, review_title: "T" });
    expect(await https.json()).toMatchObject({ code: "unsupported_source", reason: "https" });
    const remote = await submit(h.url, h.token, { schema: "hermes.round/v2", source: { url: "http://example.com:5173/" }, review_title: "T" });
    expect(await remote.json()).toMatchObject({ code: "unsupported_source", reason: "remote_url" });
  });

  test("POST /cc/previews: one port per dev server, a one-time enter token, and only the Revision's own pages", async () => {
    const h = await hub();
    const dev = fakeDevServer();
    cleanups.push(dev.stop);
    const { rev, preview } = await previewOf(h, dev);
    expect(preview.up).toBe(true);
    expect(preview.generation).toBe(0);
    expect(preview.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(new URL(preview.enter_url).searchParams.get("to")).toBe("/");

    // The same dev server keeps its port; a page the Revision doesn't declare is refused.
    const again = await (await post(h.url, "/cc/previews", { round_id: rev.round_id, to: "/pricing?billing=annual" })).json();
    expect(again.origin).toBe(preview.origin);
    expect((await post(h.url, "/cc/previews", { round_id: rev.round_id, to: "/admin" })).status).toBe(404);

    // The token trades once for the session cookie and a page that refreshes to the target (no HTTP redirect).
    const enter = await fetch(again.enter_url, { redirect: "manual" });
    expect(enter.status).toBe(200);
    expect(enter.headers.get("set-cookie")).toMatch(/^hermes_preview=[\w-]{22}; HttpOnly; SameSite=Strict; Path=\/$/);
    expect(await enter.text()).toContain(`<meta http-equiv="refresh" content="0;url=/pricing?billing=annual">`);
    expect((await fetch(again.enter_url, { redirect: "manual" })).status).toBe(403);
    // `to` never leaves the preview origin.
    const offsite = await (await post(h.url, "/cc/previews", { round_id: rev.round_id })).json();
    const evil = new URL(offsite.enter_url);
    evil.searchParams.set("to", "//evil.example/");
    expect(await (await fetch(evil, { redirect: "manual" })).text()).toContain(`content="0;url=/"`);
  });

  test("the proxy rewrites headers only: Host/Origin/Referer in; framing, cookies and redirects out", async () => {
    const h = await hub();
    const dev = fakeDevServer();
    cleanups.push(dev.stop);
    const { preview } = await previewOf(h, dev);
    const res = await fetch(`${preview.origin}/pricing?billing=annual`, {
      headers: { Origin: preview.origin, Referer: `${preview.origin}/x?y=1`, Cookie: "hermes_preview=abc; app=1", Authorization: "Basic eDp5" },
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<!doctype html><title>/pricing</title><h1>/pricing</h1>");
    const up = dev.seen.at(-1)!;
    expect(up.get("host")).toBe(`localhost:${dev.port}`);
    expect(up.get("origin")).toBe(`http://localhost:${dev.port}`);
    expect(up.get("referer")).toBe(`http://localhost:${dev.port}/x?y=1`);
    expect(up.get("cookie")).toBe("app=1");
    expect(up.get("authorization")).toBeNull();

    expect(res.headers.get("x-frame-options")).toBeNull();
    const hubPort = new URL(h.url).port;
    expect(res.headers.get("content-security-policy")).toBe(`img-src 'self', frame-ancestors http://127.0.0.1:${hubPort}`);
    expect(res.headers.getSetCookie()).toEqual(["app=1; Path=/"]);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();

    const redirect = await fetch(`${preview.origin}/old`, { redirect: "manual" });
    expect(redirect.headers.get("location")).toBe("/pricing?billing=annual");
  });

  test("the proxy's own guard: Host allowlist, Origin and Sec-Fetch-Site; the Hub's /cc/* refuses the preview origin", async () => {
    const h = await hub();
    const dev = fakeDevServer();
    cleanups.push(dev.stop);
    const { preview } = await previewOf(h, dev);
    const before = dev.seen.length;
    expect((await fetch(`${preview.origin}/`, { headers: { Host: "evil.example" } })).status).toBe(403);
    expect((await fetch(`${preview.origin}/`, { headers: { Origin: "http://evil.example" } })).status).toBe(403);
    expect((await fetch(`${preview.origin}/`, { headers: { Origin: h.url } })).status).toBe(403);
    expect((await fetch(`${preview.origin}/`, { headers: { "Sec-Fetch-Site": "cross-site" } })).status).toBe(403);
    await expect(wsOpen(`${preview.origin.replace("http", "ws")}/`, [], { Origin: "http://evil.example" })).rejects.toThrow();
    expect(dev.seen.length).toBe(before);

    // A design that calls the Hub from its own origin is refused by the Hub's guard.
    expect((await fetch(`${h.url}/cc/rounds`, { headers: { Origin: preview.origin } })).status).toBe(403);
    const put = await fetch(`${h.url}/cc/settings`, { method: "PUT", headers: { Origin: preview.origin, "Content-Type": "application/json" }, body: "{}" });
    expect(put.status).toBe(403);
  });

  test("the HMR bridge: subprotocol echoed, messages both ways, one generation per change however many frames watch", async () => {
    const h = await hub();
    const dev = fakeDevServer();
    cleanups.push(dev.stop);
    const { rev, preview } = await previewOf(h, dev);
    const wsUrl = `${preview.origin.replace("http", "ws")}/?token=t`;
    const a = await wsOpen(wsUrl, ["vite-hmr"], { Origin: preview.origin });
    const b = await wsOpen(wsUrl, ["vite-hmr"]);
    cleanups.push(() => a.close(), () => b.close());
    expect(a.protocol).toBe("vite-hmr");
    const got: string[] = [];
    a.onmessage = (e) => got.push(String(e.data));
    a.send('{"type":"ping"}');
    await until(() => dev.sockets.length === 2 && dev.sockets.some((s) => s.received.length === 1));
    const upstream = dev.sockets[0]!;
    expect(upstream.protocol).toBe("vite-hmr");
    expect(upstream.headers.get("host")).toBe(`localhost:${dev.port}`);
    expect(upstream.headers.get("origin")).toBe(`http://localhost:${dev.port}`);

    dev.broadcast('{"type":"connected"}');
    dev.broadcast('{"type":"update","updates":[]}');
    await until(() => got.length === 2);
    expect(got).toEqual(['{"type":"connected"}', '{"type":"update","updates":[]}']);
    dev.broadcast('{"type":"full-reload"}');
    dev.broadcast('{"action":"built","hash":"x"}');
    await until(() => h.events.filter((e) => e.type === "preview.hmr").length === 3);
    expect(h.events.filter((e) => e.type === "preview.hmr")).toEqual(
      [1, 2, 3].map((generation) => ({ type: "preview.hmr", upstream: dev.origin, generation })),
    );
    expect((await (await post(h.url, "/cc/previews", { round_id: rev.round_id })).json()).generation).toBe(3);
  });

  test("Dev server not responding: up is false and the proxy answers 502; feedback still sends, stamped with the HMR generation", async () => {
    const h = await hub();
    const dev = fakeDevServer();
    const { rev, preview } = await previewOf(h, dev);
    dev.stop();
    const down = await (await post(h.url, "/cc/previews", { round_id: rev.round_id })).json();
    expect(down).toMatchObject({ up: false, origin: preview.origin });
    const res = await fetch(`${preview.origin}/`);
    expect(res.status).toBe(502);
    expect(await res.text()).toContain("Dev server not responding");

    const drafts = { new: [{ page: "home", state: "default", text: "Hero is clipped", viewport: 1440, theme: "light", hmr_generation: 4 }], resolve: [], reopen: [], withdraw: [] };
    expect((await fetch(`${h.url}/cc/design-reviews/${rev.design_review_id}/comment-drafts`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(drafts) })).status).toBe(200);
    const send = await post(h.url, `/cc/rounds/${rev.round_id}/send`, { overall: { verdict: null }, scopes: [{ page: "pricing", state: "annual", verdict: "approve", hmr_generation: 4 }] });
    expect(send.status).toBe(200);
    const answer = await (await fetch(`${h.url}/v1/rounds/${rev.round_id}?wait=5`, { headers: { "Hermes-Session": h.token } })).json();
    expect(validateRevisionAnswer(answer)).toEqual([]);
    expect(answer.design.source_ref).toBe("feat/pricing@abc123");
    expect(answer.design.comments).toEqual([expect.objectContaining({ id: "c1", hmr_generation: 4 })]);
    expect(answer.design.scopes).toContainEqual(expect.objectContaining({ page: "pricing", state: "annual", verdict: "approve", hmr_generation: 4 }));
  });

  test("a Revision that leaves the dev server closes its preview port", async () => {
    const h = await hub();
    const dev = fakeDevServer();
    cleanups.push(dev.stop);
    const { rev, preview } = await previewOf(h, dev);
    expect((await fetch(`${preview.origin}/`)).status).toBe(200);
    await post(h.url, `/cc/rounds/${rev.round_id}/send`, { overall: { verdict: null } });
    const dir = mkdtempSync(join(tmpdir(), "hermes-preview-file-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, "index.html"), "<h1>static</h1>");
    expect((await submit(h.url, h.token, { schema: "hermes.round/v2", source: { path: join(dir, "index.html") }, design_review_id: rev.design_review_id, changed: [] })).status).toBe(201);
    await expect(fetch(`${preview.origin}/`)).rejects.toThrow();
    // The earlier Revision no longer renders.
    expect((await post(h.url, "/cc/previews", { round_id: rev.round_id })).status).toBe(404);
  });
});
