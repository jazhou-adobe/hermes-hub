/**
 * Revision Contents (revision-contents spec): reading the path an Agent names, storing each file by
 * its SHA-256 under `contents/sha256/<ab>/<hash>`, and serving stored HTML with the Storage shim.
 *
 * `{path}` sources: a single `.html`/`.htm` file, a single image, a bundle folder (holds at least one
 * `.html`/`.htm` file) or a screenshots folder (holds none). Dev-server `{url}` sources store nothing:
 * the Hub probes them at submit and the Preview proxy (`preview.ts`) frames them.
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, isAbsolute, join, sep } from "node:path";
import type { HubLimits } from "../config.ts";
import { HubError } from "../errors.ts";
import type { RevisionWarning } from "../schema/types.ts";

export interface StoredFile {
  /** Relative to the source, `/`-separated, NFC. A single-file source has its own name. */
  path: string;
  sha256: string;
  bytes: number;
  content_type: string;
  /** An image's pixel width read from its header (PNG, JPEG, GIF, WebP); null for anything else (design-review-viewer spec: Screenshots). */
  width: number | null;
}

export interface Ingested {
  kind: "file" | "image" | "bundle" | "screenshots" | "dev_server";
  /** The absolute path the Hub read (the named path's real path), or a dev server's URL. */
  source: string;
  files: StoredFile[];
  total_bytes: number;
  warnings: RevisionWarning[];
}

const HTML = new Set([".html", ".htm"]);
const IMAGE = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".svg"]);

/** `content_type` from the extension at ingest; the Hub never sniffs (revision-contents spec §3). */
const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};

export function contentTypeFor(path: string): string {
  return CONTENT_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
}

/** How long the submit-time probe waits for any HTTP response (revision-contents spec §1). */
export const DEV_SERVER_PROBE_MS = 5_000;

/** A Dev-server source: any HTTP response within 5 s accepts it; nothing is stored. */
export async function probeDevServer(url: string): Promise<Ingested> {
  try {
    const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(DEV_SERVER_PROBE_MS) });
    await res.body?.cancel();
  } catch {
    throw new HubError("source_unreachable", `the dev server at ${url} does not answer`, { pointer: "/source/url", source: url });
  }
  return { kind: "dev_server", source: url, files: [], total_bytes: 0, warnings: [] };
}

/** A file found while walking a folder, not yet read (revision-contents spec §1–2). */
interface WalkedFile {
  /** Relative to the folder, `/`-separated, NFC. */
  relPath: string;
  /** The real path the Hub will read (resolved through any symlink). */
  abs: string;
  size: number;
}

/**
 * Walks a folder depth-first, in name order: follows symlinks that stay inside `root`, skips
 * dot-files and other entry types, and enforces the caps on sizes alone (nothing is read yet).
 */
function walkFolder(root: string, limits: HubLimits): WalkedFile[] {
  const files: WalkedFile[] = [];
  let totalBytes = 0;
  const count = (relPath: string, abs: string, size: number): void => {
    if (size > limits.revision_file_bytes) {
      throw new HubError("too_large", `${relPath} is over ${limits.revision_file_bytes} bytes`, { limit: "revision_file_bytes", pointer: "/source/path", path: relPath });
    }
    if (files.length + 1 > limits.revision_files) {
      throw new HubError("too_large", `more than ${limits.revision_files} files`, { limit: "revision_files", pointer: "/source/path", path: relPath });
    }
    totalBytes += size;
    if (totalBytes > limits.revision_bytes) {
      throw new HubError("too_large", `the Revision is over ${limits.revision_bytes} bytes`, { limit: "revision_bytes", pointer: "/source/path", path: relPath });
    }
    files.push({ relPath, abs, size });
  };
  const visit = (dirAbs: string, dirRel: string): void => {
    let entries;
    try {
      entries = readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      throw new HubError("source_unreachable", `cannot read ${dirAbs}`, { pointer: "/source/path", source: dirAbs });
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue; // dot-files, and everything under them, are skipped
      const abs = join(dirAbs, entry.name);
      const rel = (dirRel ? `${dirRel}/${entry.name}` : entry.name).normalize("NFC");
      const lst = lstatSync(abs);
      if (lst.isSymbolicLink()) {
        let real: string;
        try {
          real = realpathSync(abs);
        } catch {
          throw new HubError("invalid_round", "the Revision failed the Hub's checks", {
            errors: [{ pointer: "/source/path", message: `dangling symlink or cycle: ${rel}` }],
          });
        }
        if (real !== root && !real.startsWith(root + sep)) {
          throw new HubError("invalid_round", "the Revision failed the Hub's checks", {
            errors: [{ pointer: "/source/path", message: `symlink leaves the folder: ${rel}` }],
          });
        }
        const target = statSync(real);
        if (target.isDirectory()) visit(real, rel);
        else if (target.isFile()) count(rel, real, target.size);
        // other entry types behind a symlink are skipped, like dot-files
      } else if (lst.isDirectory()) {
        visit(abs, rel);
      } else if (lst.isFile()) {
        count(rel, abs, lst.size);
      } // sockets, FIFOs and devices are skipped
    }
  };
  visit(root, "");
  return files;
}

