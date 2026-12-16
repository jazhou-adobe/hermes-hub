import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import type { Server } from "bun";
import { migrate } from "../src/db/db.ts";
import { Engine, type Clock, type SessionRow } from "../src/hub/engine.ts";
import { startServer } from "../src/hub/server.ts";
import { validateAnswer, validateRound } from "../src/schema/validate.ts";
import type { Round } from "../src/schema/types.ts";

function newEngine(): Engine {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  return new Engine(db, "http://127.0.0.1:4747");
}

function session(engine: Engine, label: string, cwd?: string): SessionRow {
  const res = engine.upsertSession({ kind: "script", session_key: label, label, cwd });
  return engine.sessionFor(res.token);
}

/** Submits, then cancels Engine's real scheduling timer so the test drives time itself. */
function submit(engine: Engine, s: SessionRow, round: Round) {
  const res = engine.submit(s, round, Buffer.byteLength(JSON.stringify(round)));
  engine.stop();
  return res;
}

const ROUND_WITH_ATTACHMENT: Round = {
  schema: "hermes.round/v1",
  title: "Deploy the frobnicator",
  context: "about to ship a widget",
  questions: [
    {
      id: "q1",
      kind: "text",
      prompt: "Any concerns about the rollback plan?",
      detail: "think about kittens before merging",
      attachments: [{ kind: "markdown", title: "diff", content: "the secret word is wizardquokka" }],
    },
  ],
};

describe("answered log: free-text search", () => {
  test("a word from the prompt, detail or note matches; a word only in an Attachment does not", () => {
    const engine = newEngine();
    const s = session(engine, "a1");
    const { round_id } = submit(engine, s, ROUND_WITH_ATTACHMENT);
    engine.send(round_id, { questions: { q1: { value: { text: "none, ship it" } } }, note: "ship on friday afternoon" });

    expect(engine.log({ q: "rollback" }).map((e) => e.meta.round_id)).toEqual([round_id]);
    expect(engine.log({ q: "kittens" }).map((e) => e.meta.round_id)).toEqual([round_id]);
    expect(engine.log({ q: "friday" }).map((e) => e.meta.round_id)).toEqual([round_id]);
    expect(engine.log({ q: "wizardquokka" })).toEqual([]);
  });

  test("quotes, brackets and FTS operators in the search are plain words, never a syntax error", () => {
    const engine = newEngine();
    const s = session(engine, "a1");
    const { round_id } = submit(engine, s, ROUND_WITH_ATTACHMENT);
    engine.dismiss(round_id, {});

    for (const q of ['"(NEAR AND* col:', "rollback)", '"rollback', "rollback OR", "  "]) expect(() => engine.log({ q })).not.toThrow();
    expect(engine.log({ q: '"rollback' }).map((e) => e.meta.round_id)).toEqual([round_id]);
    expect(engine.log({ q: "(rollback)" }).map((e) => e.meta.round_id)).toEqual([round_id]);
    expect(engine.log({ q: "  " }).map((e) => e.meta.round_id)).toEqual([round_id]);
  });

  test("the matched snippet is returned with <mark> highlights", () => {
    const engine = newEngine();
    const s = session(engine, "a1");
    const { round_id } = submit(engine, s, ROUND_WITH_ATTACHMENT);
    engine.dismiss(round_id, {});

    const [entry] = engine.log({ q: "rollback" });
    expect(entry?.snippet).toContain("<mark>rollback</mark>");
  });
});

describe("answered log: export round-trips against the schema", () => {
  test("every exported round and answer validates", () => {
    const engine = newEngine();
    const s = session(engine, "a1");

    const sent = submit(engine, s, ROUND_WITH_ATTACHMENT);
    engine.send(sent.round_id, { questions: { q1: { value: { text: "looks fine" } } } });

    const dismissed = submit(engine, s, { ...ROUND_WITH_ATTACHMENT, title: "Unrelated" });
    engine.dismiss(dismissed.round_id, { note: "not needed" });

    const redirected = submit(engine, s, { ...ROUND_WITH_ATTACHMENT, title: "Redirect me" });
    engine.redirect(redirected.round_id, { message: "ask the on-call instead" });

    const exported = engine.exportLog({});
    expect(exported.length).toBe(3);
    for (const { round, answer } of exported) {
      expect(validateRound(round)).toEqual([]);
      expect(validateAnswer(answer)).toEqual([]);
    }
  });
});

