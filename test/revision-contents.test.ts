import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import type { Server } from "bun";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate, openDb } from "../src/db/db.ts";
import { DEFAULT_CONFIG } from "../src/config.ts";
import { backupNow, restoreBackup } from "../src/hub/backup.ts";
import { contentsStats } from "../src/hub/contents.ts";
import { Engine, type Clock } from "../src/hub/engine.ts";
import { startServer } from "../src/hub/server.ts";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "hermes-rc-test-"));
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

function freePort(): number {
  using l = Bun.listen({ port: 0, hostname: "127.0.0.1", socket: { data() {} } });
  return l.port;
}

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

async function submitRevision(url: string, token: string, doc: unknown): Promise<Response> {
  return fetch(`${url}/v1/revisions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Hermes-Session": token },
    body: JSON.stringify(doc),
  });
}

/** The latest Revision's first render, from the viewer's read: `/r/<token>/<entry>`. */
async function frameOf(url: string, drId: string): Promise<string> {
  return (await (await fetch(`${url}/cc/design-reviews/${drId}`)).json()).scopes[0].frames[0].src;
}

describe("R3 · Revision Contents: bundles, screenshots, symlinks and caps", () => {
  test("a bundle folder is walked, stored and served, with the root_relative_urls warning", async () => {
    const { url, dir, token } = await up();
    const bundle = join(dir, "site");
    mkdirSync(join(bundle, "assets"), { recursive: true });
    writeFileSync(join(bundle, "index.html"), `<!doctype html><html><head><link rel=stylesheet href="assets/style.css"></head><body><img src="/assets/logo.png"></body></html>`);
    writeFileSync(join(bundle, "assets", "style.css"), `body{background:url(/assets/bg.png)}`);
    writeFileSync(join(bundle, "assets", "logo.png"), "PNG");

    const res = await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: bundle }, review_title: "Site" });
    expect(res.status).toBe(201);
    const submitted = await res.json();
    expect(submitted.warnings).toEqual([{ code: "root_relative_urls", files: ["assets/style.css", "index.html"] }]);

    const feed = (await (await fetch(`${url}/cc/rounds`)).json()).rounds;
    expect(feed[0].revision.source_kind).toBe("bundle");
    expect(feed[0].revision.warnings).toEqual(submitted.warnings);
    const frame = await frameOf(url, submitted.design_review_id);
    expect(frame).toEndWith("index.html");
    const page = await fetch(`${url}${frame}`);
    expect(await page.text()).toContain('<link rel=stylesheet href="assets/style.css">');
    const css = await fetch(`${url}/r/${frame.split("/")[2]}/assets/style.css`);
    expect(css.headers.get("content-type")).toBe("text/css; charset=utf-8");
  });

  test("a bundle without index.html, or a screenshots folder with more than one image, needs pages[] (not supported yet)", async () => {
    const { url, dir, token } = await up();
    const bundle = join(dir, "no-index");
    mkdirSync(bundle);
    writeFileSync(join(bundle, "other.html"), "<html></html>");
    const noIndex = await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: bundle }, review_title: "T" });
    expect(await noIndex.json()).toMatchObject({ code: "invalid_round", errors: [{ pointer: "/pages" }] });

    const shots = join(dir, "shots");
    mkdirSync(shots);
    writeFileSync(join(shots, "a.png"), "A");
    writeFileSync(join(shots, "b.png"), "B");
    const twoShots = await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: shots }, review_title: "T" });
    expect(await twoShots.json()).toMatchObject({ code: "invalid_round", errors: [{ pointer: "/pages" }] });
  });

  test("a single-image source is stored as kind image; a single-screenshot folder needs no pages", async () => {
    const { url, dir, token } = await up();
    writeFileSync(join(dir, "shot.png"), "PNG");
    const image = await (await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: join(dir, "shot.png") }, review_title: "Shot" })).json();
    expect(image.status).toBe("pending");

    const shots = join(dir, "one-shot");
    mkdirSync(shots);
    writeFileSync(join(shots, "only.png"), "ONLY");
    const folder = await (await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: shots }, review_title: "One shot" })).json();
    expect(folder.status).toBe("pending");
    const feed = (await (await fetch(`${url}/cc/rounds`)).json()).rounds;
    expect(feed.map((r: { revision: { source_kind: string } }) => r.revision.source_kind).sort()).toEqual(["image", "screenshots"]);
  });

  test("symlinks: followed inside the folder, refused leaving it or dangling; dot-files and other entries are skipped uncounted", async () => {
    const { url, dir, token } = await up();
    const bundle = join(dir, "bundle");
    const outside = join(dir, "outside.css");
    mkdirSync(bundle);
    writeFileSync(join(bundle, "index.html"), "<html></html>");
    writeFileSync(outside, "body{}");
    symlinkSync(outside, join(bundle, "escape.css")); // leaves the folder
    const escapes = await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: bundle }, review_title: "T" });
    expect(await escapes.json()).toMatchObject({ code: "invalid_round", errors: [{ pointer: "/source/path", message: expect.stringContaining("leaves the folder") }] });
    rmSync(join(bundle, "escape.css"));

    symlinkSync(join(bundle, "missing.css"), join(bundle, "dangling.css")); // dangling
    const dangling = await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: bundle }, review_title: "T" });
    expect(await dangling.json()).toMatchObject({ code: "invalid_round", errors: [{ pointer: "/source/path", message: expect.stringContaining("dangling") }] });
    rmSync(join(bundle, "dangling.css"));

    mkdirSync(join(bundle, "_shared"));
    writeFileSync(join(bundle, "_shared", "font.woff2"), "FONT");
    symlinkSync(join(bundle, "_shared"), join(bundle, "shared")); // a folder symlink, its target inside the bundle: walked like a folder
    mkdirSync(join(bundle, ".git")); // a dot-folder: skipped entirely, not counted
    writeFileSync(join(bundle, ".git", "config"), "secret");
    writeFileSync(join(bundle, ".DS_Store"), "junk");

    const ok = await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: bundle }, review_title: "T" });
    const submitted = await ok.json();
    expect(submitted.status).toBe("pending");
    const frame = await frameOf(url, submitted.design_review_id);
    const font = await fetch(`${url}/r/${frame.split("/")[2]}/shared/font.woff2`);
    expect(await font.text()).toBe("FONT"); // stored under the symlink's own path
    const gitConfig = await fetch(`${url}/r/${frame.split("/")[2]}/.git/config`);
    expect(gitConfig.status).toBe(404); // dot-files are never stored
  });

  test("caps on a bundle: too_large names the relative path and the key it crossed; nothing is kept", async () => {
    const dir = tempDir();
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const engine = new Engine(db, "http://127.0.0.1:4747", undefined, undefined, undefined, join(dir, "contents"));
    const s = engine.sessionFor(engine.upsertSession({ kind: "script", session_key: "k" }).token);
    const bundle = join(dir, "bundle");
    mkdirSync(bundle);
    writeFileSync(join(bundle, "index.html"), "<html></html>");
    writeFileSync(join(bundle, "big.css"), "x".repeat(20));

    engine.setConfig({ ...DEFAULT_CONFIG, limits: { ...DEFAULT_CONFIG.limits, revision_file_bytes: 10 } });
    await expect(engine.submitRevision(s, { schema: "hermes.round/v2", source: { path: bundle }, review_title: "T" }, 100)).rejects.toMatchObject({
      code: "too_large",
      extra: expect.objectContaining({ limit: "revision_file_bytes", path: "big.css" }),
    });

    engine.setConfig({ ...DEFAULT_CONFIG, limits: { ...DEFAULT_CONFIG.limits, revision_files: 1 } });
    await expect(engine.submitRevision(s, { schema: "hermes.round/v2", source: { path: bundle }, review_title: "T" }, 100)).rejects.toMatchObject({
      code: "too_large",
      extra: expect.objectContaining({ limit: "revision_files" }),
    });

    // Nothing from a failed bundle submit became a live Revision.
    expect(engine.feed()).toEqual([]);
  });

  test("dedupe: a file with the same bytes, submitted twice, is stored once on disk", async () => {
    const { url, dir, token } = await up();
    const bundle1 = join(dir, "b1");
    const bundle2 = join(dir, "b2");
    mkdirSync(bundle1);
    mkdirSync(bundle2);
    const shared = "<!doctype html><html></html>";
    writeFileSync(join(bundle1, "index.html"), shared);
    writeFileSync(join(bundle2, "index.html"), shared);
    await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: bundle1 }, review_title: "One" });
    await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: bundle2 }, review_title: "Two" });
    const feed = (await (await fetch(`${url}/cc/rounds`)).json()).rounds;
    const tokens = await Promise.all(feed.map(async (r: { revision: { design_review_id: string } }) => (await frameOf(url, r.revision.design_review_id)).split("/")[2]));
    const files = [await (await fetch(`${url}/r/${tokens[0]}/index.html`)).text(), await (await fetch(`${url}/r/${tokens[1]}/index.html`)).text()];
    expect(files[0]).toBe(files[1]);
    const settings = await (await fetch(`${url}/cc/config`)).json();
    expect(settings.storage.contents_files).toBe(1); // one file on disk, shared by both Revisions
  });

  test("prune eligibility (never the latest, never an Approve), and a backup → prune → restore round trip", async () => {
    const dir = tempDir();
    const dbPath = join(dir, "hub.db");
    const contents = join(dir, "contents");
    const db = openDb(dbPath); // a real on-disk database: backupNow/restoreBackup need a file to VACUUM INTO
    migrate(db);
    let nowMs = Date.now();
    const clock: Clock = { now: () => nowMs };
    const engine = new Engine(db, "http://127.0.0.1:4747", clock, { ...DEFAULT_CONFIG, retention: { contents_days: 1 } }, undefined, contents);
    const s = engine.sessionFor(engine.upsertSession({ kind: "script", session_key: "k" }).token);
    const file = (name: string) => {
      const p = join(dir, name);
      writeFileSync(p, `<html>${name}</html>`);
      return p;
    };

    const rev1 = await engine.submitRevision(s, { schema: "hermes.round/v2", source: { path: file("one.html") }, review_title: "T" }, 100);
    engine.sendRevision(rev1.round_id, { overall: { verdict: null } });
    const rev2 = await engine.submitRevision(s, { schema: "hermes.round/v2", source: { path: file("two.html") }, design_review_id: rev1.design_review_id, changed: [] }, 100);
    engine.sendRevision(rev2.round_id, { overall: { verdict: "approve" } }); // Rev 2 got an Approve: never pruned
    const rev3 = await engine.submitRevision(s, { schema: "hermes.round/v2", source: { path: file("three.html") }, design_review_id: rev1.design_review_id, changed: [] }, 100);
    engine.sendRevision(rev3.round_id, { overall: { verdict: null } }); // Rev 3 is the latest: never pruned

    expect(engine.prune()).toEqual({ revisions_pruned: 0, bytes_unlinked: 0 }); // not old enough yet
    nowMs += 2 * 86_400_000; // 2 days later: Rev 1 is now prunable

    // A backup taken before pruning hard-links Rev 1's bytes, so they survive the sweep below.
    const backupDir = join(dir, "backup");
    backupNow(db, backupDir, contents);

    const result = engine.prune();
    expect(result.revisions_pruned).toBe(1); // only Rev 1: not the latest, no Approve
    expect(result.bytes_unlinked).toBeGreaterThan(0);
    expect(db.query<{ pruned_at: string | null }, [string]>("SELECT pruned_at FROM revisions WHERE round_id = ?").get(rev1.round_id)!.pruned_at).not.toBeNull();
    expect(engine.storage().contents_files).toBe(2); // one.html's bytes are gone from the live folder

    db.close();
    const aside = restoreBackup(openDb, dbPath, contents, backupDir);
    expect(existsSync(aside)).toBe(true);
    expect(contentsStats(contents).files).toBe(3); // the backup's hard link kept one.html's bytes alive through the restore
  });
});
