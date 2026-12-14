import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import type { Server } from "bun";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate } from "../src/db/db.ts";
import { Engine } from "../src/hub/engine.ts";
import { Notifier, type HubNotification } from "../src/hub/notify.ts";
import { startServer } from "../src/hub/server.ts";
import { validateRevisionAnswer } from "../src/schema/validate.ts";
import { entryMarkdown, revisionLines } from "../web/src/log/markdown.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

function freePort(): number {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = probe;
  probe.stop(true);
  return port;
}

async function up() {
  const dir = mkdtempSync(join(tmpdir(), "hermes-rlog-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const port = freePort();
  const url = `http://127.0.0.1:${port}`;
  const engine = new Engine(db, url, undefined, undefined, undefined, join(dir, "contents"));
  const posted: HubNotification[] = [];
  const notifier = new Notifier(engine, (n) => posted.push(n));
  notifier.start();
  const server: Server<undefined> = await startServer(engine, port);
  cleanups.push(() => server.stop(true));
  const res = await fetch(`${url}/v1/sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "script", session_key: crypto.randomUUID(), label: "designer" }),
  });
  const site = join(dir, "site");
  mkdirSync(site);
  writeFileSync(join(site, "index.html"), "<html>home</html>");
  writeFileSync(join(site, "pricing.html"), "<html>pricing</html>");
  return { url, engine, posted, site, token: (await res.json()).token as string };
}

const json = (method: string, body: unknown, token?: string) => ({
  method,
  headers: { "Content-Type": "application/json", ...(token ? { "Hermes-Session": token } : {}) },
  body: JSON.stringify(body),
});

const PAGES = [
  { id: "home", states: [{ id: "default", target: "index.html" }] },
  { id: "pricing", states: [{ id: "monthly", target: "pricing.html" }] },
];
const RUBRIC = { scale: { min: 1, max: 5 }, criteria: [{ id: "hierarchy", label: "Clear hierarchy" }] };

describe("R8 · Revisions in the log, search, export and notifications", () => {
  test("a Revision's log entry, search, Markdown and export; review show is not Delivered", async () => {
    const { url, engine, site, token } = await up();
    const sub = await (
      await fetch(`${url}/v1/revisions`, json("POST", { schema: "hermes.round/v2", source: { path: site }, review_title: "Pricing", pages: PAGES, rubric: RUBRIC }, token))
    ).json();
    const drafts = { new: [{ page: "pricing", state: "monthly", variant: null, text: "Make the quokka CTA primary", viewport: 1440, theme: "light" }], resolve: [], reopen: [], withdraw: [] };
    expect((await fetch(`${url}/cc/design-reviews/${sub.design_review_id}/comment-drafts`, json("PUT", drafts))).status).toBe(200);
    const send = await fetch(
      `${url}/cc/rounds/${sub.round_id}/send`,
      json("POST", { overall: { verdict: null, note: "Close, one wombat fix" }, scopes: [{ page: "home", state: "default", verdict: "approve", scores: [{ criterion: "hierarchy", value: 4 }] }] }),
    );
    expect(send.status).toBe(200);

    // Rev 2 carries c1 with a note; the Human sends nothing and dismisses it.
    const rev2 = await (
      await fetch(
        `${url}/v1/revisions`,
        json("POST", { schema: "hermes.round/v2", source: { path: site }, design_review_id: sub.design_review_id, pages: PAGES, changed: [{ page: "pricing", state: "monthly" }], carry: [{ comment: "c1", disposition: "resolved", note: "Swapped the platypus button" }] }, token),
      )
    ).json();
    expect((await fetch(`${url}/cc/rounds/${rev2.round_id}/dismiss`, json("POST", {}))).status).toBe(200);

    // `review show` reads the Design Review; that is not delivery.
    expect((await fetch(`${url}/v1/design-reviews/${sub.design_review_id}`, { headers: { "Hermes-Session": token } })).status).toBe(200);

    const log = engine.log();
    expect(log.map((e) => [e.round.title, e.meta.revision, e.meta.design_review_id, e.meta.delivered_at])).toEqual([
      ["Pricing · Rev 2", 2, sub.design_review_id, null],
      ["Pricing · Rev 1", 1, sub.design_review_id, null],
    ]);

    // FTS: Comments, Carry notes and the Human's notes; never Contents.
    expect(engine.log({ q: "quokka" }).map((e) => e.meta.revision)).toEqual([1]);
    expect(engine.log({ q: "platypus" }).map((e) => e.meta.revision)).toEqual([2]);
    expect(engine.log({ q: "wombat" }).map((e) => e.meta.revision)).toEqual([1]);
    expect(engine.log({ q: "pricing" }).length).toBe(2); // the review title
    expect(engine.log({ q: "html" })).toEqual([]); // the bundle's own bytes

    const [two, one] = log;
    expect(revisionLines(one!.answer)).toEqual([
      { label: "Overall", text: "No overall verdict (changes requested) — Close, one wombat fix" },
      { label: "home · default", text: "Approved" },
      { label: "pricing · monthly", text: "Not reviewed" },
      { label: "Pick", text: "Not sent" },
      { label: "Scores", text: "hierarchy 4" },
      { label: "Comments", text: "1 sent · 1 open" },
    ]);
    expect(revisionLines(two!.answer)).toEqual([{ label: "Feedback", text: "Not sent" }]);
    const md = entryMarkdown(one!);
    expect(md).toContain("## home · default\nVerdict: Approved\nScore hierarchy: 4");
    expect(md).toContain("## pricing · monthly\nVerdict: Not reviewed\n- c1 (open): Make the quokka CTA primary");
    expect(md.indexOf("## Overall verdict")).toBeGreaterThan(md.indexOf("## pricing · monthly"));

    // Export: the hermes.round/v2 document as submitted, the answer as is, Revision meta.
    const exported = engine.exportLog();
    expect(exported[1]!.round).toMatchObject({ schema: "hermes.round/v2", review_title: "Pricing", rubric: RUBRIC });
    expect(exported[0]!.round).toMatchObject({ schema: "hermes.round/v2", carry: [{ comment: "c1" }] });
    for (const e of exported) expect(validateRevisionAnswer(e.answer)).toEqual([]);
    expect(exported[1]!.meta).toMatchObject({ design_review_id: sub.design_review_id, revision: 1 });

    // Filters: Type tells Revisions from Rounds; a sent Revision's feedback is the Human's, a dismissed one has none.
    const round = await (
      await fetch(`${url}/v1/rounds`, json("POST", { schema: "hermes.round/v1", title: "Plain", questions: [{ id: "q1", kind: "text", prompt: "?" }] }, token))
    ).json();
    expect((await fetch(`${url}/cc/rounds/${round.round_id}/send`, json("POST", { questions: { q1: { value: { text: "ok" } } } }))).status).toBe(200);
    expect(engine.log({ type: "revision" }).map((e) => e.meta.revision)).toEqual([2, 1]);
    expect(engine.log({ type: "round" }).map((e) => e.meta.round_id)).toEqual([round.round_id]);
    expect(engine.log({ set_by: "human" }).map((e) => e.meta.round_id).sort()).toEqual([round.round_id, sub.round_id].sort());
    expect(engine.log({ type: "revision", set_by: "human" }).map((e) => e.meta.revision)).toEqual([1]);
    expect(engine.log({ type: "revision", set_by: "policy" })).toEqual([]);
    expect(engine.logTotal({ type: "revision", outcome: "dismissed" })).toBe(1);
  });

  test("notification matrix: a Revision notifies like a new Round; Drafts and Lock never do", async () => {
    const { url, posted, site, token } = await up();
    const sub = await (await fetch(`${url}/v1/revisions`, json("POST", { schema: "hermes.round/v2", source: { path: site }, review_title: "Pricing", pages: PAGES }, token))).json();
    expect(posted).toEqual([{ title: "New Revision", subtitle: expect.any(String), message: "Pricing · Rev 1" }]);
    const drafts = { new: [{ page: "home", state: "default", variant: null, text: "x", viewport: 1440, theme: "light" }], resolve: [], reopen: [], withdraw: [] };
    expect((await fetch(`${url}/cc/design-reviews/${sub.design_review_id}/comment-drafts`, json("PUT", drafts))).status).toBe(200);
    expect((await fetch(`${url}/cc/rounds/${sub.round_id}/draft`, json("PUT", { design: { overall: { verdict: "approve" } } }))).status).toBe(200);
    expect(posted).toHaveLength(1);
    const feed = (await (await fetch(`${url}/cc/rounds`)).json()).rounds;
    expect(feed.filter((r: { status: string }) => r.status === "pending")).toHaveLength(1); // Standby/Feed counts include it
    expect(feed[0].deadlines).toEqual({});
  });
});