describe("answered log: filters combine (AND)", () => {
  test("outcome and callsign narrow together", () => {
    const engine = newEngine();
    const a = session(engine, "alpha");
    const b = session(engine, "bravo");

    const r1 = submit(engine, a, { ...ROUND_WITH_ATTACHMENT, title: "alpha dismissed" });
    engine.dismiss(r1.round_id, {});
    const r2 = submit(engine, b, { ...ROUND_WITH_ATTACHMENT, title: "bravo dismissed" });
    engine.dismiss(r2.round_id, {});
    const r3 = submit(engine, a, { ...ROUND_WITH_ATTACHMENT, title: "alpha answered" });
    engine.send(r3.round_id, { questions: { q1: { value: { text: "ok" } } } });

    const alphaCallsign = engine.log({ session_id: a.id })[0]!.meta.callsign;
    expect(engine.log({ outcome: "dismissed" }).length).toBe(2);
    expect(engine.log({ callsign: alphaCallsign }).length).toBe(2);
    const narrowed = engine.log({ outcome: "dismissed", callsign: alphaCallsign });
    expect(narrowed.map((e) => e.round.title)).toEqual(["alpha dismissed"]);
  });

  test("project (git root, else cwd) narrows alongside outcome", () => {
    const engine = newEngine();
    const s = session(engine, "a1", "/Users/jazhou/proj-a");
    const { round_id } = submit(engine, s, { ...ROUND_WITH_ATTACHMENT, title: "in proj-a" });
    engine.dismiss(round_id, {});

    expect(engine.log({ project: "/Users/jazhou/proj-a" }).length).toBe(1);
    expect(engine.log({ project: "/Users/jazhou/proj-a", outcome: "answered" }).length).toBe(0);
    expect(engine.log({ project: "/elsewhere" }).length).toBe(0);
  });
});

/** A clock the test advances itself, so each Round's decided_at is known. */
class FakeClock implements Clock {
  ms = Date.parse("2026-11-20T00:00:00.000Z");
  now(): number {
    return this.ms;
  }
  advance(seconds: number): void {
    this.ms += seconds * 1000;
  }
}

function clockedEngine(): { engine: Engine; db: Database; clock: FakeClock } {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const clock = new FakeClock();
  return { engine: new Engine(db, "http://127.0.0.1:4747", clock), db, clock };
}

const TEXT_ROUND: Round = { schema: "hermes.round/v1", title: "Plain", questions: [{ id: "q1", kind: "text", prompt: "Anything?" }] };
const ids = (entries: { meta: { round_id: string } }[]) => entries.map((e) => e.meta.round_id).sort();

describe("answered log: Delivery filter", () => {
  test("delivered and not picked up split the log and combine with Outcome", () => {
    const { engine } = clockedEngine();
    const s = session(engine, "a1");
    const picked = submit(engine, s, TEXT_ROUND).round_id;
    engine.send(picked, { questions: { q1: { value: { text: "yes" } } } });
    engine.get(s, picked); // the Agent picks the Answer up
    const waiting = submit(engine, s, TEXT_ROUND).round_id;
    engine.send(waiting, { questions: { q1: { value: { text: "no" } } } });
    const dismissed = submit(engine, s, TEXT_ROUND).round_id;
    engine.dismiss(dismissed, {});
    engine.get(s, dismissed);

    expect(ids(engine.log({ delivery: "delivered" }))).toEqual([picked, dismissed].sort());
    expect(ids(engine.log({ delivery: "not_picked_up" }))).toEqual([waiting]);
    expect(ids(engine.log({ delivery: "delivered", outcome: "answered" }))).toEqual([picked]);
    expect(engine.logTotal({ delivery: "not_picked_up", outcome: "dismissed" })).toBe(0);
  });
});

describe("answered log: Set by filter", () => {
  test("You, Policy and Advisor read each Question's setter; one Round can match several", () => {
    const { engine, db, clock } = clockedEngine();
    const s = session(engine, "a1");
    const policyRound: Round = { ...TEXT_ROUND, questions: [{ id: "q1", kind: "single", prompt: "Which?", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }], recommended: "a" }] };

    // Expired: the policy applied the recommended value.
    const expired = submit(engine, s, { ...policyRound, policy: { on_timeout: "apply_recommended", after_seconds: 10 } }).round_id;
    // Mixed: one Question locked by its policy, the other sent by the Human.
    const mixed = submit(engine, s, {
      ...TEXT_ROUND,
      questions: [{ ...policyRound.questions[0]!, policy: { on_timeout: "apply_recommended", after_seconds: 10 } }, { id: "q2", kind: "text", prompt: "And?" }],
    }).round_id;
    clock.advance(11);
    engine.fireDue();
    engine.stop();
    engine.send(mixed, { questions: { q2: { value: { text: "mine" } } } });

    // Advisor: the Human sent the Suggestion's value unchanged.
    const advised = submit(engine, s, TEXT_ROUND).round_id;
    db.query("UPDATE rounds SET suggestion = ? WHERE id = ?").run(
      JSON.stringify({ advisor: "codex-review", run_id: "run_1", questions: { q1: { value: { text: "suggested" } } } }),
      advised,
    );
    engine.send(advised, { questions: { q1: { value: { text: "suggested" } } } });

    const human = submit(engine, s, TEXT_ROUND).round_id;
    engine.send(human, { questions: { q1: { value: { text: "typed" } } } });
    // Dismissed: no value set by anyone.
    const dismissed = submit(engine, s, TEXT_ROUND).round_id;
    engine.dismiss(dismissed, {});

    expect(ids(engine.log({ set_by: "human" }))).toEqual([mixed, human].sort());
    expect(ids(engine.log({ set_by: "policy" }))).toEqual([expired, mixed].sort());
    expect(ids(engine.log({ set_by: "advisor" }))).toEqual([advised]);
    expect(ids(engine.log({ set_by: "policy", outcome: "expired" }))).toEqual([expired]);
    expect(engine.log({ set_by: "advisor", outcome: "dismissed" })).toEqual([]);
  });
});

