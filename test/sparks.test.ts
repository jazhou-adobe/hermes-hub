/**
 * Sparks S1 (sparks spec; issue #79): capture → list → get through the Engine and `/cc/sparks*`, the
 * title and note limits, `sp_…` ids, newest-captured-first ordering, the migration, and a backup →
 * restore round trip keeping Sparks.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import type { Server } from "bun";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listMigrations, migrate, openDb } from "../src/db/db.ts";
import { HubError } from "../src/errors.ts";
import { backupNow, restoreBackup } from "../src/hub/backup.ts";
import { Engine, type Clock } from "../src/hub/engine.ts";
import { startServer } from "../src/hub/server.ts";

class FakeClock implements Clock {
  private ms = Date.parse("2026-12-16T09:00:00.000Z");
  now(): number {
    return this.ms;
  }
  advance(seconds: number): void {
    this.ms += seconds * 1000;
  }
}

const HUB = "/Users/me/projects/hermes-hub";
const NAPLANGO = "/Users/me/projects/naplango";
const PROJECTS = [HUB, NAPLANGO];

function newEngine(): { engine: Engine; clock: FakeClock } {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const clock = new FakeClock();
  return { engine: new Engine(db, "http://127.0.0.1:4747", clock), clock };
}

function refusal(fn: () => unknown): HubError {
  try {
    fn();
  } catch (err) {
    if (err instanceof HubError) return err;
    throw err;
  }
  throw new Error("expected a HubError");
}

describe("Sparks: capture, list and get (Engine)", () => {
  test("a captured Spark comes back from the list and by id, Captured, with no Handoffs", () => {
    const { engine } = newEngine();
    const spark = engine.captureSpark({ title: "  Group Feed Rounds by project  ", note: "One section per project", project: HUB }, PROJECTS);
    expect(spark).toEqual({
      id: spark.id,
      title: "Group Feed Rounds by project",
      note: "One section per project",
      project: HUB,
      status: "captured",
      captured_at: "2026-12-16T09:00:00.000Z",
      updated_at: "2026-12-16T09:00:00.000Z",
      handoffs: [],
    });
    expect(spark.id).toMatch(/^sp_[0-9a-z]{12}$/);
    expect(engine.spark(spark.id)).toEqual(spark);
    const list = engine.sparkList();
    expect(list.sparks).toEqual([
      {
        id: spark.id,
        title: spark.title,
        note: spark.note,
        project: HUB,
        status: "captured",
        captured_at: spark.captured_at,
        updated_at: spark.updated_at,
        last_handoff: null,
      },
    ]);
    expect(list.counts).toEqual({ captured: 1, handed_off: 0, dropped: 0 });
  });

  test("the note and project are optional: none means an empty note and no project", () => {
    const { engine } = newEngine();
    const spark = engine.captureSpark({ title: "Import MusicXML" }, PROJECTS);
    expect(spark.note).toBe("");
    expect(spark.project).toBeNull();
    expect(engine.captureSpark({ title: "Explicit none", project: null }, PROJECTS).project).toBeNull();
  });

  test("ids are sp_ plus 12 lowercase base-36 characters, distinct per Spark", () => {
    const { engine } = newEngine();
    const ids = Array.from({ length: 50 }, (_, i) => engine.captureSpark({ title: `Spark ${i}` }, PROJECTS).id);
    for (const id of ids) expect(id).toMatch(/^sp_[0-9a-z]{12}$/);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("the list is newest captured first, also within the same millisecond", () => {
    const { engine, clock } = newEngine();
    const first = engine.captureSpark({ title: "First" }, PROJECTS);
    clock.advance(60);
    const second = engine.captureSpark({ title: "Second" }, PROJECTS);
    const third = engine.captureSpark({ title: "Third, same instant" }, PROJECTS);
    expect(engine.sparkList().sparks.map((s) => s.title)).toEqual([third.title, second.title, first.title]);
    expect(engine.sparkList().counts.captured).toBe(3);
  });

  test("an unknown id is spark_not_found", () => {
    const { engine } = newEngine();
    const err = refusal(() => engine.spark("sp_000000000000"));
    expect(err.code).toBe("spark_not_found");
  });
});

describe("Sparks: title and note limits", () => {
  test("the title is 1–200 characters after trimming, counted as characters, not bytes", () => {
    const { engine } = newEngine();
    expect(engine.captureSpark({ title: "x".repeat(200) }, PROJECTS).title).toHaveLength(200);
    expect(engine.captureSpark({ title: ` ${"é".repeat(200)} ` }, PROJECTS).title).toBe("é".repeat(200));
    expect(engine.captureSpark({ title: "🚀".repeat(200) }, PROJECTS).title).toBe("🚀".repeat(200));
    for (const title of ["", "   ", "x".repeat(201), "é".repeat(201)]) {
      const err = refusal(() => engine.captureSpark({ title }, PROJECTS));
      expect(err.code).toBe("invalid_spark");
      expect(err.extra.field).toBe("title");
    }
  });

  test("the title is one line: any newline is refused, even one trimming would remove", () => {
    const { engine } = newEngine();
    for (const title of ["Two\nlines", "Carriage\rreturn", "Trailing newline\n", 42, undefined]) {
      const err = refusal(() => engine.captureSpark({ title }, PROJECTS));
      expect(err.code).toBe("invalid_spark");
      expect(err.extra.field).toBe("title");
    }
    expect(engine.sparkList().sparks).toEqual([]);
  });

  test("the note takes up to 64 KiB of UTF-8, markdown and newlines included", () => {
    const { engine } = newEngine();
    expect(engine.captureSpark({ title: "ASCII", note: "a".repeat(65536) }, PROJECTS).note).toHaveLength(65536);
    expect(engine.captureSpark({ title: "Two-byte", note: "é".repeat(32768) }, PROJECTS).note).toHaveLength(32768);
    expect(engine.captureSpark({ title: "Markdown", note: "## Shape\n\n- one\n- two" }, PROJECTS).note).toBe("## Shape\n\n- one\n- two");
    for (const note of ["a".repeat(65537), "é".repeat(32769), 7]) {
      const err = refusal(() => engine.captureSpark({ title: "Too long", note }, PROJECTS));
      expect(err.code).toBe("invalid_spark");
      expect(err.extra.field).toBe("note");
    }
  });

  test("a project must be one of the projects.json roots", () => {
    const { engine } = newEngine();
    expect(refusal(() => engine.captureSpark({ title: "Elsewhere", project: "/tmp/elsewhere" }, PROJECTS)).code).toBe("unknown_project");
    const err = refusal(() => engine.captureSpark({ title: "Not a path", project: 3 }, PROJECTS));
    expect(err.code).toBe("invalid_spark");
    expect(err.extra.field).toBe("project");
    expect(refusal(() => engine.captureSpark("not an object", PROJECTS)).code).toBe("invalid_spark");
  });
});

// ── HTTP ──────────────────────────────────────────────────────────────────────────────────────

function freePort(): number {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = probe;
  probe.stop(true);
  return port;
}

const servers: Server<undefined>[] = [];
const dirs: string[] = [];
const previousHome = process.env.HERMES_HUB_HOME;
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  if (previousHome === undefined) delete process.env.HERMES_HUB_HOME;
  else process.env.HERMES_HUB_HOME = previousHome;
});

/** A Hub on an in-memory database whose data folder holds a projects.json with PROJECTS. */
async function up(): Promise<string> {
  const home = mkdtempSync(join(tmpdir(), "hermes-sparks-"));
  dirs.push(home);
  process.env.HERMES_HUB_HOME = home;
  writeFileSync(join(home, "projects.json"), JSON.stringify({ projects: PROJECTS.map((root) => ({ root, committed: false })) }));
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const port = freePort();
  const url = `http://127.0.0.1:${port}`;
  servers.push(await startServer(new Engine(db, url), port));
  return url;
}

