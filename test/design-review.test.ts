import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import type { Server } from "bun";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate } from "../src/db/db.ts";
import { Engine } from "../src/hub/engine.ts";
import { STORAGE_SHIM } from "../src/hub/contents.ts";
import { startServer } from "../src/hub/server.ts";
import { validateRevisionAnswer, validateReview } from "../src/schema/validate.ts";

const MAIN = join(import.meta.dir, "../src/cli/main.ts");
const AGENT_ENV = /^(HERMES_|PI_|OMPCODE$|CODEX_|CLAUDE|CURSOR_|COPILOT_|AI_AGENT$|AGENT$)/;

function freePort(): number {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = probe;
  probe.stop(true);
  return port;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "hermes-dr-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Pricing</title></head><body><h1>Pricing</h1></body></html>`;

/** A Hub on a free port with an in-memory database and Contents in a temp folder. */
async function up(): Promise<{ url: string; dir: string; token: string }> {
  const dir = tempDir();
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const port = freePort();
  const url = `http://127.0.0.1:${port}`;
  const server: Server<undefined> = await startServer(new Engine(db, url, undefined, undefined, undefined, join(dir, "contents")), port);
  cleanups.push(() => server.stop(true));
  const res = await fetch(`${url}/v1/sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "script", session_key: crypto.randomUUID(), label: "designer" }),
  });
  return { url, dir, token: (await res.json()).token };
}

function page(dir: string, name = "pricing.html", html = PAGE): string {
  const path = join(dir, name);
  writeFileSync(path, html);
  return path;
}

async function submitRevision(url: string, token: string, doc: unknown): Promise<Response> {
  return fetch(`${url}/v1/revisions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Hermes-Session": token },
    body: JSON.stringify(doc),
  });
}

