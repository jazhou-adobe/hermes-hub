/**
 * Revision Contents (revision-contents spec): reading the path an Agent names, storing each file by
 * its SHA-256 under `contents/sha256/<ab>/<hash>`, and serving stored HTML with the Storage shim.
 *
 * R1 reads a single `.html`/`.htm` file. Bundles, screenshots, single images and Dev-server sources
 * arrive with later slices and are refused as not supported yet.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, isAbsolute, join } from "node:path";
import type { HubLimits } from "../config.ts";
import { HubError } from "../errors.ts";

export interface StoredFile {
  /** Relative to the source, `/`-separated, NFC. A single-file source has its own name. */
  path: string;
  sha256: string;
  bytes: number;
  content_type: string;
}

export interface Ingested {
  kind: "file";
  /** The absolute path the Hub read (the named path's real path). */
  source: string;
  files: StoredFile[];
  total_bytes: number;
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

function notYet(what: string): HubError {
  return new HubError("invalid_round", "the Revision failed the Hub's checks", {
    errors: [{ pointer: "/source", message: `${what} are not supported yet` }],
  });
}

/** Reads the source of a Revision document and stores its files. Nothing is kept if it fails. */
export function ingest(source: { path: string } | { url: string }, limits: HubLimits, contents: string): Ingested {
  if ("url" in source) throw notYet("Dev-server sources");
  if (!isAbsolute(source.path)) {
    throw new HubError("invalid_round", "the Revision failed the Hub's checks", {
      errors: [{ pointer: "/source/path", message: "must be an absolute path" }],
    });
  }
  let real: string;
  let size: number;
  let isFile: boolean;
  try {
    real = realpathSync(source.path);
    const st = statSync(real);
    size = st.size;
    isFile = st.isFile();
  } catch {
    throw new HubError("source_unreachable", `cannot read ${source.path}`, { pointer: "/source/path", source: source.path });
  }
  if (!isFile) throw notYet("folder sources (bundles and screenshots)");
  const ext = extname(real).toLowerCase();
  if (IMAGE.has(ext)) throw notYet("single-image sources");
  if (!HTML.has(ext)) {
    throw new HubError("unsupported_source", `${basename(real)} is neither HTML nor an image`, { pointer: "/source/path", reason: "file_type" });
  }
  if (size > limits.revision_file_bytes || size > limits.revision_bytes) {
    const limit = size > limits.revision_file_bytes ? "revision_file_bytes" : "revision_bytes";
    throw new HubError("too_large", `${basename(real)} is over ${limits[limit]} bytes`, { limit, pointer: "/source/path", path: basename(real) });
  }
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(real);
  } catch {
    throw new HubError("source_unreachable", `cannot read ${source.path}`, { pointer: "/source/path", source: source.path });
  }
  const name = basename(real).normalize("NFC");
  const file = store(bytes, contents);
  return { kind: "file", source: real, files: [{ path: name, ...file, content_type: contentTypeFor(name) }], total_bytes: file.bytes };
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