const capture = (url: string, body: unknown) =>
  fetch(`${url}/cc/sparks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

describe("Sparks: /cc/sparks", () => {
  test("POST captures and returns the Spark; GET lists it with counts; GET by id returns it with its Handoffs", async () => {
    const url = await up();
    const res = await capture(url, { title: "Offline mode for practice tests", note: "Cache the next 3 tests", project: NAPLANGO });
    expect(res.status).toBe(201);
    const spark = await res.json();
    expect(spark).toMatchObject({ title: "Offline mode for practice tests", note: "Cache the next 3 tests", project: NAPLANGO, status: "captured", handoffs: [] });
    expect(spark.id).toMatch(/^sp_[0-9a-z]{12}$/);
    await capture(url, { title: "Weekly mileage chart" });

    const list = await (await fetch(`${url}/cc/sparks`)).json();
    expect(list.sparks.map((s: { title: string }) => s.title)).toEqual(["Weekly mileage chart", "Offline mode for practice tests"]);
    expect(list.counts).toEqual({ captured: 2, handed_off: 0, dropped: 0 });

    const one = await fetch(`${url}/cc/sparks/${spark.id}`);
    expect(one.status).toBe(200);
    expect(await one.json()).toEqual(spark);
  });

  test("invalid_spark (400) names the field; unknown_project (400); spark_not_found (404)", async () => {
    const url = await up();
    const bad = await capture(url, { title: "Two\nlines" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ code: "invalid_spark", field: "title" });
    const unknown = await capture(url, { title: "Elsewhere", project: "/tmp/elsewhere" });
    expect(unknown.status).toBe(400);
    expect((await unknown.json()).code).toBe("unknown_project");
    const notJson = await fetch(`${url}/cc/sparks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" });
    expect(notJson.status).toBe(400);
    expect((await notJson.json()).code).toBe("invalid_spark");
    const missing = await fetch(`${url}/cc/sparks/sp_000000000000`);
    expect(missing.status).toBe(404);
    expect((await missing.json()).code).toBe("spark_not_found");
  });

  test("/sparks and /sparks/<id> serve the Command Center page", async () => {
    const url = await up();
    for (const path of ["/sparks", "/sparks/sp_000000000000"]) {
      const res = await fetch(`${url}${path}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
    }
  }, 30_000);
});

// ── Storage ───────────────────────────────────────────────────────────────────────────────────

describe("Sparks: storage", () => {
  test("the migration adds the Spark tables to a database at the previous version, keeping its data", () => {
    const db = new Database(":memory:", { strict: true });
    const all = listMigrations();
    const sparks = all.find((m) => m.sql.includes("CREATE TABLE sparks"))!;
    db.transaction(() => {
      for (const m of all.filter((m) => m.version < sparks.version)) {
        db.exec(m.sql);
        db.exec(`PRAGMA user_version = ${m.version}`);
      }
    })();
    db.query("INSERT INTO sessions (id, token, kind, session_key, created_at, last_seen) VALUES ('s_one', 't1', 'test', 'k1', '2026-01-01', '2026-01-01')").run();

    expect(migrate(db).map((m) => m.version)).toContain(sparks.version);
    expect(db.query<{ id: string }, []>("SELECT id FROM sessions").all()).toEqual([{ id: "s_one" }]);
    const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name);
    expect(tables).toEqual(expect.arrayContaining(["sparks", "spark_handoffs", "sparks_fts"]));
    expect(db.query<{ n: number }, []>("SELECT count(*) AS n FROM spark_handoffs").get()!.n).toBe(0);

    const engine = new Engine(db, "http://127.0.0.1:4747", new FakeClock());
    const spark = engine.captureSpark({ title: "After the migration", note: "Searchable note" }, PROJECTS);
    // Capture keeps the search index in step, title and note both.
    const hits = db.query<{ spark_id: string }, [string]>("SELECT spark_id FROM sparks_fts WHERE sparks_fts MATCH ?").all("searchable");
    expect(hits).toEqual([{ spark_id: spark.id }]);
    expect(db.query<{ spark_id: string }, [string]>("SELECT spark_id FROM sparks_fts WHERE sparks_fts MATCH ?").all("migration")).toEqual([{ spark_id: spark.id }]);
  });

  test("a backup → restore round trip keeps the Sparks in the backup and drops later ones", () => {
    const dir = mkdtempSync(join(tmpdir(), "hermes-sparks-backup-"));
    dirs.push(dir);
    process.env.HERMES_HUB_HOME = dir; // migrate() backs up into the data folder
    const dbPath = join(dir, "hub.db");
    const contents = join(dir, "contents");
    let db = openDb(dbPath);
    migrate(db);
    const kept = new Engine(db, "http://127.0.0.1:4747", new FakeClock()).captureSpark({ title: "Kept", note: "In the backup", project: HUB }, PROJECTS);
    backupNow(db, join(dir, "backup"), contents);
    new Engine(db, "http://127.0.0.1:4747", new FakeClock()).captureSpark({ title: "After the backup" }, PROJECTS);
    db.close();

    restoreBackup(openDb, dbPath, contents, join(dir, "backup"));
    db = openDb(dbPath);
    const engine = new Engine(db, "http://127.0.0.1:4747", new FakeClock());
    expect(engine.sparkList().sparks.map((s) => s.title)).toEqual(["Kept"]);
    expect(engine.spark(kept.id)).toEqual(kept);
    db.close();
  });
});