const ROOT_RELATIVE = /(?:\b(?:src|href|action)\s*=\s*["'])\/(?!\/)|url\(\s*["']?\/(?!\/)/i;

/** The `root_relative_urls` warning (revision-contents spec §1): scans stored HTML and CSS text. */
function rootRelativeWarning(files: WalkedFile[]): RevisionWarning[] {
  const hit = files.filter((f) => /\.(html?|css)$/i.test(f.relPath) && ROOT_RELATIVE.test(readFileSync(f.abs, "utf8"))).map((f) => f.relPath);
  return hit.length ? [{ code: "root_relative_urls", files: hit }] : [];
}

/** Reads the source of a Revision document and stores its files. Nothing is kept if it fails. */
export function ingest(source: { path: string }, limits: HubLimits, contents: string): Ingested {
  if (!isAbsolute(source.path)) {
    throw new HubError("invalid_round", "the Revision failed the Hub's checks", {
      errors: [{ pointer: "/source/path", message: "must be an absolute path" }],
    });
  }
  let real: string;
  let st: ReturnType<typeof statSync>;
  try {
    real = realpathSync(source.path);
    st = statSync(real);
  } catch {
    throw new HubError("source_unreachable", `cannot read ${source.path}`, { pointer: "/source/path", source: source.path });
  }

  if (st.isFile()) {
    const ext = extname(real).toLowerCase();
    const kind = HTML.has(ext) ? "file" : IMAGE.has(ext) ? "image" : null;
    if (!kind) throw new HubError("unsupported_source", `${basename(real)} is neither HTML nor an image`, { pointer: "/source/path", reason: "file_type" });
    const name = basename(real).normalize("NFC");
    if (st.size > limits.revision_file_bytes) {
      throw new HubError("too_large", `${name} is over ${limits.revision_file_bytes} bytes`, { limit: "revision_file_bytes", pointer: "/source/path", path: name });
    }
    if (st.size > limits.revision_bytes) {
      throw new HubError("too_large", `the Revision is over ${limits.revision_bytes} bytes`, { limit: "revision_bytes", pointer: "/source/path", path: name });
    }
    const bytes = readBytes(real, source.path);
    const file = store(bytes, contents);
    return { kind, source: real, files: [{ path: name, ...file, content_type: contentTypeFor(name), width: imageWidth(bytes, ext) }], total_bytes: file.bytes, warnings: [] };
  }

  // A folder: a bundle (at least one .html/.htm file) or screenshots (none).
  const walked = walkFolder(real, limits);
  if (walked.length === 0) {
    throw new HubError("invalid_round", "the Revision failed the Hub's checks", { errors: [{ pointer: "/source/path", message: "the folder has no files" }] });
  }
  const hasHtml = walked.some((f) => HTML.has(extname(f.relPath).toLowerCase()));
  const warnings = rootRelativeWarning(walked);
  const files: StoredFile[] = [];
  let total_bytes = 0;
  for (const f of walked) {
    const bytes = readBytes(f.abs, source.path);
    const stored = store(bytes, contents);
    total_bytes += stored.bytes;
    files.push({ path: f.relPath, ...stored, content_type: contentTypeFor(f.relPath), width: imageWidth(bytes, extname(f.relPath).toLowerCase()) });
  }
  return { kind: hasHtml ? "bundle" : "screenshots", source: real, files, total_bytes, warnings };
}

function readBytes(abs: string, named: string): Uint8Array {
  try {
    return readFileSync(abs);
  } catch {
    throw new HubError("source_unreachable", `cannot read ${named}`, { pointer: "/source/path", source: named });
  }
}

/** The pixel width in an image's header, or null when it is not a PNG, JPEG, GIF or WebP or the header is unreadable. */
export function imageWidth(b: Uint8Array, ext: string): number | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const has = (n: number) => b.byteLength >= n;
  if (ext === ".png") return has(24) && v.getUint32(0) === 0x89504e47 ? v.getUint32(16) : null;
  if (ext === ".gif") return has(10) && v.getUint32(0) === 0x47494638 ? v.getUint16(6, true) : null;
  if (ext === ".webp") {
    if (!has(30) || v.getUint32(0) !== 0x52494646 || v.getUint32(8) !== 0x57454250) return null;
    const chunk = String.fromCharCode(b[12]!, b[13]!, b[14]!, b[15]!);
    if (chunk === "VP8 ") return v.getUint16(26, true) & 0x3fff;
    if (chunk === "VP8L") return 1 + (v.getUint16(21, true) & 0x3fff);
    if (chunk === "VP8X") return 1 + (b[24]! | (b[25]! << 8) | (b[26]! << 16));
    return null;
  }
  if (ext === ".jpg" || ext === ".jpeg") {
    if (!has(4) || v.getUint16(0) !== 0xffd8) return null;
    let i = 2;
    while (i + 9 < b.byteLength) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1]!;
      if (marker === 0xff) {
        i++; // fill byte
        continue;
      }
      // SOF0–SOF15, except DHT (C4), JPG (C8) and DAC (CC): height at +5, width at +7.
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return v.getUint16(i + 7);
      i += 2 + v.getUint16(i + 2);
    }
    return null;
  }
  return null;
}