const cc = (url: string, path: string, body: unknown) =>
  fetch(`${url}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

describe("a Revision of one HTML file, end to end over HTTP", () => {
  test("submit → sandboxed frame in the Feed → overall Approve → a valid hermes.answer/v2 and an approved Design Review", async () => {
    const { url, dir, token } = await up();
    const res = await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: page(dir) }, review_title: "Pricing", source_ref: "a1b2c3d" });
    expect(res.status).toBe(201);
    const submitted = await res.json();
    expect(submitted).toMatchObject({ status: "pending", revision: 1, warnings: [] });
    expect(submitted.design_review_id).toMatch(/^dr_[0-9a-z]+$/);

    const feed = (await (await fetch(`${url}/cc/rounds`)).json()).rounds;
    expect(feed).toHaveLength(1);
    expect(feed[0].round.title).toBe("Pricing · Rev 1");
    expect(feed[0].revision).toMatchObject({ design_review_id: submitted.design_review_id, n: 1, title: "Pricing", status: "in_review" });

    // The frame serves the stored copy with the Storage shim first in <head>, in an opaque sandbox.
    writeFileSync(join(dir, "pricing.html"), "<p>edited after submit</p>");
    const frame = await fetch(`${url}${feed[0].revision.frame}`);
    expect(frame.status).toBe(200);
    expect(frame.headers.get("content-security-policy")).toStartWith("sandbox allow-scripts ");
    expect(frame.headers.get("content-security-policy")).not.toContain("allow-same-origin");
    expect(frame.headers.get("access-control-allow-origin")).toBe("*");
    expect(frame.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const html = await frame.text();
    expect(html).toBe(PAGE.replace("<head>", `<head>${STORAGE_SHIM}`));

    const send = await cc(url, `/cc/rounds/${submitted.round_id}/send`, { overall: { verdict: "approve", note: "Ship it." } });
    expect(send.status).toBe(200);

    const answer = await (await fetch(`${url}/v1/rounds/${submitted.round_id}`, { headers: { "Hermes-Session": token } })).json();
    expect(validateRevisionAnswer(answer)).toEqual([]);
    expect(answer).toMatchObject({
      schema: "hermes.answer/v2",
      outcome: "answered",
      design: {
        design_review_id: submitted.design_review_id,
        revision: 1,
        status: "approved",
        source_ref: "a1b2c3d",
        overall: { verdict: "approve", note: "Ship it." },
        pick: null,
        comments: [],
      },
    });
    expect(answer.questions).toBeUndefined();

    // The answered log keeps it, searchable by the verdict's note.
    const log = (await (await fetch(`${url}/cc/log?q=Ship`)).json()).entries;
    expect(log.map((e: { meta: { round_id: string } }) => e.meta.round_id)).toEqual([submitted.round_id]);
  });

  test("Request changes (no overall verdict) leaves the Design Review open; Dismiss answers with design null", async () => {
    const { url, dir, token } = await up();
    const first = await (await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: page(dir) }, review_title: "Pricing" })).json();
    await cc(url, `/cc/rounds/${first.round_id}/send`, { overall: { verdict: null } });
    const answered = await (await fetch(`${url}/v1/rounds/${first.round_id}`, { headers: { "Hermes-Session": token } })).json();
    expect(answered.design).toMatchObject({ status: "open", overall: { verdict: null, note: null } });

    const second = await (await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: page(dir) }, review_title: "Checkout" })).json();
    await cc(url, `/cc/rounds/${second.round_id}/dismiss`, { note: "not now" });
    const dismissed = await (await fetch(`${url}/v1/rounds/${second.round_id}`, { headers: { "Hermes-Session": token } })).json();
    expect(validateRevisionAnswer(dismissed)).toEqual([]);
    expect(dismissed).toMatchObject({ outcome: "dismissed", note: "not now", design: null });
  });

  test("an Agent cancel ends the Revision with design null, cancelled_by agent", async () => {
    const { url, dir, token } = await up();
    const { round_id } = await (await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: page(dir) }, review_title: "Pricing" })).json();
    const res = await fetch(`${url}/v1/rounds/${round_id}/cancel`, { method: "POST", headers: { "Content-Type": "application/json", "Hermes-Session": token }, body: "{}" });
    const answer = await res.json();
    expect(validateRevisionAnswer(answer)).toEqual([]);
    expect(answer).toMatchObject({ outcome: "cancelled", cancelled_by: "agent", design: null });
  });
});

describe("the /r/<token>/ sandbox (revision-contents spec §4)", () => {
  test("the design's own requests (Origin: null, cross-site) are served; other methods and unknown tokens are refused with the sandbox headers", async () => {
    const { url, dir, token } = await up();
    await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: page(dir) }, review_title: "Pricing" });
    const frame: string = (await (await fetch(`${url}/cc/rounds`)).json()).rounds[0].revision.frame;

    const fromFrame = await fetch(`${url}${frame}`, { headers: { Origin: "null", "Sec-Fetch-Site": "cross-site" } });
    expect(fromFrame.status).toBe(200);

    const post = await fetch(`${url}${frame}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(post.status).toBe(405);
    const unknown = await fetch(`${url}/r/AAAAAAAAAAAAAAAAAAAAAA/pricing.html`);
    expect(unknown.status).toBe(404);
    expect(unknown.headers.get("content-security-policy")).toStartWith("sandbox ");

    // The Command Center stays closed to the frame's opaque origin.
    const ccFromFrame = await fetch(`${url}/cc/rounds`, { headers: { Origin: "null", "Sec-Fetch-Site": "cross-site" } });
    expect(ccFromFrame.status).toBe(403);
  });
});