describe("answered log: pages", () => {
  test("offset and limit pick a page, newest first; the total counts every match", () => {
    const { engine, clock } = clockedEngine();
    const a = session(engine, "alpha");
    const b = session(engine, "bravo");
    const made: string[] = [];
    for (let i = 0; i < 5; i++) {
      const id = submit(engine, a, { ...TEXT_ROUND, title: `alpha ${i}` }).round_id;
      clock.advance(60);
      engine.dismiss(id, {});
      made.push(id);
    }
    const other = submit(engine, b, TEXT_ROUND).round_id;
    clock.advance(60);
    engine.dismiss(other, {});
    const newestFirst = made.reverse();
    const alpha = engine.log({ session_id: a.id })[0]!.meta.callsign;

    expect(engine.log({ callsign: alpha, limit: 2, offset: 2 }).map((e) => e.meta.round_id)).toEqual(newestFirst.slice(2, 4));
    expect(engine.log({ callsign: alpha, limit: 2, offset: 4 }).map((e) => e.meta.round_id)).toEqual(newestFirst.slice(4));
    expect(engine.log({ callsign: alpha, limit: 0 })).toEqual([]);
    expect(engine.logTotal({ callsign: alpha, limit: 2, offset: 2 })).toBe(5);
    expect(engine.logTotal({})).toBe(6);
  });
});

describe("answered log: calendar day counts", () => {
  test("days are cut at the time zone's local midnight", () => {
    const { engine, clock } = clockedEngine();
    const s = session(engine, "a1");
    clock.advance(3 * 3600); // 2026-11-20T03:00Z: 19:00 on the 19th in Los Angeles (UTC−8)
    const early = submit(engine, s, TEXT_ROUND).round_id;
    engine.dismiss(early, {});
    clock.advance(7 * 3600); // 2026-11-20T10:00Z: 02:00 on the 20th in Los Angeles
    const late = submit(engine, s, TEXT_ROUND).round_id;
    engine.send(late, { questions: { q1: { value: { text: "ok" } } } });

    expect(engine.logDays({})).toEqual({ "2026-11-20": 2 });
    expect(engine.logDays({}, "America/Los_Angeles")).toEqual({ "2026-11-19": 1, "2026-11-20": 1 });
    expect(engine.logDays({ outcome: "answered" }, "America/Los_Angeles")).toEqual({ "2026-11-20": 1 });
    expect(engine.logDays({}, "Asia/Tokyo")).toEqual({ "2026-11-20": 2 });
  });
});

describe("answered log: a Draft that was never sent", () => {
  test("shows as Not sent with its content retrievable", () => {
    const engine = newEngine();
    const s = session(engine, "a1");
    const { round_id } = submit(engine, s, ROUND_WITH_ATTACHMENT);
    engine.saveDraft(round_id, { questions: { q1: { value: { text: "half-written thought" } } } });
    engine.dismiss(round_id, {});

    const [entry] = engine.log({});
    expect(entry?.draft?.questions?.q1?.value).toEqual({ text: "half-written thought" });
  });

  test("Send clears the Draft, so a sent Round shows none", () => {
    const engine = newEngine();
    const s = session(engine, "a1");
    const { round_id } = submit(engine, s, ROUND_WITH_ATTACHMENT);
    engine.saveDraft(round_id, { questions: { q1: { value: { text: "draft text" } } } });
    engine.send(round_id, { questions: { q1: { value: { text: "final text" } } } });

    const [entry] = engine.log({});
    expect(entry?.draft).toBeNull();
  });
});

describe("answered log: database size", () => {
  test("dbSizeBytes is 0 for an in-memory database and never throws", () => {
    const engine = newEngine();
    expect(engine.dbSizeBytes()).toBe(0);
  });
});

function freePort(): number {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = probe;
  probe.stop(true);
  return port;
}