/** Writes `bytes` to `contents/tmp/<random>`, then renames it to its hash (or drops it if that exists). */
function store(bytes: Uint8Array, contents: string): { sha256: string; bytes: number } {
  const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  const dest = contentPath(contents, sha256);
  if (!existsSync(dest)) {
    const tmpDir = join(contents, "tmp");
    mkdirSync(tmpDir, { recursive: true });
    mkdirSync(join(contents, "sha256", sha256.slice(0, 2)), { recursive: true });
    const tmp = join(tmpDir, crypto.randomUUID());
    try {
      writeFileSync(tmp, bytes);
      renameSync(tmp, dest);
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
  }
  return { sha256, bytes: bytes.byteLength };
}

export function contentPath(contents: string, sha256: string): string {
  return join(contents, "sha256", sha256.slice(0, 2), sha256);
}

/**
 * Pruning (revision-contents spec §5): unlinks every file in `contents/sha256/` whose hash is not in
 * `liveHashes` (every unpruned Revision's manifest), and empties `contents/tmp/`. Returns the bytes freed.
 */
export function sweepOrphans(contents: string, liveHashes: ReadonlySet<string>): number {
  let freed = 0;
  const shaRoot = join(contents, "sha256");
  if (existsSync(shaRoot)) {
    for (const ab of readdirSync(shaRoot)) {
      const dir = join(shaRoot, ab);
      if (!statSync(dir).isDirectory()) continue;
      for (const hash of readdirSync(dir)) {
        if (liveHashes.has(hash)) continue;
        const file = join(dir, hash);
        freed += statSync(file).size;
        rmSync(file, { force: true });
      }
    }
  }
  rmSync(join(contents, "tmp"), { recursive: true, force: true });
  return freed;
}

/** Settings → Storage (revision-contents spec §8): the size and file count of the unique files in `contents/sha256/`. */
export function contentsStats(contents: string): { bytes: number; files: number } {
  let bytes = 0;
  let files = 0;
  const shaRoot = join(contents, "sha256");
  if (existsSync(shaRoot)) {
    for (const ab of readdirSync(shaRoot)) {
      const dir = join(shaRoot, ab);
      if (!statSync(dir).isDirectory()) continue;
      for (const hash of readdirSync(dir)) {
        bytes += statSync(join(dir, hash)).size;
        files++;
      }
    }
  }
  return { bytes, files };
}

/**
 * The Storage shim (revision-contents spec §4): in-memory `localStorage` and `sessionStorage` for the
 * opaque frame, where the real ones throw. It keeps nothing between loads.
 */
export const STORAGE_SHIM = `<script>(()=>{const mk=()=>{const m=new Map();return Object.freeze({get length(){return m.size},key:(i)=>[...m.keys()][i]??null,getItem:(k)=>m.has(String(k))?m.get(String(k)):null,setItem:(k,v)=>{m.set(String(k),String(v))},removeItem:(k)=>{m.delete(String(k))},clear:()=>{m.clear()}})};for(const n of["localStorage","sessionStorage"]){try{Object.defineProperty(window,n,{value:mk(),configurable:true})}catch{}}})();</script>`;

const HEAD_OPEN = /<head(\s[^>]*)?>/i;

/** Inserts the shim right after the `<head …>` open tag, or before the first byte when there is none. */
export function withStorageShim(html: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  // Decoding as latin1 keeps a byte-for-byte mapping, so the insert never re-encodes the design.
  const text = Buffer.from(html).toString("latin1");
  const m = HEAD_OPEN.exec(text);
  const at = m ? m.index + m[0].length : 0;
  const shim = Buffer.from(STORAGE_SHIM, "latin1");
  return Buffer.concat([html.subarray(0, at), shim, html.subarray(at)]);
}
