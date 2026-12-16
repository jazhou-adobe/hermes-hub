# Security and exposure (v1)

Status: **confirmed by the Human on 2026-11-20**, ticket [How is the Hub secured on LAN and tailnet?](https://github.com/jazhou-adobe/hermes-hub/issues/9). **Amended by the Human on 2026-11-27:** the Hub listens on the network so an iPad (or any other device) can open the Command Center, behind HTTP Basic auth. **Amended by the Human on 2026-11-29** for Design Reviews ([#47](https://github.com/jazhou-adobe/hermes-hub/issues/47), [#49](https://github.com/jazhou-adobe/hermes-hub/issues/49), [#51](https://github.com/jazhou-adobe/hermes-hub/issues/51), [#54](https://github.com/jazhou-adobe/hermes-hub/issues/54)): stored Contents run in an opaque sandbox under `/r/<token>/`, Dev-server sources run behind the Preview proxy, `/cc/*` GETs stay free of side effects ([Revision Contents](revision-contents.md)). It builds on the [transports](transports.md) spec. Terms follow `GLOSSARY.md`.

**This Mac needs no authentication; other devices sign in with one username and password.** The charting baseline ("LAN/tailnet with auth from day one") is back in a minimal form: Basic auth over plain HTTP, no TLS.

## Exposure

- The Hub binds **`0.0.0.0`** by default, on one port. `config.toml` `host = "127.0.0.1"` keeps it on this Mac only. Those are the only two values: local tools always reach the Hub at `127.0.0.1` (`hub.json`). A change needs a restart.
- At start the Hub prints the addresses other devices can use (`other devices: http://192.168.1.20:4747/, …`).
- There is no TLS and no Tailscale Serve or Funnel. On a LAN the password and every Round cross the network in clear text; over Tailscale the tunnel encrypts them.
- The Command Center is served from the same origin at `http://127.0.0.1:<port>/` on this Mac, and at `http://<address>:<port>/` elsewhere. Loopback counts as a secure context, so browser notifications work on this Mac; a remote device over plain HTTP gets no browser notifications.

## Remote access: Basic auth

- **Who needs it.** Every request whose client address is not loopback (`127.x`, `::1`) must carry `Authorization: Basic` for the configured user. Requests from this Mac never do, so the CLI, the MCP shim, Agents and the macOS app work unchanged. Two exceptions authenticate otherwise (below): `/r/*` by its path token, and Preview proxy ports by a cookie the Hub hands over.
- **Setting the password.** `hermes-hub password [--user <name>]` asks for it twice on a terminal (one line from stdin otherwise), requires at least 12 characters, and writes `remote-auth.json` in the data folder (mode 0600) with the username (default `hermes`) and an argon2id hash. The running Hub picks it up on the next request; no restart. `hermes-hub password --remove` deletes the file. `hermes-hub config` reports whether it is set.
- **No password, no remote access.** While `remote-auth.json` is missing, every remote request gets `forbidden` (403) naming `hermes-hub password`. Binding to the network is therefore safe by default.
- **Wrong or missing credentials** get `auth_required` (401) with `WWW-Authenticate: Basic realm="Hermes Hub"`, so browsers (iPad Safari included) show their sign-in sheet and then send the credentials on every request, streams included. A header that verified once is remembered in memory until the file changes, because argon2 is slow on purpose.
- **No lockout or rate limit.** Each wrong guess costs one argon2 verification.

## Agents: session tokens are identity, not authentication

- An Agent session asks for its own **session token**: `POST /v1/sessions`, with the detected identity in the body (contents per the Agent identity ticket), returns `{session_id, token}`.
- The token is random (≥ 128 bits, prefix `hhs_`). The CLI and the MCP shim cache it per session (identity ticket) and send it on every call as the header **`Hermes-Session: hhs_…`**.
- **What it is for:** telling sessions apart in the Command Center, and scoping a session to its own Rounds. Get, wait, cancel and supersede only work on the session's own Rounds; inbox, events, liveness and the flood cap are per session.
- **What it is not:** a password. Any program on the Mac can request a token. It is not a security boundary.
- **Errors:** a missing or unknown token on an endpoint that needs a session returns `unknown_session` (401). This replaces `unauthorized`.
- **Settings:** the Command Center lists sessions (Agents) and lets the Human forget one. There is no token management screen.

## The Human

- **No sign-in on this Mac.** Whoever can open `http://127.0.0.1:<port>/` on the Mac is the Human.
- **Elsewhere,** whoever knows the remote username and password is the Human.

## Browser guard (always on, invisible)

Any web page open in the Human's browser can send requests to `localhost`, through CSRF or DNS rebinding. The Hub refuses them:

1. **Host allowlist.** The `Host` header must name the Hub's port with `localhost`, an IP literal, or this Mac's own name (with or without `.local`); otherwise the request gets `forbidden` (403). DNS rebinding needs an attacker-controlled name, so this stops it. Other names (a Tailscale MagicDNS name, for example) are refused: use the address.
2. **Origin check.**
   - A request that carries an `Origin` header must come from the same origin it was sent to (`http://<Host>`).
   - A request with `Sec-Fetch-Site: cross-site` is refused. `same-site` passes: the Human dropped that refusal in [#65](https://github.com/jazhou-adobe/hermes-hub/issues/65) (2026-12-14). Preview proxy ports share the Hub's host, and the check would only have helped on this Mac, since browsers send no `Sec-Fetch-*` headers over plain-HTTP LAN.
   - Requests without an `Origin` (the CLI, the shim, `curl`) pass.
   - This covers every door: `/v1/*`, `/mcp` (the MCP spec requires Origin validation), the Command Center's endpoints, and the SSE streams.
   - **The one exemption:** `GET` and `HEAD` on `/r/*` skip the Origin and `Sec-Fetch-Site` checks, because a design's own subresource requests arrive with `Origin: null` and `Sec-Fetch-Site: cross-site`. The Host allowlist still applies, and every other method on `/r/*` gets 405.
   - **Links from other sites:** a top-level `GET` navigation (`Sec-Fetch-Mode: navigate`, `Sec-Fetch-Dest: document`) to a Command Center page (`/`, `/rounds/:id`, `/reviews/:id`, …) skips the `Sec-Fetch-Site` check, so a Hub link clicked in a chat or issue tracker opens. The page can't be framed (`frame-ancestors 'none'`) and makes only same-origin requests; `/cc/*`, `/v1/*`, `/mcp` and `/assets/*` still refuse `cross-site`.
3. **No CORS,** except on `/r/*`. The Hub never sends `Access-Control-Allow-*` headers on any other route; `/cc/*` never gains them. `/r/*` sends `Access-Control-Allow-Origin: *` (below).
4. **State changes take JSON.** Every state-changing endpoint requires `Content-Type: application/json`, which a cross-site HTML form cannot send without a preflight.
5. **Every `/cc/*` GET stays free of side effects.** Over plain HTTP a design's no-cors GET (`<img src="/cc/…">`) carries neither `Origin` nor `Sec-Fetch-*`, and carries the cached Basic credentials. It can't read the response, but it can trigger it. So anything that changes state, mints a token, opens a port or counts presence is a guarded JSON POST. There is no named exception.
   - **Presence:** the Command Center POSTs `POST /cc/events/ticket` (JSON, Origin-checked) for a per-tab ticket, reusable for that tab's reconnects until the Hub restarts, and opens `GET /cc/events?t=<ticket>`. Only streams with a valid ticket count as open tabs for the macOS notification fallback ([operations](hub-operations.md)); a stream without one still delivers events.
6. **Command Center headers:** `Content-Security-Policy: default-src 'self'; img-src 'self' data:; font-src 'self' data:; frame-src 'self' http://<host>:*; frame-ancestors 'none'; base-uri 'none'` (image Attachments arrive as base64; Bun's CSS bundler inlines the self-hosted fonts as data: URLs), plus `X-Content-Type-Options: nosniff`. `<host>` is the host name of the request's `Host`. `'self'` covers `/r/*`; `http://<host>:*` covers the Preview proxy ports, which are OS-assigned, so no per-port list is kept.

## Design Review frames

Full behaviour: [Revision Contents](revision-contents.md).

### Stored Contents: `/r/<token>/`

- **Every `/r/*` response,** whatever its type, 404s included, carries:
  - `Content-Security-Policy: sandbox allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox; frame-ancestors 'self'`. The document gets an opaque origin even when opened top-level, so its `fetch('/cc/…')` sends `Origin: null` and the guard refuses it. A popup opened from it gets the header again and stays opaque.
  - `Access-Control-Allow-Origin: *`, because bundle fonts, module scripts and `fetch()` are CORS requests from the opaque origin.
  - `Referrer-Policy: no-referrer` and `X-Content-Type-Options: nosniff`.
- **The iframe:** `<iframe sandbox="allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox">`, duplicating the header.
- **Never** `allow-same-origin` (with same-origin content it lets the frame remove its own sandbox), and never `allow-top-navigation`.
- **Auth:** the 128-bit path token, one per Revision, authorises a remote request without Basic auth: an opaque frame's requests never carry credentials, and Basic prompts inside iframes are unreliable. While `remote-auth.json` is missing, remote `/r/*` still gets `forbidden` (403). An unknown token, or the token of a Revision with a newer Revision, gets 404. The token reaches the browser only through `/cc/*` responses and crosses the LAN exactly like the Basic credentials do.

### Dev-server sources: the Preview proxy

- **One OS-assigned port per dev server,** on the Hub's `host`, forwarding only to loopback `http://` upstreams. It rewrites `Host`, `Origin` and `Referer` to the upstream `localhost`, which disables the dev servers' own DNS-rebinding and cross-site-websocket defences. So it carries its own guard on every request and websocket upgrade: the Host allowlist; an `Origin`, when present, must be the preview origin itself; `Sec-Fetch-Site: cross-site` is refused; it sends no CORS headers; and it drops `Authorization` and its own cookie before forwarding.
- **Auth:** loopback passes. A remote device enters through a one-time token (60 s) that the Hub mints on `POST /cc/previews`; the preview port's `/__hermes/enter?t=…` exchanges it for an `HttpOnly; SameSite=Strict` cookie `hermes_preview`. While `remote-auth.json` is missing, remote requests get 403.
- **The iframe:** `<iframe sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox">`; `allow-same-origin` is required because an opaque origin breaks Next. The preview origin is isolated from the Hub by its port: reading `parent.document` throws, CORS blocks `/cc/*` reads, and the preflight or the guard blocks POSTs. Never `allow-top-navigation`.
- **Framing:** preview responses carry `Content-Security-Policy: frame-ancestors http://<host>:<Hub port>`; upstream `X-Frame-Options` and `frame-ancestors` are dropped. The design's other CSP directives are never changed.

## Known limits (accepted)

- **A local program can act as the Human.** Agents run as the Human's OS user, so any of them could call the Command Center's endpoints and answer its own Round. The Hub Skill never documents those endpoints.
- **Other local programs** can read and submit Rounds, and request session tokens for any identity.
- **Anyone with the remote password is the Human,** and on a plain LAN anyone who can watch the traffic can read it. Prefer Tailscale, or `host = "127.0.0.1"` on shared networks.
- **Remote Agents** can reach `/v1/*` and `/mcp` with the same Basic auth, but the CLI and the shim don't send it: Agents stay on this Mac.
- **The Hub reads Agent-named paths as the Human's OS user.** A Revision's `source.path` is read by the Hub, on every door. A sandboxed Agent can therefore make the Hub copy files from outside its sandbox into a design the Human sees. The Hub Skill tells Agents to keep secrets out of the folder they name; the Hub does not check.
- **Previews share the dev server's privileges.** A framed dev server runs the Agent's code with `allow-same-origin` on its own port; the port isolates it from the Hub, not from the dev server's own side effects.

## Changes to other specs

- **Transports:**
  - `unauthorized` becomes `unknown_session` (401), and `forbidden` (403) means Host or Origin was refused. CLI exit code 5 covers both.
  - The example URL becomes `http://127.0.0.1:<port>/rounds/<id>`.
  - The Hub's `/mcp` stays, for clients that prefer a URL; from another machine it needs Basic auth like every route.
  - `auth_required` (401): a remote request without valid Basic auth. CLI exit code 5.
- **Lifecycle:** "Agent token" means the session token, so idempotency and supersede are scoped per session.
- **Command Center:** frames stored Contents and Dev-server sources with the iframe attributes above, asks for frame URLs with `POST /cc/previews`, and opens `/cc/events` with a POSTed ticket.
- **Operations:** the macOS fallback counts only `/cc/events` streams with a ticket as open tabs.
- **Sparks** ([sparks.md](sparks.md)): `/cc/sparks*` and `/cc/projects` are Command Center routes under the same guard and Basic auth. Other devices over plain HTTP have no clipboard, so a Handoff there opens the copy-by-hand dialog.

## Out of scope

TLS; Tailscale Serve or Funnel; remote Agents through the CLI or shim; per-device or per-user credentials; Human sign-in pages (passkey, one-time link); the phone (glance) surface; the design's sign-in page and its Settings → Tokens and Settings → Exposure tabs; proxying or framing remote or https preview URLs; `allow-top-navigation` in any frame.
