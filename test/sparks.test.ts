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

function newEngine(): { engine: Engine; clock: FakeClock; db: Database } {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const clock = new FakeClock();
  return { engine: new Engine(db, "http://127.0.0.1:4747", clock), clock, db };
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

/**
 * Records a Handoff straight into `spark_handoffs`, as S3's Handoff menu will: the Spark's values as the
 * snapshot, and a Captured Spark becomes Handed off.
 */
function handOff(db: Database, id: string, at: string, form: "markdown" | "agent_command" = "markdown"): void {
  db.query(
    `INSERT INTO spark_handoffs (spark_id, at, form, agent, title, note, project)
     SELECT id, ?, ?, ?, title, note, project FROM sparks WHERE id = ?`,
  ).run(at, form, form === "markdown" ? null : "claude", id);
  db.query("UPDATE sparks SET status = 'handed_off' WHERE id = ?").run(id);
}

const ftsHits = (db: Database, term: string) =>
  db.query<{ spark_id: string }, [string]>("SELECT spark_id FROM sparks_fts WHERE sparks_fts MATCH ?").all(term).map((r) => r.spark_id);

describe("Sparks: edit (Engine)", () => {
  test("title, note and project change on their own; updated_at moves, the status and captured_at stay", () => {
    const { engine, clock } = newEngine();
    const spark = engine.captureSpark({ title: "Group Feed Rounds", note: "One section", project: HUB }, PROJECTS);
    clock.advance(60);
    const titled = engine.editSpark(spark.id, { title: "  Group Feed Rounds by project " }, PROJECTS);
    expect(titled).toMatchObject({ title: "Group Feed Rounds by project", note: "One section", project: HUB, status: "captured" });
    expect(titled.captured_at).toBe("2026-12-16T09:00:00.000Z");
    expect(titled.updated_at).toBe("2026-12-16T09:01:00.000Z");
    clock.advance(60);
    expect(engine.editSpark(spark.id, { note: "## Shape\n\n- per project" }, PROJECTS)).toMatchObject({ title: titled.title, note: "## Shape\n\n- per project", project: HUB });
    expect(engine.editSpark(spark.id, { project: NAPLANGO }, PROJECTS).project).toBe(NAPLANGO);
    const cleared = engine.editSpark(spark.id, { note: "", project: null }, PROJECTS);
    expect(cleared).toMatchObject({ note: "", project: null, updated_at: "2026-12-16T09:02:00.000Z" });
    expect(engine.spark(spark.id)).toEqual(cleared);
    expect(engine.sparkList().sparks[0]).toMatchObject({ title: titled.title, note: "", project: null });
  });

  test("an edit that changes nothing leaves updated_at alone", () => {
    const { engine, clock } = newEngine();
    const spark = engine.captureSpark({ title: "Same", note: "Same note", project: HUB }, PROJECTS);
    clock.advance(60);
    expect(engine.editSpark(spark.id, { title: "Same ", note: "Same note", project: HUB }, PROJECTS).updated_at).toBe(spark.updated_at);
  });

  test("the limits are capture's: one-line title of 1–200 characters, note up to 64 KiB, a projects.json root", () => {
    const { engine } = newEngine();
    const spark = engine.captureSpark({ title: "Limits" }, PROJECTS);
    for (const [body, field] of [
      [{ title: "" }, "title"],
      [{ title: "Two\nlines" }, "title"],
      [{ title: "x".repeat(201) }, "title"],
      [{ title: undefined }, "title"],
      [{ note: "a".repeat(65537) }, "note"],
      [{ note: null }, "note"],
      [{ project: 3 }, "project"],
    ] as const) {
      const err = refusal(() => engine.editSpark(spark.id, body, PROJECTS));
      expect(err.code).toBe("invalid_spark");
      expect(err.extra.field).toBe(field);
    }
    expect(refusal(() => engine.editSpark(spark.id, "not an object", PROJECTS)).code).toBe("invalid_spark");
    expect(refusal(() => engine.editSpark(spark.id, { project: "/tmp/elsewhere" }, PROJECTS)).code).toBe("unknown_project");
    expect(engine.spark(spark.id)).toEqual(spark);
  });

  test("a root that left projects.json stays on the Spark through other edits; only a project change is checked", () => {
    const { engine } = newEngine();
    const spark = engine.captureSpark({ title: "Before the move", project: NAPLANGO }, PROJECTS);
    const now = [HUB]; // naplango left projects.json
    expect(engine.editSpark(spark.id, { title: "After the move", project: NAPLANGO }, now).project).toBe(NAPLANGO);
    expect(engine.editSpark(spark.id, { project: HUB }, now).project).toBe(HUB);
    expect(refusal(() => engine.editSpark(spark.id, { project: NAPLANGO }, now)).code).toBe("unknown_project");
  });

  test("editing a Handed off Spark keeps it Handed off and its Handoff snapshot as copied", () => {
    const { engine, db } = newEngine();
    const spark = engine.captureSpark({ title: "Copied once", note: "As copied" }, PROJECTS);
    handOff(db, spark.id, "2026-12-16T09:00:30.000Z");
    const edited = engine.editSpark(spark.id, { note: "Changed after" }, PROJECTS);
    expect(edited.status).toBe("handed_off");
    expect(edited.handoffs).toEqual([{ at: "2026-12-16T09:00:30.000Z", form: "markdown", agent: null, title: "Copied once", note: "As copied", project: null }]);
  });

  test("a Dropped Spark is read-only: spark_dropped, even for an invalid body", () => {
    const { engine } = newEngine();
    const spark = engine.captureSpark({ title: "Set aside" }, PROJECTS);
    engine.setSparkStatus(spark.id, { to: "dropped" });
    for (const body of [{ title: "New title" }, { note: "New note" }, { project: HUB }, { title: "" }]) {
      expect(refusal(() => engine.editSpark(spark.id, body, PROJECTS)).code).toBe("spark_dropped");
    }
    expect(engine.spark(spark.id).title).toBe("Set aside");
    expect(refusal(() => engine.editSpark("sp_000000000000", { title: "x" }, PROJECTS)).code).toBe("spark_not_found");
  });

  test("edits keep the search index in step: the old words leave it, the new ones are found", () => {
    const { engine, db } = newEngine();
    const spark = engine.captureSpark({ title: "Heatmap", note: "Mileage by week" }, PROJECTS);
    engine.editSpark(spark.id, { title: "Calendar", note: "Kilometres by month" }, PROJECTS);
    expect(ftsHits(db, "heatmap")).toEqual([]);
    expect(ftsHits(db, "mileage")).toEqual([]);
    expect(ftsHits(db, "calendar")).toEqual([spark.id]);
    expect(ftsHits(db, "kilometres")).toEqual([spark.id]);
  });
});

describe("Sparks: status (Engine)", () => {
  const capturedSpark = () => {
    const ctx = newEngine();
    const spark = ctx.engine.captureSpark({ title: "Moving" }, PROJECTS);
    return { ...ctx, id: spark.id };
  };
  const handedOffSpark = () => {
    const ctx = capturedSpark();
    handOff(ctx.db, ctx.id, "2026-12-16T09:00:10.000Z");
    return ctx;
  };
  const droppedSpark = () => {
    const ctx = capturedSpark();
    ctx.engine.setSparkStatus(ctx.id, { to: "dropped" });
    return ctx;
  };

  test("every move in the status diagram: Drop, Set back to Captured, Restore; updated_at moves", () => {
    for (const [make, to, word] of [
      [capturedSpark, "dropped", "Drop while Captured"],
      [handedOffSpark, "dropped", "Drop while Handed off"],
      [handedOffSpark, "captured", "Set back to Captured"],
      [droppedSpark, "captured", "Restore"],
    ] as const) {
      const { engine, clock, id } = make();
      clock.advance(60);
      const moved = engine.setSparkStatus(id, { to });
      expect({ word, status: moved.status }).toEqual({ word, status: to });
      expect(moved.updated_at).toBe("2026-12-16T09:01:00.000Z");
      expect(engine.sparkList().counts[to]).toBe(1);
    }
  });

  test("every other move is invalid_transition, and nothing changes", () => {
    for (const [make, to] of [
      [capturedSpark, "captured"],
      [capturedSpark, "handed_off"],
      [handedOffSpark, "handed_off"],
      [droppedSpark, "dropped"],
      [droppedSpark, "handed_off"],
    ] as const) {
      const { engine, id } = make();
      const before = engine.spark(id);
      const err = refusal(() => engine.setSparkStatus(id, { to }));
      expect({ from: before.status, to, code: err.code }).toEqual({ from: before.status, to, code: "invalid_transition" });
      expect(engine.spark(id)).toEqual(before);
    }
  });

  test("a status that is not one is invalid_spark naming `to`; an unknown Spark is spark_not_found", () => {
    const { engine, id } = capturedSpark();
    for (const body of [{ to: "archived" }, {}, "dropped", null]) {
      const err = refusal(() => engine.setSparkStatus(id, body));
      expect(err.code).toBe("invalid_spark");
      expect(err.extra.field).toBe("to");
    }
    expect(refusal(() => engine.setSparkStatus("sp_000000000000", { to: "dropped" })).code).toBe("spark_not_found");
  });

  test("the Handoff history survives Set back, Drop and Restore; Restore returns to Captured even with Handoffs", () => {
    const { engine, db, id } = capturedSpark();
    handOff(db, id, "2026-12-16T09:00:10.000Z", "agent_command");
    handOff(db, id, "2026-12-16T09:00:20.000Z");
    const history = engine.spark(id).handoffs;
    expect(history.map((h) => h.form)).toEqual(["agent_command", "markdown"]);
    expect(engine.setSparkStatus(id, { to: "captured" }).handoffs).toEqual(history);
    expect(engine.setSparkStatus(id, { to: "dropped" }).handoffs).toEqual(history);
    const restored = engine.setSparkStatus(id, { to: "captured" });
    expect(restored.status).toBe("captured");
    expect(restored.handoffs).toEqual(history);
    expect(engine.sparkList().sparks[0]!.last_handoff).toEqual({ at: "2026-12-16T09:00:20.000Z", form: "markdown", agent: null });
  });
});

describe("Sparks: delete (Engine)", () => {
  test("only a Dropped Spark is deleted, with its Handoff history and search entry", () => {
    const { engine, db } = newEngine();
    const keep = engine.captureSpark({ title: "Kept heatmap" }, PROJECTS);
    const spark = engine.captureSpark({ title: "Deleted heatmap", note: "gone" }, PROJECTS);
    expect(refusal(() => engine.deleteSpark(spark.id)).code).toBe("spark_not_dropped");
    handOff(db, spark.id, "2026-12-16T09:00:10.000Z");
    expect(refusal(() => engine.deleteSpark(spark.id)).code).toBe("spark_not_dropped");
    engine.setSparkStatus(spark.id, { to: "dropped" });

    expect(engine.deleteSpark(spark.id)).toEqual({ deleted: spark.id });
    expect(refusal(() => engine.spark(spark.id)).code).toBe("spark_not_found");
    expect(db.query<{ n: number }, [string]>("SELECT count(*) AS n FROM spark_handoffs WHERE spark_id = ?").get(spark.id)!.n).toBe(0);
    expect(ftsHits(db, "heatmap")).toEqual([keep.id]);
    expect(engine.sparkList()).toEqual({ sparks: [expect.objectContaining({ id: keep.id })], counts: { captured: 1, handed_off: 0, dropped: 0 }, projects: [null] });
    expect(refusal(() => engine.deleteSpark(spark.id)).code).toBe("spark_not_found");
  });
});

describe("Sparks: Handoffs (Engine)", () => {
  test("a Handoff records the form, agent and a snapshot of the stored Spark, and returns it with the markdown", () => {
    const { engine, clock } = newEngine();
    const spark = engine.captureSpark({ title: "Group Feed Rounds by project", note: "One column per project.", project: HUB }, PROJECTS);
    clock.advance(30);
    const result = engine.handOffSpark(spark.id, { form: "agent_command", agent: "claude" });
    const first = { at: "2026-12-16T09:00:30.000Z", form: "agent_command", agent: "claude", title: "Group Feed Rounds by project", note: "One column per project.", project: HUB } as const;
    expect(result.handoff).toEqual(first);
    expect(result.markdown).toBe("# Group Feed Rounds by project\n\nOne column per project.\n\nProject: /Users/me/projects/hermes-hub");
    expect(result.spark).toEqual(engine.spark(spark.id));

    // Later edits leave the snapshot as copied; the next Handoff snapshots the new values.
    clock.advance(30);
    engine.editSpark(spark.id, { note: "", project: null }, PROJECTS);
    clock.advance(30);
    const again = engine.handOffSpark(spark.id, { form: "markdown" });
    expect(again.markdown).toBe("# Group Feed Rounds by project");
    const second = { at: "2026-12-16T09:01:30.000Z", form: "markdown", agent: null, title: "Group Feed Rounds by project", note: "", project: null } as const;
    expect(engine.spark(spark.id).handoffs).toEqual([first, second]);
    expect(engine.sparkList().sparks[0]!.last_handoff).toEqual({ at: "2026-12-16T09:01:30.000Z", form: "markdown", agent: null });
  });

  test("the first Handoff moves Captured → Handed off (updated_at moves); a Handoff again keeps it Handed off", () => {
    const { engine, clock } = newEngine();
    const spark = engine.captureSpark({ title: "Moves on" }, PROJECTS);
    clock.advance(10);
    const handed = engine.handOffSpark(spark.id, { form: "agent_command", agent: "omp" }).spark;
    expect(handed.status).toBe("handed_off");
    expect(handed.updated_at).toBe("2026-12-16T09:00:10.000Z");
    clock.advance(10);
    const again = engine.handOffSpark(spark.id, { form: "agent_command", agent: "codex" }).spark;
    expect(again.status).toBe("handed_off");
    expect(again.updated_at).toBe("2026-12-16T09:00:10.000Z");
    expect(again.handoffs.map((h) => h.agent)).toEqual(["omp", "codex"]);
    expect(engine.sparkList().counts).toEqual({ captured: 0, handed_off: 1, dropped: 0 });
  });

  test("a Dropped Spark is refused with spark_dropped, even for an invalid body; nothing is recorded", () => {
    const { engine } = newEngine();
    const spark = engine.captureSpark({ title: "Set aside" }, PROJECTS);
    engine.setSparkStatus(spark.id, { to: "dropped" });
    expect(refusal(() => engine.handOffSpark(spark.id, { form: "markdown" })).code).toBe("spark_dropped");
    expect(refusal(() => engine.handOffSpark(spark.id, { form: "pdf" })).code).toBe("spark_dropped");
    expect(engine.spark(spark.id)).toMatchObject({ status: "dropped", handoffs: [] });
    expect(refusal(() => engine.handOffSpark("sp_000000000000", { form: "markdown" })).code).toBe("spark_not_found");
  });

  test("form and agent are validated: invalid_spark names the field", () => {
    const { engine } = newEngine();
    const spark = engine.captureSpark({ title: "Checked" }, PROJECTS);
    const cases: [unknown, string][] = [
      [null, "form"],
      [{}, "form"],
      [{ form: "pdf" }, "form"],
      [{ form: "agent_command" }, "agent"],
      [{ form: "agent_command", agent: "gemini" }, "agent"],
      [{ form: "markdown", agent: "claude" }, "agent"],
    ];
    for (const [body, field] of cases) {
      const err = refusal(() => engine.handOffSpark(spark.id, body));
      expect([err.code, err.extra.field]).toEqual(["invalid_spark", field]);
    }
    expect(engine.spark(spark.id)).toMatchObject({ status: "captured", handoffs: [] });
    expect(engine.handOffSpark(spark.id, { form: "markdown", agent: null }).handoff.agent).toBeNull();
  });
});

describe("Sparks: spark events (Engine)", () => {
  test("capture, edit, status, Handoff and delete each emit {id, change}; refusals and no-op edits emit nothing", () => {
    const { engine } = newEngine();
    const seen: unknown[] = [];
    engine.subscribe((e) => {
      if (e.type === "spark") seen.push(e);
    });
    const { id } = engine.captureSpark({ title: "Watched" }, PROJECTS);
    engine.editSpark(id, { note: "Edited" }, PROJECTS);
    engine.editSpark(id, { note: "Edited" }, PROJECTS);
    refusal(() => engine.deleteSpark(id));
    refusal(() => engine.setSparkStatus(id, { to: "captured" }));
    engine.setSparkStatus(id, { to: "dropped" });
    refusal(() => engine.editSpark(id, { title: "Refused" }, PROJECTS));
    engine.setSparkStatus(id, { to: "captured" });
    engine.handOffSpark(id, { form: "markdown" });
    refusal(() => engine.handOffSpark(id, { form: "pdf" }));
    engine.setSparkStatus(id, { to: "dropped" });
    refusal(() => engine.handOffSpark(id, { form: "markdown" }));
    engine.deleteSpark(id);
    expect(seen).toEqual([
      { type: "spark", id, change: "captured" },
      { type: "spark", id, change: "edited" },
      { type: "spark", id, change: "status" },
      { type: "spark", id, change: "status" },
      { type: "spark", id, change: "handoff" },
      { type: "spark", id, change: "status" },
      { type: "spark", id, change: "deleted" },
    ]);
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
describe("Sparks: list filters and search (Engine)", () => {
  /** Four Sparks a minute apart: Captured (Hub), Handed off (Naplango), Dropped (no project), Captured (no project, newest). */
  function seeded() {
    const { engine, clock, db } = newEngine();
    const add = (title: string, note: string, project?: string) => {
      const s = engine.captureSpark({ title, note, ...(project ? { project } : {}) }, PROJECTS);
      clock.advance(60);
      return s.id;
    };
    const feed = add("Group Feed Rounds by project", "One section per project", HUB);
    const offline = add("Offline mode for practice tests", "Cache the next 3 tests", NAPLANGO);
    handOff(db, offline, "2026-12-16T09:05:00.000Z");
    const garmin = add("Garmin import", "Pull runs from the watch");
    engine.setSparkStatus(garmin, { to: "dropped" });
    const heatmap = add("Weekly mileage heatmap", "Colour by effort, like the Garmin app");
    return { engine, ids: { feed, offline, garmin, heatmap } };
  }
  const ids = (list: { sparks: { id: string }[] }) => list.sparks.map((s) => s.id);

  test("by default Dropped is hidden, newest captured first; counts and projects cover every Spark", () => {
    const { engine, ids: s } = seeded();
    const list = engine.sparkList();
    expect(ids(list)).toEqual([s.heatmap, s.offline, s.feed]);
    expect(list.counts).toEqual({ captured: 2, handed_off: 1, dropped: 1 });
    expect(list.projects).toEqual([HUB, NAPLANGO, null]);
  });

  test("each filter alone: status (repeatable), project, no project, search", () => {
    const { engine, ids: s } = seeded();
    expect(ids(engine.sparkList({ status: ["dropped"] }))).toEqual([s.garmin]);
    expect(ids(engine.sparkList({ status: ["captured", "dropped"] }))).toEqual([s.heatmap, s.garmin, s.feed]);
    expect(ids(engine.sparkList({ status: [] }))).toEqual([]);
    expect(ids(engine.sparkList({ project: NAPLANGO }))).toEqual([s.offline]);
    expect(ids(engine.sparkList({ project: null }))).toEqual([s.heatmap]);
    expect(ids(engine.sparkList({ q: "offline" }))).toEqual([s.offline]);
  });

  test("filters combine by AND", () => {
    const { engine, ids: s } = seeded();
    const all = ["captured", "handed_off", "dropped"] as const;
    expect(ids(engine.sparkList({ status: [...all], project: null }))).toEqual([s.heatmap, s.garmin]);
    expect(ids(engine.sparkList({ status: [...all], q: "garmin" }))).toEqual([s.heatmap, s.garmin]);
    expect(ids(engine.sparkList({ q: "garmin" }))).toEqual([s.heatmap]);
    expect(ids(engine.sparkList({ status: [...all], project: null, q: "watch" }))).toEqual([s.garmin]);
    expect(ids(engine.sparkList({ project: HUB, q: "garmin" }))).toEqual([]);
  });

  test("search hits the title and the note, marking the words, by prefix", () => {
    const { engine, ids: s } = seeded();
    const title = engine.sparkList({ q: "week" }).sparks;
    expect(title.map((x) => [x.id, x.title_marked, x.snippet])).toEqual([[s.heatmap, "<mark>Weekly</mark> mileage heatmap", undefined]]);
    const note = engine.sparkList({ q: "cache tests" }).sparks;
    expect(note.map((x) => x.id)).toEqual([s.offline]);
    expect(note[0]!.title_marked).toBe("Offline mode for practice <mark>tests</mark>");
    expect(note[0]!.snippet).toBe("<mark>Cache</mark> the next 3 <mark>tests</mark>");
    expect(engine.sparkList().sparks[0]).not.toHaveProperty("title_marked");
  });

  test("FTS syntax in the query is searched as words, never an error", () => {
    const { engine } = newEngine();
    const odd = engine.captureSpark({ title: 'Say "hi" (NEAR) to AND/OR users*', note: "col:umn ^start -minus" }, PROJECTS);
    for (const q of ['"', '"hi', "(NEAR", "AND", "OR", "NOT", "*", "users*", "col:umn", "^start", "-minus", "a)b(", "NEAR(x y)", "  "]) {
      expect(() => engine.sparkList({ q })).not.toThrow();
    }
    expect(engine.sparkList({ q: '"hi"' }).sparks.map((x) => x.id)).toEqual([odd.id]);
    expect(engine.sparkList({ q: "col:umn" }).sparks.map((x) => x.id)).toEqual([odd.id]);
    expect(engine.sparkList({ q: "  " }).sparks.map((x) => x.id)).toEqual([odd.id]);
  });

  test("search keeps in step with edits and delete", () => {
    const { engine, ids: s } = seeded();
    engine.editSpark(s.feed, { note: "Sections, collapsible" }, PROJECTS);
    expect(ids(engine.sparkList({ q: "collapsible" }))).toEqual([s.feed]);
    expect(ids(engine.sparkList({ q: "section" }))).toEqual([s.feed]);
    expect(ids(engine.sparkList({ q: "one" }))).toEqual([]);
    engine.deleteSpark(s.garmin);
    expect(ids(engine.sparkList({ status: ["dropped"], q: "watch" }))).toEqual([]);
  });
});

const dirs: string[] = [];
const previousHome = process.env.HERMES_HUB_HOME;
const aborts: AbortController[] = [];
afterEach(() => {
  for (const abort of aborts.splice(0)) abort.abort();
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
const patch = (url: string, id: string, body: unknown) =>
  fetch(`${url}/cc/sparks/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const post = (url: string, path: string, body: unknown = {}) =>
  fetch(`${url}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** A `/cc/events` subscriber, open once its hello arrived; `take(n)` resolves with the next n `spark` events' data. */
async function sparkEvents(url: string): Promise<{ take: (n: number) => Promise<unknown[]> }> {
  const abort = new AbortController();
  aborts.push(abort);
  const reader = (await fetch(`${url}/cc/events`, { signal: abort.signal })).body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  const events: unknown[] = [];
  async function until(done: () => boolean): Promise<void> {
    while (!done()) {
      const { value, done: ended } = await reader.read();
      if (ended) throw new Error("the event stream ended");
      buffer += value;
      let end: number;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const event = /^event: (.*)$/m.exec(frame)?.[1];
        const data = /^data: (.*)$/m.exec(frame)?.[1];
        if (event === "hello") events.push("hello");
        else if (event === "spark" && data) events.push(JSON.parse(data));
      }
    }
  }
  await until(() => events.includes("hello"));
  events.splice(0);
  return {
    take: async (n) => {
      await until(() => events.length >= n);
      return events.splice(0, n);
    },
  };
}

describe("Sparks: /cc/sparks", () => {
  test("GET takes status (repeated), project (none = no project) and q; bad FTS syntax is a 200", async () => {
    const url = await up();
    const a = await (await capture(url, { title: "Offline mode", note: "Cache tests", project: NAPLANGO })).json();
    const b = await (await capture(url, { title: "Garmin import" })).json();
    await post(url, `/cc/sparks/${b.id}/status`, { to: "dropped" });
    const list = async (qs: string) => {
      const res = await fetch(`${url}/cc/sparks${qs}`);
      expect(res.status).toBe(200);
      return (await res.json()).sparks.map((s: { id: string }) => s.id);
    };
    expect(await list("")).toEqual([a.id]);
    expect(await list("?status=dropped")).toEqual([b.id]);
    expect(await list("?status=captured&status=dropped")).toEqual([b.id, a.id]);
    expect(await list("?status=dropped&status=captured&project=none")).toEqual([b.id]);
    expect(await list(`?project=${encodeURIComponent(NAPLANGO)}`)).toEqual([a.id]);
    expect(await list("?q=cache")).toEqual([a.id]);
    expect(await list(`?q=${encodeURIComponent('"(NEAR AND* col:')}`)).toEqual([]);
    const marked = await (await fetch(`${url}/cc/sparks?q=offline`)).json();
    expect(marked.sparks[0].title_marked).toBe("<mark>Offline</mark> mode");
    expect(marked.counts).toEqual({ captured: 1, handed_off: 0, dropped: 1 });
    expect(marked.projects).toEqual([NAPLANGO, null]);
  });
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

  test("PATCH edits; status moves Drop and Restore; delete only from Dropped; each refusal has its status", async () => {
    const url = await up();
    const spark = await (await capture(url, { title: "Weekly mileage chart" })).json();
    const edited = await patch(url, spark.id, { title: "Weekly mileage heatmap", note: "By week", project: HUB });
    expect(edited.status).toBe(200);
    expect(await edited.json()).toMatchObject({ id: spark.id, title: "Weekly mileage heatmap", note: "By week", project: HUB, status: "captured" });

    const elsewhere = await patch(url, spark.id, { project: "/tmp/elsewhere" });
    expect(elsewhere.status).toBe(400);
    expect((await elsewhere.json()).code).toBe("unknown_project");
    const badTitle = await patch(url, spark.id, { title: "" });
    expect(badTitle.status).toBe(400);
    expect(await badTitle.json()).toMatchObject({ code: "invalid_spark", field: "title" });

    const notDropped = await post(url, `/cc/sparks/${spark.id}/delete`);
    expect(notDropped.status).toBe(409);
    expect((await notDropped.json()).code).toBe("spark_not_dropped");
    const again = await post(url, `/cc/sparks/${spark.id}/status`, { to: "captured" });
    expect(again.status).toBe(409);
    expect((await again.json()).code).toBe("invalid_transition");

    const dropped = await post(url, `/cc/sparks/${spark.id}/status`, { to: "dropped" });
    expect(dropped.status).toBe(200);
    expect((await dropped.json()).status).toBe("dropped");
    const readOnly = await patch(url, spark.id, { note: "Too late" });
    expect(readOnly.status).toBe(409);
    expect((await readOnly.json()).code).toBe("spark_dropped");
    expect((await (await post(url, `/cc/sparks/${spark.id}/status`, { to: "captured" })).json()).status).toBe("captured");
    await post(url, `/cc/sparks/${spark.id}/status`, { to: "dropped" });

    const deleted = await post(url, `/cc/sparks/${spark.id}/delete`);
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ deleted: spark.id });
    expect((await fetch(`${url}/cc/sparks/${spark.id}`)).status).toBe(404);
    for (const res of [await patch(url, spark.id, { title: "x" }), await post(url, `/cc/sparks/${spark.id}/status`, { to: "captured" }), await post(url, `/cc/sparks/${spark.id}/delete`)]) {
      expect(res.status).toBe(404);
      expect((await res.json()).code).toBe("spark_not_found");
    }
  });

  test("POST /cc/sparks/<id>/handoffs records a Handoff and returns it with the markdown; GET returns the history", async () => {
    const url = await up();
    const spark = await (await capture(url, { title: "Offline mode", note: "Cache `$next` tests", project: NAPLANGO })).json();
    const res = await post(url, `/cc/sparks/${spark.id}/handoffs`, { form: "agent_command", agent: "codex" });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.handoff).toMatchObject({ form: "agent_command", agent: "codex", title: "Offline mode", note: "Cache `$next` tests", project: NAPLANGO });
    expect(body.markdown).toBe("# Offline mode\n\nCache `$next` tests\n\nProject: /Users/me/projects/naplango");
    expect(body.spark.status).toBe("handed_off");

    const one = await (await fetch(`${url}/cc/sparks/${spark.id}`)).json();
    expect(one.handoffs).toEqual([body.handoff]);
    const list = await (await fetch(`${url}/cc/sparks`)).json();
    expect(list.sparks[0].last_handoff).toEqual({ at: body.handoff.at, form: "agent_command", agent: "codex" });

    const bad = await post(url, `/cc/sparks/${spark.id}/handoffs`, { form: "agent_command", agent: "gemini" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ code: "invalid_spark", field: "agent" });
    const notJson = await fetch(`${url}/cc/sparks/${spark.id}/handoffs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" });
    expect(notJson.status).toBe(400);
    expect((await notJson.json()).code).toBe("invalid_spark");
    await post(url, `/cc/sparks/${spark.id}/status`, { to: "dropped" });
    const dropped = await post(url, `/cc/sparks/${spark.id}/handoffs`, { form: "markdown" });
    expect(dropped.status).toBe(409);
    expect((await dropped.json()).code).toBe("spark_dropped");
    const missing = await post(url, "/cc/sparks/sp_000000000000/handoffs", { form: "markdown" });
    expect(missing.status).toBe(404);
    expect((await missing.json()).code).toBe("spark_not_found");
  });

  test("GET /cc/projects serves the projects.json roots, read fresh on each request", async () => {
    const url = await up();
    expect((await (await fetch(`${url}/cc/projects`)).json()).projects.map((p: { root: string }) => p.root)).toEqual(PROJECTS);
    writeFileSync(join(process.env.HERMES_HUB_HOME!, "projects.json"), JSON.stringify({ projects: [{ root: HUB, committed: true }] }));
    expect((await (await fetch(`${url}/cc/projects`)).json()).projects).toEqual([{ root: HUB, committed: true }]);
    // An edit checks the file as it is now.
    const spark = await (await capture(url, { title: "Moved project" })).json();
    expect((await (await patch(url, spark.id, { project: NAPLANGO })).json()).code).toBe("unknown_project");
  });

  test("two /cc/events subscribers each see the spark event of a capture, edit, Handoff, status change and delete", async () => {
    const url = await up();
    const [one, two] = [await sparkEvents(url), await sparkEvents(url)];
    const spark = await (await capture(url, { title: "Seen everywhere" })).json();
    await patch(url, spark.id, { note: "Edited" });
    await post(url, `/cc/sparks/${spark.id}/handoffs`, { form: "markdown" });
    await post(url, `/cc/sparks/${spark.id}/status`, { to: "dropped" });
    await post(url, `/cc/sparks/${spark.id}/delete`);
    const expected = ["captured", "edited", "handoff", "status", "deleted"].map((change) => ({ type: "spark", id: spark.id, change }));
    expect(await one.take(5)).toEqual(expected);
    expect(await two.take(5)).toEqual(expected);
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