describe("what POST /v1/revisions refuses", () => {
  test("each route takes one schema", async () => {
    const { url, dir, token } = await up();
    const v2 = { schema: "hermes.round/v2", source: { path: page(dir) }, review_title: "Pricing" };
    const onRounds = await fetch(`${url}/v1/rounds`, { method: "POST", headers: { "Content-Type": "application/json", "Hermes-Session": token }, body: JSON.stringify(v2) });
    expect(onRounds.status).toBe(422);
    expect(await onRounds.json()).toMatchObject({ code: "unsupported_schema", supported: ["hermes.round/v1"] });

    const v1 = { schema: "hermes.round/v1", title: "T", questions: [{ id: "q", kind: "text", prompt: "?" }] };
    const onRevisions = await submitRevision(url, token, v1);
    expect(await onRevisions.json()).toMatchObject({ code: "unsupported_schema", supported: ["hermes.round/v2"] });

    const hub = await (await fetch(`${url}/v1/hub`)).json();
    expect(hub.schemas).toEqual(["hermes.round/v1", "hermes.round/v2"]);
  });

  test("sources that are missing, not HTML, remote, relative, or not supported yet", async () => {
    const { url, dir, token } = await up();
    const code = async (source: unknown, extra: Record<string, unknown> = {}) => {
      const res = await submitRevision(url, token, { schema: "hermes.round/v2", source, review_title: "T", ...extra });
      return res.json();
    };
    expect(await code({ path: join(dir, "missing.html") })).toMatchObject({ code: "source_unreachable", pointer: "/source/path" });
    expect(await code({ path: page(dir, "notes.txt", "hi") })).toMatchObject({ code: "unsupported_source", reason: "file_type" });
    expect(await code({ url: "https://example.com/" })).toMatchObject({ code: "unsupported_source", reason: "https" });
    expect(await code({ url: "http://example.com:3000/" })).toMatchObject({ code: "unsupported_source", reason: "remote_url" });
    expect((await code({ path: "pricing.html" })).code).toBe("invalid_round");

    mkdirSync(join(dir, "bundle"));
    const folder = await code({ path: join(dir, "bundle") });
    expect(folder).toMatchObject({ code: "invalid_round", errors: [{ pointer: "/source/path", message: "the folder has no files" }] });

    // Fields later build slices implement are refused by name, never silently ignored.
    const later = await code({ path: page(dir) }, { pages: [{ id: "home", states: [{ id: "default", target: "pricing.html" }] }] });
    expect(later).toMatchObject({ code: "invalid_round", errors: [{ pointer: "/pages", message: "not supported yet" }] });

    // Nothing was stored by a refused submit.
    expect((await (await fetch(`${url}/cc/rounds`)).json()).rounds).toEqual([]);
  });

  test("a file over revision_file_bytes fails too_large naming the file", async () => {
    const dir = tempDir();
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const engine = new Engine(db, "http://127.0.0.1:4747", undefined, undefined, undefined, join(dir, "contents"));
    const { DEFAULT_CONFIG } = await import("../src/config.ts");
    engine.setConfig({ ...DEFAULT_CONFIG, limits: { ...DEFAULT_CONFIG.limits, revision_file_bytes: 10 } });
    const s = engine.sessionFor(engine.upsertSession({ kind: "script", session_key: "k" }).token);
    const doc = { schema: "hermes.round/v2", source: { path: page(dir) }, review_title: "T" };
    expect(() => engine.submitRevision(s, doc, 100)).toThrow(expect.objectContaining({ code: "too_large", extra: expect.objectContaining({ limit: "revision_file_bytes", path: "pricing.html" }) }));
  });

  test("the Command Center can't send question values or ask an Advisor on a Revision", async () => {
    const { url, dir, token } = await up();
    const { round_id } = await (await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: page(dir) }, review_title: "Pricing" })).json();
    expect((await cc(url, `/cc/rounds/${round_id}/send`, { questions: {} })).status).toBe(422);
    expect((await cc(url, `/cc/rounds/${round_id}/advisor`, { advisor: "any" })).status).toBe(422);
  });
});

