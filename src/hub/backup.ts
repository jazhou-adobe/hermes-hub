import type { Database } from "bun:sqlite";
import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * A backup is a folder: `hub.db` (`VACUUM INTO`, a consistent point-in-time copy independent of WAL
 * state) plus `contents/sha256/…` hard-linked from the live Contents, so Contents cost no extra disk
 * (revision-contents spec §6). `destDir` must not already exist: callers pick a fresh name per backup.
 */
export function backupNow(db: Database, destDir: string, contentsDir: string): void {
  mkdirSync(destDir, { recursive: true });
  db.query("VACUUM INTO ?").run(join(destDir, "hub.db"));
  linkOrCopyContents(contentsDir, join(destDir, "contents"));
}

/** Hard-links every stored file into `destContents/sha256/…`; copies instead on a different volume. */
function linkOrCopyContents(srcContents: string, destContents: string): void {
  const srcSha = join(srcContents, "sha256");
  if (!existsSync(srcSha)) return;
  for (const ab of readdirSync(srcSha)) {
    const srcDir = join(srcSha, ab);
    if (!statSync(srcDir).isDirectory()) continue;
    const destDir = join(destContents, "sha256", ab);
    mkdirSync(destDir, { recursive: true });
    for (const hash of readdirSync(srcDir)) {
      const destFile = join(destDir, hash);
      if (existsSync(destFile)) continue;
      try {
        linkSync(join(srcDir, hash), destFile);
      } catch {
        copyFileSync(join(srcDir, hash), destFile); // EXDEV (another volume) or anything else: fall back to a copy
      }
    }
  }
}

/** `backups/hub-YYYY-MM-DD/`: the daily automatic backup, one per calendar day (UTC). */
export function dailyBackupPath(backupsDir: string, date = new Date()): string {
  return join(backupsDir, `hub-${date.toISOString().slice(0, 10)}`);
}

/** The default destination for `hermes-hub backup` without a path given. */
export function manualBackupPath(backupsDir: string, date = new Date()): string {
  return join(backupsDir, `hub-manual-${date.toISOString().replace(/[:.]/g, "-")}`);
}

/** Taken automatically before `hermes-hub migrate` applies anything. */
export function migrationBackupPath(backupsDir: string, date = new Date()): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return join(backupsDir, `hub-pre-migrate-${date.toISOString().replace(/[:.]/g, "-")}-${rand}`);
}

const DAILY_NAME = /^hub-\d{4}-\d{2}-\d{2}$/;

/** Deletes the oldest daily backup folders beyond `keep` (names sort lexicographically by date). */
export function pruneDailyBackups(backupsDir: string, keep: number): void {
  let entries: string[];
  try {
    entries = readdirSync(backupsDir);
  } catch {
    return; // nothing backed up yet
  }
  const daily = entries.filter((f) => DAILY_NAME.test(f)).sort();
  const excess = daily.length - keep;
  for (let i = 0; i < excess; i++) rmSync(join(backupsDir, daily[i]!), { recursive: true, force: true });
}

/** Creates today's daily backup if it doesn't exist yet, then prunes. Safe to call repeatedly; returns whether it created one. */
export function ensureDailyBackup(backupsDir: string, db: Database, contentsDir: string, keep: number): boolean {
  const path = dailyBackupPath(backupsDir);
  const created = !existsSync(path);
  if (created) backupNow(db, path, contentsDir);
  pruneDailyBackups(backupsDir, keep);
  return created;
}

/** Removes `dir` entirely, hard-linking (or copying, cross-volume) every file back from `from`. */
function replaceWithLinks(dir: string, from: string): void {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  linkOrCopyContents(from, dir);
}

/**
 * Stops the Hub standalone (caller confirms no Hub is running first): switches the current database
 * off WAL (flushing it into the main file, so the aside copy below is self-contained), sets aside the
 * current `hub.db` and `contents/` as a backup folder, then restores `backupPath`'s `hub.db` and
 * `contents/` in their place. `backupPath` may be a backup folder, or a legacy single `hub-YYYY-MM-DD.db`
 * file (restored as the database alone, with an empty `contents/`). Returns the aside folder's path.
 */
export function restoreBackup(openDb: (path: string) => Database, dbPath: string, contentsDir: string, backupPath: string): string {
  // bun:sqlite defers a closed connection's native handle to GC; force it so a connection the
  // caller just closed in this same process never makes the reopen below see it as still busy.
  Bun.gc(true);
  if (existsSync(dbPath)) {
    const db = openDb(dbPath);
    db.exec("PRAGMA journal_mode = DELETE;");
    db.close();
  }
  const aside = `${dbPath}.before-restore-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  mkdirSync(aside, { recursive: true });
  if (existsSync(dbPath)) copyFileSync(dbPath, join(aside, "hub.db"));
  linkOrCopyContents(contentsDir, join(aside, "contents"));
  for (const ext of ["-wal", "-shm"]) {
    const sidecar = `${dbPath}${ext}`;
    if (existsSync(sidecar)) rmSync(sidecar, { force: true });
  }

  if (statSync(backupPath).isDirectory()) {
    copyFileSync(join(backupPath, "hub.db"), dbPath);
    replaceWithLinks(contentsDir, join(backupPath, "contents"));
  } else {
    copyFileSync(backupPath, dbPath); // a legacy single-file backup: the database alone
    rmSync(contentsDir, { recursive: true, force: true });
    mkdirSync(contentsDir, { recursive: true });
  }
  return aside;
}