const servers: Server<undefined>[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

async function up(clock?: Clock): Promise<{ url: string; engine: Engine }> {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const port = freePort();
  const url = `http://127.0.0.1:${port}`;
  const engine = new Engine(db, url, clock);
  const server = await startServer(engine, port);
  servers.push(server);
  return { url, engine };
}

async function openSession(url: string): Promise<string> {
  const res = await fetch(`${url}/v1/sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "script", session_key: "a1", label: "a1" }),
  });
  const body = await res.json();
  return body.token;
}

describe("GET /cc/log and /cc/log/export over HTTP", () => {
  test("/cc/log applies query filters and reports the database size", async () => {
    const { url, engine } = await up();
    const token = await openSession(url);
    const submitRes = await fetch(`${url}/v1/rounds`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Hermes-Session": token },
      body: JSON.stringify(ROUND_WITH_ATTACHMENT),
    });
    const { round_id } = await submitRes.json();
    engine.dismiss(round_id, { note: "closing it" });

    const res = await fetch(`${url}/cc/log?outcome=dismissed&q=rollback`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.entries.map((e: { meta: { round_id: string } }) => e.meta.round_id)).toEqual([round_id]);
    expect(typeof body.db_size_bytes).toBe("number");

    const miss = await fetch(`${url}/cc/log?outcome=answered`);
    expect(await miss.json()).toMatchObject({ entries: [], total: 0 });
  });

  test("/cc/log pages with limit and offset; /cc/log/days and /cc/log/facets read the same filters", async () => {
    const clock = new FakeClock();
    const { url, engine } = await up(clock);
    const s = session(engine, "a1", "/Users/jazhou/proj-a");
    const made: string[] = [];
    for (let i = 0; i < 3; i++) {
      clock.advance(6 * 3600); // 06:00Z, 12:00Z, 18:00Z on 2026-11-20
      const id = submit(engine, s, TEXT_ROUND).round_id;
      engine.dismiss(id, {});
      made.push(id);
    }

    const page = await (await fetch(`${url}/cc/log?limit=2&offset=2`)).json();
    expect(page.total).toBe(3);
    expect(page.entries.map((e: { meta: { round_id: string } }) => e.meta.round_id)).toEqual([made[0]]);
    expect(await (await fetch(`${url}/cc/log?limit=0`)).json()).toMatchObject({ entries: [], total: 3 });
    expect((await (await fetch(`${url}/cc/log?type=revision`)).json()).total).toBe(0);
    expect((await (await fetch(`${url}/cc/log?delivery=not_picked_up&set_by=human`)).json()).total).toBe(0);

    // 18:00Z on the 20th is 03:00 on the 21st in Tokyo (UTC+9).
    expect(await (await fetch(`${url}/cc/log/days?tz=Asia%2FTokyo`)).json()).toEqual({ "2026-11-20": 2, "2026-11-21": 1 });
    expect(await (await fetch(`${url}/cc/log/days?tz=Asia%2FTokyo&outcome=answered`)).json()).toEqual({});

    const facets = await (await fetch(`${url}/cc/log/facets`)).json();
    expect(facets).toEqual({ callsigns: [engine.log({})[0]!.meta.callsign], projects: ["/Users/jazhou/proj-a"] });
  });

  test("/cc/log/export ignores limit and offset: it exports the whole filtered log", async () => {
    const { url, engine } = await up();
    const s = session(engine, "a1");
    for (let i = 0; i < 3; i++) engine.dismiss(submit(engine, s, TEXT_ROUND).round_id, {});
    const answered = submit(engine, s, TEXT_ROUND).round_id;
    engine.send(answered, { questions: { q1: { value: { text: "ok" } } } });

    expect(await (await fetch(`${url}/cc/log/export?limit=1&offset=1`)).json()).toHaveLength(4);
    expect(await (await fetch(`${url}/cc/log/export?outcome=dismissed&limit=1`)).json()).toHaveLength(3);
    expect(engine.exportLog({ limit: 1, offset: 3 })).toHaveLength(4);
  });

  test("/cc/log/export downloads the filtered array with a Content-Disposition header", async () => {
    const { url, engine } = await up();
    const token = await openSession(url);
    const submitRes = await fetch(`${url}/v1/rounds`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Hermes-Session": token },
      body: JSON.stringify(ROUND_WITH_ATTACHMENT),
    });
    const { round_id } = await submitRes.json();
    engine.send(round_id, { questions: { q1: { value: { text: "fine" } } } });

    const res = await fetch(`${url}/cc/log/export`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Disposition")).toMatch(/^attachment; filename="hermes-log-\d{4}-\d{2}-\d{2}\.json"$/);
    const body = await res.json();
    expect(body).toHaveLength(1);
    expect(body[0].meta.round_id).toBe(round_id);
    expect(validateRound(body[0].round)).toEqual([]);
    expect(validateAnswer(body[0].answer)).toEqual([]);
  });
});