describe("R2 · Design Review record: Revisions 2..n, supersede, show and close", () => {
  test("a Revision naming design_review_id is Rev 2, requires changed, and reopens an approved Design Review", async () => {
    const { url, dir, token } = await up();
    const first = await (await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: page(dir) }, review_title: "Pricing" })).json();
    await cc(url, `/cc/rounds/${first.round_id}/send`, { overall: { verdict: "approve" } });

    const missingChanged = await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: page(dir) }, design_review_id: first.design_review_id });
    expect((await missingChanged.json()).code).toBe("invalid_round"); // ajv's own "then" schema already requires changed once design_review_id is given

    const unknownScope = await submitRevision(url, token, {
      schema: "hermes.round/v2",
      source: { path: page(dir) },
      design_review_id: first.design_review_id,
      changed: [{ page: "home", state: "default" }],
    });
    expect(await unknownScope.json()).toMatchObject({ code: "invalid_round", errors: [{ pointer: "/changed/0" }] });

    const second = await (
      await submitRevision(url, token, {
        schema: "hermes.round/v2",
        source: { path: page(dir) },
        design_review_id: first.design_review_id,
        review_title: "Pricing v2",
        changed: [{ page: "main", state: "default" }],
      })
    ).json();
    expect(second).toMatchObject({ design_review_id: first.design_review_id, revision: 2 });
    expect(second.round_id).not.toBe(first.round_id);

    const feed = (await (await fetch(`${url}/cc/rounds`)).json()).rounds;
    expect(feed).toHaveLength(1); // Rev 1 already left the Feed on Send
    expect(feed[0].round.title).toBe("Pricing v2 · Rev 2"); // the rename took effect for the new Round's title
    expect(feed[0].revision).toMatchObject({ n: 2, title: "Pricing v2", status: "in_review" });
  });

  test("a second Revision while one is pending fails revision_pending, naming the pending Round and callsign", async () => {
    const { url, dir, token } = await up();
    const first = await (await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: page(dir) }, review_title: "Pricing" })).json();
    const again = await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: page(dir) }, design_review_id: first.design_review_id, changed: [] });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ code: "revision_pending", round_id: first.round_id, callsign: expect.any(String) });
  });

  test("Supersede keeps the Revision number, carries the Draft, and the old token stops serving", async () => {
    const { url, dir, token } = await up();
    const first = await (await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: page(dir) }, review_title: "Pricing" })).json();
    const oldToken: string = (await (await fetch(`${url}/cc/rounds`)).json()).rounds[0].revision.frame.split("/")[2];
    await fetch(`${url}/cc/rounds/${first.round_id}/draft`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ design: { overall: { verdict: "approve", note: "LGTM" } } }) });

    const res = await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: page(dir, "pricing.html", PAGE.replace("Pricing", "Pricing v2")) }, supersedes: first.round_id });
    expect(res.status).toBe(201);
    const superseded = await res.json();
    expect(superseded).toMatchObject({ design_review_id: first.design_review_id, revision: 1 }); // same number, not 2

    const oldAnswer = await (await fetch(`${url}/v1/rounds/${first.round_id}`, { headers: { "Hermes-Session": token } })).json();
    expect(oldAnswer).toMatchObject({ outcome: "cancelled", cancelled_by: "agent", superseded_by: superseded.round_id, design: null });

    const stillOld = await fetch(`${url}/r/${oldToken}/pricing.html`);
    expect(stillOld.status).toBe(404); // the old token no longer serves once superseded, same Revision number or not

    const feed = (await (await fetch(`${url}/cc/rounds`)).json()).rounds;
    expect(feed).toHaveLength(2); // the old Round stays in the Feed, ended in place (cancelled); the new one is pending
    const live = feed.find((r: { id: string }) => r.id === superseded.round_id);
    expect(live.draft).toMatchObject({ design: { overall: { verdict: "approve", note: "LGTM" } } }); // the Round Draft carried over

    // Only the sending session may supersede; another session's Revision is hidden as not_found.
    const other = await fetch(`${url}/v1/sessions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "script", session_key: crypto.randomUUID(), label: "other" }) });
    const otherToken = (await other.json()).token;
    const stolen = await submitRevision(url, otherToken, { schema: "hermes.round/v2", source: { path: page(dir) }, supersedes: superseded.round_id });
    expect((await stolen.json()).code).toBe("not_found");

    // A plain Round, or an already-ended Revision, cannot be supersedes' target either.
    await cc(url, `/cc/rounds/${superseded.round_id}/send`, { overall: { verdict: null } });
    const ended = await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: page(dir) }, supersedes: superseded.round_id });
    expect(await ended.json()).toMatchObject({ code: "round_ended", round_id: superseded.round_id, outcome: "answered" });
  });

  test("review show returns the REVIEW document; review close ends a pending Revision or an open Design Review, and no-ops once ended", async () => {
    const { url, dir, token } = await up();
    const first = await (await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: page(dir) }, review_title: "Pricing" })).json();
    const drId = first.design_review_id;

    const show = await (await fetch(`${url}/v1/design-reviews/${drId}`, { headers: { "Hermes-Session": token } })).json();
    expect(validateReview(show)).toEqual([]);
    expect(show).toMatchObject({ design_review_id: drId, title: "Pricing", status: "in_review", latest_revision: 1, pending: { round_id: first.round_id, revision: 1 } });

    // Close while in_review: the pending Revision's Round is cancelled, cancelled_by agent, and status becomes closed (not open).
    const closedWhilePending = await (await fetch(`${url}/v1/design-reviews/${drId}/close`, { method: "POST", headers: { "Content-Type": "application/json", "Hermes-Session": token } })).json();
    expect(closedWhilePending).toMatchObject({ status: "closed", pending: null });
    const cancelled = await (await fetch(`${url}/v1/rounds/${first.round_id}`, { headers: { "Hermes-Session": token } })).json();
    expect(cancelled).toMatchObject({ outcome: "cancelled", cancelled_by: "agent", design: null });

    // A later Revision reopens a closed Design Review.
    const second = await (
      await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: page(dir) }, design_review_id: drId, changed: [] })
    ).json();
    expect(second.revision).toBe(2);
    const reopened = await (await fetch(`${url}/v1/design-reviews/${drId}`, { headers: { "Hermes-Session": token } })).json();
    expect(reopened.status).toBe("in_review");

    // Close while open (no pending Revision, no overall Verdict sent): a direct status update, no Round to end.
    await cc(url, `/cc/rounds/${second.round_id}/send`, { overall: { verdict: null } });
    const closedWhileOpen = await (await fetch(`${url}/v1/design-reviews/${drId}/close`, { method: "POST", headers: { "Content-Type": "application/json", "Hermes-Session": token } })).json();
    expect(closedWhileOpen.status).toBe("closed");

    // Once ended (closed, approved or rejected), Close is a no-op that returns the current status.
    const noop = await (await fetch(`${url}/v1/design-reviews/${drId}/close`, { method: "POST", headers: { "Content-Type": "application/json", "Hermes-Session": token } })).json();
    expect(noop.status).toBe("closed");

    expect((await (await fetch(`${url}/v1/design-reviews/dr_unknown12345`, { headers: { "Hermes-Session": token } })).json()).code).toBe("not_found");
  });

  test("CLI: review show and review close print REVIEW", async () => {
    const { url, dir, token } = await up();
    const first = await (await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: page(dir) }, review_title: "Pricing" })).json();
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !AGENT_ENV.test(k)) env[k] = v;
    env.HERMES_HUB_URL = url;
    const run = async (...args: string[]) => {
      const proc = Bun.spawn(["bun", MAIN, ...args], { env, stdout: "pipe", stderr: "inherit" });
      const stdout = await new Response(proc.stdout).text();
      return { exitCode: await proc.exited, stdout };
    };

    const show = await run("review", "show", first.design_review_id);
    expect(show.exitCode).toBe(0);
    expect(show.stdout).toMatch(/^REVIEW \{.*"status":"in_review".*\}\n$/);

    const close = await run("review", "close", first.design_review_id);
    expect(close.exitCode).toBe(0);
    expect(close.stdout).toMatch(/"status":"closed"/);

    // A no-op close still exits 0.
    const again = await run("review", "close", first.design_review_id);
    expect(again.exitCode).toBe(0);
  });
});


describe("hermes-hub review submit", () => {
  test("prints ROUND with the Design Review, waits, and prints the v2 ANSWER once the Human approves", async () => {
    const home = tempDir();
    const port = freePort();
    writeFileSync(join(home, "config.toml"), `port = ${port}\n`);
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !AGENT_ENV.test(k)) env[k] = v;
    env.HERMES_HUB_HOME = home;
    const url = `http://127.0.0.1:${port}`;
    expect((await Bun.spawn(["bun", MAIN, "migrate"], { env, stdout: "ignore", stderr: "ignore" }).exited)).toBe(0);
    const hub = Bun.spawn(["bun", MAIN, "hub"], { env, stdout: "pipe", stderr: "inherit" });
    cleanups.push(() => hub.kill());
    await readUntil(hub.stdout.getReader(), / on http:\/\/127\.0\.0\.1:\d+/);

    const work = tempDir();
    page(work);
    const out = join(work, "answer.json");
    // A relative path: the CLI resolves it against its cwd and sends it absolute.
    const review = Bun.spawn(["bun", MAIN, "review", "submit", "pricing.html", "--title", "Pricing", "--out", out], { env, cwd: work, stdout: "pipe", stderr: "inherit" });
    cleanups.push(() => review.kill());
    const stdout = review.stdout.getReader();
    let printed = await readUntil(stdout, /^ROUND .+\n/m);
    const [, roundId, roundUrl, drId] = /^ROUND (r_\w+) (\S+) design_review=(dr_\w+) revision=1$/m.exec(printed) ?? [];
    expect(roundUrl).toBe(`${url}/rounds/${roundId}`);
    expect(drId).toBeDefined();

    expect((await cc(url, `/cc/rounds/${roundId}/send`, { overall: { verdict: "reject", note: "Wrong direction." } })).status).toBe(200);
    printed = await readUntil(stdout, /^ANSWER .+\n/m, printed);
    expect(await review.exited).toBe(0);
    const answer = JSON.parse(/^ANSWER (.+)$/m.exec(printed)![1]!);
    expect(answer).toMatchObject({ schema: "hermes.answer/v2", design: { design_review_id: drId, status: "rejected", overall: { verdict: "reject" } } });
    expect(JSON.parse(readFileSync(out, "utf8"))).toEqual(answer);
  });
});

async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, pattern: RegExp, text = ""): Promise<string> {
  const decoder = new TextDecoder();
  while (!pattern.test(text)) {
    const chunk = await reader.read();
    if (chunk.done) throw new Error(`stdout ended before ${pattern}: ${text}`);
    text += decoder.decode(chunk.value, { stream: true });
  }
  return text;
}
