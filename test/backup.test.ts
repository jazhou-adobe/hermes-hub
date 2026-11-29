import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate, openDb } from "../src/db/db.ts";
import { backupNow, dailyBackupPath, ensureDailyBackup, manualBackupPath, pruneDailyBackups, restoreBackup } from "../src/hub/backup.ts";

function tmpDir(): string {
  return mkdtempSync(join(tmpdir(), "hermes-backup-test-"));
}

/** A `contents/sha256/<ab>/<hash>` tree with one file, for the hard-link tests below. */
function oneContentFile(contentsDir: string, text = "hello"): string {
  const sha256 = new Bun.CryptoHasher("sha256").update(text).digest("hex");
  const dir = join(contentsDir, "sha256", sha256.slice(0, 2));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, sha256), text);
  return sha256;
}

describe("backup", () => {
  test("backupNow: VACUUM INTO a fresh hub.db, hard-linking Contents alongside it; refuses to overwrite an existing folder", () => {
    const dir = tmpDir();
    try {
      const db = new Database(":memory:", { strict: true });
      migrate(db);
      const contents = join(dir, "contents");
      const sha256 = oneContentFile(contents);
      const dest = join(dir, "snap");
      backupNow(db, dest, contents);
      expect(existsSync(join(dest, "hub.db"))).toBe(true);
      const copy = new Database(join(dest, "hub.db"), { readonly: true });
      expect(copy.query("SELECT 1 AS one").get()).toEqual({ one: 1 });
      copy.close();

      const linked = join(dest, "contents", "sha256", sha256.slice(0, 2), sha256);
      expect(readFileSync(linked, "utf8")).toBe("hello");
      // Hard-linked, not copied: the same inode, so Contents cost no extra disk.
      expect(lstatSync(linked).ino).toBe(lstatSync(join(contents, "sha256", sha256.slice(0, 2), sha256)).ino);

      expect(() => backupNow(db, dest, contents)).toThrow(); // VACUUM INTO refuses an existing file
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("ensureDailyBackup: creates today's backup once, is a no-op on a second call", () => {
    const dir = tmpDir();
    try {
      const db = new Database(":memory:", { strict: true });
      migrate(db);
      const contents = join(dir, "contents");
      expect(ensureDailyBackup(dir, db, contents, 7)).toBe(true);
      const path = dailyBackupPath(dir);
      expect(existsSync(join(path, "hub.db"))).toBe(true);
      const mtime1 = Bun.file(join(path, "hub.db")).lastModified;
      expect(ensureDailyBackup(dir, db, contents, 7)).toBe(false); // a second call on the same day must not re-create it
      expect(Bun.file(join(path, "hub.db")).lastModified).toBe(mtime1);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("pruneDailyBackups: keeps only the newest `keep` folders, by name date", () => {
    const dir = tmpDir();
    try {
      for (const date of ["2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13"]) {
        mkdirSync(join(dir, `hub-${date}`), { recursive: true });
      }
      mkdirSync(join(dir, "hub-manual-2026-11-12T00-00-00-000Z"), { recursive: true }); // never pruned here
      pruneDailyBackups(dir, 2);
      const remaining = readdirSync(dir).sort();
      expect(remaining).toEqual(["hub-2026-11-12", "hub-2026-11-13", "hub-manual-2026-11-12T00-00-00-000Z"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("manualBackupPath and dailyBackupPath land under the given backups dir", () => {
    const dir = tmpDir();
    try {
      expect(manualBackupPath(dir).startsWith(dir)).toBe(true);
      expect(dailyBackupPath(dir)).toBe(join(dir, `hub-${new Date().toISOString().slice(0, 10)}`));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("restoreBackup: round-trips the database and Contents, keeping a copy of the pre-restore state aside", () => {
    const dir = tmpDir();
    const previousHome = process.env.HERMES_HUB_HOME;
    try {
      process.env.HERMES_HUB_HOME = dir; // migrate() backs up into the data folder: keep it in the temp dir
      const dbPath = join(dir, "hub.db");
      const contents = join(dir, "contents");
      let db = openDb(dbPath);
      migrate(db);
      db.query("INSERT INTO sessions (id, token, kind, session_key, created_at, last_seen) VALUES ('s_one', 't1', 'test', 'k1', '2026-01-01', '2026-01-01')").run();
      const oldHash = oneContentFile(contents, "before backup");
      const backupDest = join(dir, "backup");
      backupNow(db, backupDest, contents);
      db.query("INSERT INTO sessions (id, token, kind, session_key, created_at, last_seen) VALUES ('s_two', 't2', 'test', 'k2', '2026-01-01', '2026-01-01')").run();
      const newHash = oneContentFile(contents, "after backup"); // not in the backup
      db.close();

      const aside = restoreBackup(openDb, dbPath, contents, backupDest);
      expect(existsSync(join(aside, "hub.db"))).toBe(true);

      db = openDb(dbPath);
      const ids = db.query<{ id: string }, []>("SELECT id FROM sessions ORDER BY id").all().map((r) => r.id);
      expect(ids).toEqual(["s_one"]); // s_two, added after the backup, is gone
      db.close();
      expect(existsSync(join(contents, "sha256", oldHash.slice(0, 2), oldHash))).toBe(true);
      expect(existsSync(join(contents, "sha256", newHash.slice(0, 2), newHash))).toBe(false); // restored Contents replace the live folder

      const asideDb = new Database(join(aside, "hub.db"), { readonly: true });
      const asideIds = asideDb.query<{ id: string }, []>("SELECT id FROM sessions ORDER BY id").all().map((r) => r.id);
      expect(asideIds).toEqual(["s_one", "s_two"]); // the pre-restore state is preserved
      asideDb.close();
      expect(existsSync(join(aside, "contents", "sha256", newHash.slice(0, 2), newHash))).toBe(true); // including the pre-restore Contents
    } finally {
      if (previousHome === undefined) delete process.env.HERMES_HUB_HOME;
      else process.env.HERMES_HUB_HOME = previousHome;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("restoreBackup: a legacy single-file hub-YYYY-MM-DD.db backup restores the database alone, with an empty contents/", () => {
    const dir = tmpDir();
    try {
      const dbPath = join(dir, "hub.db");
      const contents = join(dir, "contents");
      const db = openDb(dbPath);
      migrate(db);
      db.close();
      oneContentFile(contents, "stays until restore replaces it");
      const legacy = join(dir, "hub-2026-01-01.db");
      const vacuum = openDb(dbPath);
      vacuum.query("VACUUM INTO ?").run(legacy);
      vacuum.close();

      restoreBackup(openDb, dbPath, contents, legacy);
      expect(existsSync(contents)).toBe(true);
      expect(readdirSync(contents)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("migrate() takes a backup before applying, for a real (non-in-memory) database only", () => {
    const dir = tmpDir();
    const home = mkdtempSync(join(tmpdir(), "hermes-home-test-"));
    const previousHome = process.env.HERMES_HUB_HOME;
    try {
      process.env.HERMES_HUB_HOME = home;
      const dbPath = join(dir, "hub.db");
      const db = openDb(dbPath);
      migrate(db);
      db.close();
      const backups = join(home, "backups");
      const files = existsSync(backups) ? readdirSync(backups) : [];
      expect(files.some((f) => f.startsWith("hub-pre-migrate-"))).toBe(true);

      // an in-memory database (as the test suite's own fixtures use) never backs up.
      const mem = new Database(":memory:", { strict: true });
      migrate(mem);
      mem.close();
      const filesAfter = existsSync(backups) ? readdirSync(backups) : [];
      expect(filesAfter.length).toBe(files.length);
    } finally {
      if (previousHome === undefined) delete process.env.HERMES_HUB_HOME;
      else process.env.HERMES_HUB_HOME = previousHome;
      rmSync(dir, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });
});
