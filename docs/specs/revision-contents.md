# Revision Contents: ingest, storage, serving and the preview proxy (v1)

Status: **confirmed by the Human on 2026-11-29**. Tickets: [How do Revision contents reach the Hub and get stored, capped and pruned?](https://github.com/jazhou-adobe/hermes-hub/issues/51), built on [How can the Command Center run a Revision's HTML isolated from the Hub?](https://github.com/jazhou-adobe/hermes-hub/issues/47) and [How can the Command Center show a live dev server?](https://github.com/jazhou-adobe/hermes-hub/issues/49), with the injection and popup decisions of [How should the Command Center Design Review viewer look and behave?](https://github.com/jazhou-adobe/hermes-hub/issues/54). ADRs: [0002](../adr/0002-revision-contents-content-addressed.md) (content-addressed Contents, hard-linked backups) and [0005](../adr/0005-design-theme-and-frame-injection.md) (theme and frame injection). Terms follow `GLOSSARY.md`.

- **Builds on:** the [Design Review](design-review.md) spec (the Revision document, `source`, `pages[]`), [security](security.md), [operations](hub-operations.md) and [transports](transports.md).
- **Scope:** what happens to a Revision's `source` from submit until its Contents are pruned: reading, storing, capping, serving, proxying dev servers, backups. The viewer itself is in the [viewer](design-review-viewer.md) spec.

**The Hub copies what the Agent names, keeps it by hash, and serves it from a sandbox; a Dev-server source is never copied, only proxied.**

## 1. Sources

A Revision document's `source` is either `{path}` or `{url}` ([Design Review](design-review.md)).

| Source | What the Hub does at submit | Served as |
|---|---|---|
| `{path}` to one `.html`/`.htm` file | Reads and stores the one file | Stored Contents under `/r/<token>/` |
| `{path}` to one image (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.avif`, `.svg`) | Reads and stores the one file | Stored Contents under `/r/<token>/`, shown as `<img>` |
| `{path}` to a folder holding at least one `.html`/`.htm` file (a bundle) | Walks the folder and stores every file | Stored Contents under `/r/<token>/` |
| `{path}` to a folder holding no `.html`/`.htm` file (screenshots) | Walks the folder and stores every file | Stored Contents under `/r/<token>/`, shown as `<img>` |
| `{url}` `http://localhost\|127.0.0.1\|[::1]:<port>/…` (Dev-server source) | Probes the URL; stores nothing | The Preview proxy (§7) |
| `{url}` with any other host, or `https:` | Refuses: `unsupported_source` | — |
| `{path}` to a single file that is neither HTML nor an image | Refuses: `unsupported_source` | — |

### Reading a path

- **The Hub reads the path itself, as the Human's OS user, on every door:** the CLI, `POST /v1/revisions`, the MCP shim and the Hub's `/mcp`. Nothing is uploaded. The CLI resolves a relative positional path against its cwd and sends it absolute; MCP and HTTP refuse a relative path with `invalid_round` (no cwd).
- **A copy, taken once.** At submit the Hub copies every file into its own storage (§3), hashing the bytes as it copies them. Later edits to the Agent's files never change the Revision. The submit returns only after the copy is complete; if anything fails, no Revision is created and nothing is kept.
- **Missing or unreadable** (no such path, permission denied, a read error mid-copy): `source_unreachable` with `pointer: "/source/path"` and `source`.
- **The named path itself** is resolved to its real path first, so naming a symlink to a file or folder works.

### Symlinks and dot-files (folders)

- **Symlinks are followed only while their target stays inside the named folder** (compared by real path). A file symlink inside is stored under the link's own path. A folder symlink inside is walked like a folder.
- **A symlink whose target leaves the named folder,** a dangling symlink, or a symlink cycle fails the whole submit with `invalid_round`, `errors[]` naming the path relative to the folder (for example `{pointer: "/source/path", message: "symlink leaves the folder: assets/logo.svg"}`).
- **Entries whose name starts with `.`** (`.git`, `.DS_Store`, `.env`) are skipped, with everything under them. Skipped entries are not stored and not counted against the caps.
- **Other entry types** (sockets, FIFOs, devices) are skipped like dot-files.
- **`pages[]` targets are checked against what was stored:** a target that leaves the folder, or names a skipped or missing file, fails `invalid_round` at its pointer ([Design Review](design-review.md)).

### Root-relative URLs

- **Bundles with root-relative URLs are accepted, with a warning.** The Hub scans each stored `.html`/`.htm` and `.css` file for `src="/…"`, `href="/…"`, `action="/…"` and CSS `url(/…)` (not `//…`). A root-relative URL resolves against the Hub's root and escapes the Revision, so it 404s in the viewer.
- **The warning** is `{code: "root_relative_urls", files: [<relative paths>]}`. It appears in the submit response's `warnings[]`, the CLI's `WARN root_relative_urls <n> files: a.html, … · use relative URLs (Vite base: './')` line on stderr, `design.warnings[]` in the Answer, and a banner in the viewer ([transports](transports.md), [viewer](design-review-viewer.md)).

### Dev-server sources

- **Kept as a reference only.** The Hub stores the URL and nothing else. No render is snapshotted, on submit or on Send.
- **The probe:** at submit the Hub sends `GET <url>` directly to the dev server and accepts any HTTP response within 5 s. A refused connection or no response fails the submit with `source_unreachable`, `pointer: "/source/url"`.
- **A later outage** shows "Dev server not responding" with **Retry** in the viewer (§7). The Agent is not told.
- **Remote or https URLs** (deployed previews) are refused with `unsupported_source`, `reason: "remote_url"` or `"https"`. They are neither proxied nor framed directly.

## 2. Caps

The caps live in `config.toml` `[limits]` and are hot-reloaded ([operations](hub-operations.md)).

| Key | Default | Counts |
|---|---|---|
| `revision_file_bytes` | 64 MiB (67,108,864) | the size of any one file |
| `revision_bytes` | 256 MiB (268,435,456) | the total size of every file read for one Revision |
| `revision_files` | 5,000 | the number of files read for one Revision |

- **Counted on the files read, before dedupe.** A file already in `contents/` still counts. Skipped dot-files and other skipped entries do not.
- **Going over** stops the copy and fails the submit with `too_large` (HTTP 413): `limit` names the key (`revision_file_bytes`, `revision_bytes` or `revision_files`), `pointer` is `/source/path`, and `path` names the file being read when the cap was crossed. The CLI exits 4 with `ERROR too_large …`.
- **Dev-server sources** are not capped: nothing is stored.

## 3. Storage

### The content-addressed folder

- **Files live in `<data folder>/contents/sha256/<ab>/<hash>`,** where `<hash>` is the lowercase hex SHA-256 of the bytes and `<ab>` its first two characters. A stored file is immutable; the Hub never modifies one.
- **Writing:** each file is copied to `contents/tmp/<random>` while it is hashed, then renamed into place. If `<hash>` already exists, the temporary file is deleted instead. A failed submit leaves only temporary files, which the next prune deletes.
- **Dedupe is per file, across every Revision and every Design Review.** Two Revisions that share a font share one file.

### The manifest

- **Each Revision's manifest lives in `hub.db`,** never in `contents/`: one row per stored file with its path relative to the source (`/`-separated, NFC, case-sensitive), `sha256`, `bytes` and `content_type`. A single-file source has one row under the file's own name.
- **The Revision row** keeps the source kind (`file`, `image`, `bundle`, `screenshots` or `dev_server`), the absolute `source` it was read from, the warnings, the totals (bytes, files), its `/r/` token, and `pruned_at` once pruned.
- **`content_type`** is set from the extension at ingest (`text/html; charset=utf-8`, `text/css`, `text/javascript`, `image/svg+xml`, `font/woff2`, …; unknown extensions get `application/octet-stream`). The Hub never sniffs.
- The Revision document's `pages[]` targets resolve against this manifest.

## 4. Serving stored Contents: `/r/<token>/`

- **URL:** `GET|HEAD /r/<token>/<path>`. Every other method gets 405.
- **The token** is 128 random bits (base64url), minted when the Revision is stored, one per Revision. It is reachable only through `/cc/*` responses; no `/v1/*` response, Answer or CLI line carries it.
- **Lookup:** `<path>` is percent-decoded and looked up in the manifest; the file streams from `contents/sha256/`. `/r/<token>/` and any path ending in `/` serve that folder's `index.html`. A path not in the manifest gets 404.

### Headers on every `/r/*` response

Every response under `/r/*`, whatever its type, 404s included, carries:

| Header | Value | Why |
|---|---|---|
| `Content-Security-Policy` | `sandbox allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox; frame-ancestors 'self'` | The document gets an opaque origin even when opened top-level, so it can't reach `/cc/*`. A popup opened from it gets this header again and stays opaque |
| `Access-Control-Allow-Origin` | `*` | Bundle fonts, module scripts and `fetch()` are CORS requests from the opaque origin (`Origin: null`) |
| `Referrer-Policy` | `no-referrer` | Keeps the token out of third-party logs |
| `X-Content-Type-Options` | `nosniff` | As everywhere |
| `Content-Type` | the manifest's `content_type` | |
| `Cache-Control` | `private, max-age=31536000, immutable` | The token's files never change |

- **Never** `allow-same-origin`, `allow-top-navigation` or `allow-top-navigation-by-user-activation`.
- **The Command Center frames stored Contents** with `<iframe sandbox="allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox" src="/r/<token>/<target>">`. The attribute duplicates the header as defence in depth ([security](security.md), [viewer](design-review-viewer.md)).

### Guard and auth on `/r/*`

- **The guard exemption:** `GET` and `HEAD` on `/r/*` skip the Origin and `Sec-Fetch-Site` checks, because the design's own subresource requests arrive with `Origin: null` and `Sec-Fetch-Site: cross-site`. The Host allowlist still applies ([security](security.md)).
- **Path-token auth:** on `/r/*` a remote request with a valid token passes without Basic auth (requests from an opaque frame never carry credentials, and Basic prompts inside iframes are unreliable). While `remote-auth.json` is missing, every remote request gets `forbidden` (403), as everywhere.
- **An unknown token gets 404.**

### Token lifetime

- **`/r/<token>/` stops serving once a newer Revision of the same Design Review exists:** from that moment the older token gets 404, whether or not its Contents are pruned yet. Only the latest Revision of a Design Review has a working token.
- There is no Command Center access to non-latest Contents. Kept Contents of older Revisions serve backup and restore only.

### The Storage shim

- **In the opaque frame,** `localStorage`, `sessionStorage` and `document.cookie` throw `SecurityError`. IndexedDB, the Cache API and service workers are unavailable.
- **When `/r/<token>/` serves an HTML file** (`text/html`), the Hub inserts the Storage shim as an inline `<script>` at the very start of `<head>`: a byte insert right after the `<head …>` open tag, or before the first byte when the file has no `<head>` tag. Nothing else is touched, and the stored file is never changed. A script at that position runs even when the design's own `<meta>` CSP blocks inline scripts after it (measured in Chrome 158 and WebKit 26.5).
- **The shim** defines `window.localStorage` and `window.sessionStorage` as in-memory `Storage` stand-ins (`getItem`, `setItem`, `removeItem`, `clear`, `key`, `length`). It keeps nothing between loads: every load starts empty. `document.cookie` is left as is.
- **Nothing else is injected in v1:** no overlay, no theme bridge, no `HTMLRewriter`. The theme reaches the design through `color-scheme` on the iframe ([viewer](design-review-viewer.md), ADR 0005).
- **Non-HTML files** (CSS, JS, images, SVG) stream unmodified.

## 5. Pruning

`config.toml` `[retention] contents_days = 14`; `0` means never prune.

- **When the clock starts:** when a newer Revision of the same Design Review arrives. The Revision is prunable `contents_days` days after that.
- **Never pruned:**
  - the latest Revision of every Design Review, including Rejected and Closed ones;
  - any Revision that received an Approve, overall or on one page × state.
- **How it runs:** with the daily backup, after the backup folder is taken. For each prunable Revision it sets `pruned_at` and drops nothing else: the manifest, feedback and Round stay, and the Round shows "contents pruned". Then it unlinks every file in `contents/sha256/` that no unpruned manifest refers to, and every file in `contents/tmp/`.
- **Disk is freed when the last backup that links a file ages out** (§6): until then the backup's hard link keeps the bytes, so a restore brings them back.
- Dev-server sources have nothing to prune.

## 6. Backups and restore

- **A backup is a folder** `backups/hub-YYYY-MM-DD/` holding `hub.db` (`VACUUM INTO`) plus `contents/sha256/…` as **hard links** to the files in `<data folder>/contents/sha256/`. Contents cost no extra disk. `keep = 7` counts folders.
- **Taken** daily while the Hub runs, before every `hermes-hub migrate`, and on demand with `hermes-hub backup [path]`. A `path` on another volume (where hard links are impossible) gets copies of the files instead.
- **Restore:** stop the Hub, then `hermes-hub restore <backup folder>`. It first takes a backup of the current `hub.db` and `contents/`, then puts the backup's `hub.db` and `contents/` back (hard links where possible, copies otherwise). A legacy `hub-YYYY-MM-DD.db` file from before this spec restores as the database alone, with an empty `contents/`.
- Full commands and layout: [operations](hub-operations.md).

## 7. The Preview proxy (Dev-server sources)

**One port per dev server, inside the Hub process, rewriting headers only.**

### Ports

- **One OS-assigned port per upstream origin** (`http://<host>:<port>` of the dev server), opened on demand when the Command Center first frames a Revision from it, with `Bun.serve({ port: 0, idleTimeout: 255 })`. Two dev servers, or variants on two servers, get two ports. Hub port + 1 is never used, because a second Hub takes the next free port from 4747.
- **It binds the Hub's `host`** (`0.0.0.0`, or `127.0.0.1` when the Hub is on this Mac only), so `host = "127.0.0.1"` keeps previews local too. The dev server stays on loopback.
- **A port is closed** when no Design Review's latest Revision uses that origin any more, and at Hub stop. Ports change across restarts; the Command Center always asks for the current one (below).
- **Targets:** only loopback `http://` upstreams, the ones accepted at submit.

### What the proxy rewrites

| Direction | Change | Why |
|---|---|---|
| Request | `Host` → the upstream `localhost:<port>` | Vite `allowedHosts` |
| Request | `Origin` → `http://localhost:<upstream port>`; `Referer` re-based the same way | Next's `allowedDevOrigins` block, Vite CORS and websocket checks. The Agent's project needs no config change |
| Request | drop `Authorization`, the preview cookie, and hop-by-hop headers (`Connection`, `Keep-Alive`, `TE`, `Upgrade`) | The dev server never sees Hub credentials |
| Response | drop `X-Frame-Options` and the `frame-ancestors` directive of any upstream CSP; add `Content-Security-Policy: frame-ancestors http://<host>:<Hub port>` | Only the Command Center may frame it. The design's other CSP directives are never changed |
| Response | drop `Transfer-Encoding`, `Connection`, `Keep-Alive` | Hop-by-hop |
| Response | `Location: http://localhost:<upstream port>/x` → `/x` | Redirects stay on the preview origin |
| Response | drop an upstream `Set-Cookie` that uses the preview cookie's name | The design can't clobber the session |

- **Bodies pass through untouched and stream,** HTML included: v1 injects nothing into dev servers, whose storage works natively in a frame with `allow-same-origin`.
- **The HMR bridge:** websocket upgrades are accepted with the first offered subprotocol echoed (Vite accepts only `vite-hmr`/`vite-ping`), then piped both ways to `ws://127.0.0.1:<upstream port><path>` with the rewritten `Host` and `Origin`. Messages queue until the upstream socket opens; closes are mirrored. Next Fast Refresh, Vite HMR and Astro full reloads come through. A project that pins `server.hmr.clientPort` or `host` bypasses the bridge (the Hub Skill says not to).
- **HMR generation:** the proxy counts `update`, `full-reload` and `built` messages per upstream origin. Comments and verdicts made on a Dev-server source are stamped with the last generation the viewer saw ([Design Review](design-review.md)).

### Its own guard

The proxy disables the dev servers' own DNS-rebinding and cross-site-websocket defences, so it carries the Hub's guard itself, on every request and websocket upgrade:

1. **Host allowlist**, as on the Hub, with the preview port.
2. **Origin check:** a request or upgrade that carries `Origin` must come from the preview origin itself (`http://<Host>`); `Sec-Fetch-Site: cross-site` is refused. Refusals get `forbidden` (403).
3. **Auth:** loopback requests pass. Remote requests need the preview cookie (below); while `remote-auth.json` is missing they get 403, as everywhere.
4. **No CORS headers** are added.

### Framing and the iPad cookie handoff

- **The Command Center asks for the frame URL** with `POST /cc/previews` (JSON, guarded) `{round_id}`. The Hub opens the port if needed, probes the upstream, and returns `{origin, up, enter_url}`. It is a POST because it opens a port and mints a token: `/cc/*` GETs stay free of side effects ([security](security.md)).
- **`enter_url`** is `http://<host>:<preview port>/__hermes/enter?t=<token>&to=<target>`, with a one-time token (128 bits, valid 60 s). The preview port exchanges it for a cookie `hermes_preview` (`HttpOnly; SameSite=Strict; Path=/`, a session cookie) and answers a page that moves on to `<target>` with `<meta http-equiv="refresh">`, never an HTTP redirect: Firefox (and Zen) marks a redirect's target inside a frame from another port `Sec-Fetch-Site: cross-site`, which the proxy's guard refuses, while the refresh is same-origin. Basic auth would prompt again for every preview port, from inside an iframe. On this Mac the handoff is harmless and the cookie unused. `/__hermes/enter` is the only path the proxy answers itself; everything else goes upstream.
- **The frame:** `<iframe sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox" src="<enter_url>">`. `allow-same-origin` is required: in an opaque origin Next serves nothing. The preview origin is still isolated from the Hub by its port. Never `allow-top-navigation`.
- **The Command Center CSP** allows it with `frame-src 'self' http://<host>:*` ([security](security.md)).

### "Dev server not responding"

- **When `up` is false,** or the proxy cannot connect upstream (it answers 502 with a plain page "Dev server not responding"), the viewer shows a panel in place of the frame with **Retry**, which repeats `POST /cc/previews`. Comments and verdicts still work ([viewer](design-review-viewer.md)).
- The Agent is not told.

### Known risks

- **An intermittent Chromium hang on Next:** in two of four Chromium runs against a Next app the parent page's `load` never fired, although the framed HTML was served. WebKit never hung, and the cause was not isolated. It is a build-time test item.
- **The Bun 1.3.14 `HTMLRewriter` stall** on Next's streamed HTML is irrelevant to v1, because the proxy rewrites no bodies.
- **The cookie handoff and Safari auth inside iframes** still need a test on a real iPad.

## 8. Settings → Storage

- Shows the **size and file count of Contents** (the unique files in `contents/sha256/`), kept up to date on ingest and prune.
- There is **no total cap and no alert.** Pruning and the per-Revision caps are the only limits.

## 9. Logs

- Contents and the paths an Agent names are never logged. Ingest logs the Round id, source kind, file count, bytes and duration; prune logs the Revisions pruned and the bytes unlinked.

## Changes to other specs

- **[Security](security.md):** `frame-src 'self' http://<host>:*`; the `/r/*` sandbox header, `Access-Control-Allow-Origin: *` and iframe attributes; the `/r/*` GET/HEAD guard exemption and path-token auth; side-effect-free `/cc/*` GETs with `/cc/events` presence behind a POSTed ticket; the Preview proxy's guard; the known limit that the Hub reads Agent-named paths as the Human's user.
- **[Operations](hub-operations.md):** `contents/` in the data folder; backups become folders with hard links; `[retention] contents_days`; `[limits] revision_file_bytes`, `revision_bytes`, `revision_files`; Settings → Storage.
- **[Answered log](answered-log.md):** pruned Contents are an exception to "kept forever"; the Round's feedback stays.
- **[Transports](transports.md):** `source_unreachable`, `unsupported_source` and `too_large` with `path`; the `root_relative_urls` warning.

## Left to other tickets / Not in v1

- **Pins** and any in-frame overlay, so no `HTMLRewriter` step and no "Pins unavailable".
- Remote or https preview URLs.
- Thumbnails or renders made by the Hub; snapshots of Dev-server sources.
- Access to older Revisions' Contents (download or read-only render).
- A persisted or per-tab Storage shim; a `document.cookie` stand-in; IndexedDB or service workers in stored Contents.
- A total storage cap or alert.
- Client-side hashed uploads, tar or zip uploads, inline base64 Contents.
