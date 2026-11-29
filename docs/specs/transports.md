# Transports (v1)

Status: **confirmed by the Human on 2026-11-20**, ticket [How do the HTTP API, MCP server and file mailbox coexist over one Round lifecycle?](https://github.com/jazhou-adobe/hermes-hub/issues/8). It builds on the [schema](round-schema.md) and the [lifecycle](round-lifecycle.md). Terms follow `GLOSSARY.md`.

**Amended by the Human on 2026-11-29** ([#53](https://github.com/jazhou-adobe/hermes-hub/issues/53), [ADR 0004](../adr/0004-design-review-door-round-v2.md)): Design Review Revisions get their own door on every transport: `hermes-hub review submit|show|close`, `POST /v1/revisions` and the Design Review routes, and the MCP tools `hermes_review`, `hermes_review_show` and `hermes_review_close`. They submit `hermes.round/v2` and get `hermes.answer/v2` back; the Round engine runs them as Rounds. New errors: `revision_pending`, `source_unreachable`, `unsupported_source`; `too_large` gains `path`. Full rules in [design-review.md](design-review.md#the-door).

**No file mailbox. Local only.** The Human dropped the mailbox, and the [security spec](security.md) binds the Hub to `127.0.0.1` with session tokens used for identity only. Agents whose sandbox blocks localhost are configured once per tool so that `hermes-hub` may reach `127.0.0.1:<port>`; the Hub Skill ships the snippets.

## Shape: one core, HTTP as the reference

```mermaid
graph LR
  subgraph Agent side
    CLI["hermes-hub CLI<br/>ask · review · wait · cancel · inbox · watch"]
    SHIM["hermes-hub mcp<br/>(stdio MCP shim)"]
  end
  subgraph Hub
    HTTP["HTTP API /v1<br/>(reference)"]
    MCP["/mcp<br/>Streamable HTTP"]
    CORE["Round engine<br/>submit · get/wait · cancel · inbox · events<br/>SQLite"]
    CC["Command Center<br/>(Human SSE stream)"]
  end
  CLI -->|HTTP| HTTP
  SHIM -->|HTTP| HTTP
  HTTP --> CORE
  MCP --> CORE
  CC --> CORE
```

- The Hub's **Round engine** exposes five operations: **submit, get/wait, cancel, inbox, events**. Every door (HTTP, `/mcp`, the stdio shim, the CLI) maps 1:1 onto them with identical semantics and error codes.
- **HTTP is the reference:** this spec defines each operation over HTTP first; the other doors are mappings.
- One conformance test suite runs the same scenarios through every door.
- **Design Reviews** ([design-review.md](design-review.md)) add a Revision form of submit and two operations on the Design Review record, **show** and **close**, on every door. A Revision Round uses get/wait, cancel, inbox and events unchanged.

## The five operations

| Operation | Meaning | Lifecycle hooks |
|---|---|---|
| **submit** | Validate a Round, apply `idempotency_key` and `supersedes`, check the flood cap, persist it. Returns `{round_id, url, status}`. | Deadlines start now. A replay with the same key and body returns the existing Round. |
| **get / wait** | Return the Round's state: `{status: "pending", next_deadline}` while pending, or the full Answer once ended. `wait` holds the request until the Round ends or the window closes. | The first return of an ended Answer sets `delivered_at`. An open wait marks the session **Live**. |
| **cancel** | The Agent cancels its own pending Round. | Outcome `cancelled`, `cancelled_by: agent`. Cancelling an ended Round fails with `round_ended`, and the response includes its Outcome. |
| **inbox** | List the caller's ended Rounds that have not been delivered yet, oldest first. | Returning an Answer here sets `delivered_at`. |
| **events** | A stream of the caller's Round endings, one event per ended Round, with catch-up from a cursor. | Delivering an event counts as delivery. |

The **caller** is the Agent session (identity ticket), authenticated by its token (security ticket).

## HTTP (reference)

| Operation | Request | Success |
|---|---|---|
| submit | `POST /v1/rounds` (body: Round) | `201` new Round, or `200` idempotent replay: `{round_id, url, status}` |
| get | `GET /v1/rounds/{id}` | `200` `{status: "pending", next_deadline}` or an Answer |
| wait | `GET /v1/rounds/{id}?wait=25` (1–55 s) | Same as get. Returns as soon as the Round ends, otherwise when the window closes. |
| cancel | `POST /v1/rounds/{id}/cancel` | `200` with the Answer (`outcome: cancelled`) |
| inbox | `GET /v1/inbox?limit=50` | `200` `{answers: [...]}` |
| events | `GET /v1/events` (SSE; `Last-Event-ID` for catch-up) | `event: round.ended`, `data: <Answer>` |
| hub info | `GET /v1/hub` | `{hub_id, version, schemas: ["hermes.round/v1", "hermes.round/v2"], limits}`; `limits` includes `revision_file_bytes`, `revision_bytes` and `revision_files` |
| submit a Revision | `POST /v1/revisions` (body: `hermes.round/v2`) | `201 {round_id, url, status, design_review_id, revision, warnings[]}`. No idempotent replay. get, wait and cancel use the `/v1/rounds/{id}` routes and return `hermes.answer/v2`. |
| show a Design Review | `GET /v1/design-reviews/{id}` | `200` the `REVIEW` document ([design-review.md](design-review.md#the-review-document)). Not delivery. |
| close a Design Review | `POST /v1/design-reviews/{id}/close` | `200` the `REVIEW` document with the resulting status; a no-op on Approved or Rejected. |
| projects (for `hermes-hub skill` and `doctor`, no session) | `GET /v1/projects`; `POST /v1/projects` `{root, committed}`; `POST /v1/projects/forget` `{root}` | `{projects: [...]}`, or `{ok: true}`. The Hub keeps `projects.json` in its data folder ([operations](hub-operations.md)). |

- Wait requests disable Bun's 10 s idle timeout per request (`server.timeout(req, 0)`). SSE sends a comment heartbeat every 15 s.
- The Command Center has its own Human-scoped stream and endpoints, which are not part of the Agent API.
- Each submit route takes one schema. `POST /v1/rounds` refuses a `hermes.round/v2` body, and `POST /v1/revisions` a `hermes.round/v1` one, with `unsupported_schema` naming the route's own in `supported`. `POST /v1/rounds` refuses a `kind: design` Question with `invalid_round`.
- `wait`, `inbox` and events deliver v1 and v2 Answers side by side; each names its `schema`.

## Errors (every door)

Each error has a stable `code`. Over HTTP it is sent as `application/problem+json` ([RFC 9457](https://www.rfc-editor.org/rfc/rfc9457)) with `{type, title, status, detail, code, ...}`.

| `code` | HTTP | When | Extra fields |
|---|---|---|---|
| `invalid_round` | 422 | Schema or Hub validation failed (for example `apply_recommended` with no Recommended option) | `errors[]` (JSON pointer + message) |
| `too_large` | 413 | An attachment or Round size cap was exceeded, or a Revision is over `revision_file_bytes`, `revision_bytes` or `revision_files` | `limit`, `pointer`; `path` (the file or folder) for a Revision |
| `unsupported_schema` | 422 | Unknown major schema version | `supported[]` |
| `idempotency_conflict` | 409 | Same key, different body | `round_id` |
| `round_ended` | 409 | Superseding or cancelling a Round that has already ended | `round_id`, `outcome` |
| `not_found` | 404 | Unknown Round, a Round owned by another caller, or an unknown Design Review | |
| `flood_cap` | 429 | More than the allowed number of pending Rounds for the session | `limit`, `oldest_round_id` |
| `revision_pending` | 409 | A Revision of this Design Review is already pending, from any session; supersede works only on your own | `round_id`, `callsign` |
| `source_unreachable` | 422 | A Revision's path is missing or unreadable, or its dev server doesn't answer the probe | `pointer`, `source` |
| `unsupported_source` | 422 | A remote or `https` URL, or a single file that is neither HTML nor an image | `pointer`, `reason` |
| `unknown_session` | 401 | Missing or unknown `Hermes-Session` token on an endpoint that needs a session | |
| `forbidden` | 403 | Host or Origin refused by the browser guard (security spec) | |
| `auth_required` | 401 | A request from another machine without valid Basic auth (security spec); sent with `WWW-Authenticate: Basic` | |
| `advisor_cannot_ask` | 403 | A session or Round requested from an Advisor run (`HERMES_ADVISOR` set; [delegation spec](delegation.md)) | |
| `invalid_project` | 422 | A `/v1/projects` body is not `{root: absolute path, committed: boolean}` (or `{root}` to forget) | |
| `hub_unavailable` | — | Client side only: the Hub can't be reached (it is down, or a sandbox blocks the connection). The message asks for `hermes-hub start` and points to the Hub Skill's sandbox setup: `hermes-hub doctor`. | |

## MCP

Two hosts, one tool set:

- **`hermes-hub mcp`**, a stdio shim that proxies to HTTP. This is the default. It has no first-byte timer, it inherits the Agent's environment for identity detection, and, like the CLI, it calls `POST /v1/sessions` for the detected identity (on every tool call, since it re-detects per call; [agent-identity.md](agent-identity.md)), keeping the token in memory.
- **`/mcp`** on the Hub, Streamable HTTP on revision 2026-07-28, legacy-stateless for 2025-era clients (2025-11-25 and the earlier 2025 revisions, such as the 2025-06-18 that Codex 0.133 sends), loopback only. It serves clients that prefer a URL. Identity comes from `clientInfo` and per-call `_meta`, and the session token from `POST /v1/sessions`.

| Tool | Input | Behaviour |
|---|---|---|
| `hermes_ask` | `{round}` | **Adaptive:**<br>• If the request declares the Tasks extension, return `resultType: "task"` with `taskId` = Round id. `tasks/get` answers `working` while pending and `completed` with the Answer once ended; `tasks/cancel` maps to cancel.<br>• Otherwise, block for up to **50 s** with progress notifications. Return the Answer if the Round ended; if not, return `{status: "pending", round_id, next_deadline}` and tell the Agent to call `hermes_wait`. |
| `hermes_wait` | `{round_id}` | Block for up to 50 s, then the same result as above. |
| `hermes_cancel` | `{round_id}` | cancel |
| `hermes_inbox` | `{}` | inbox |
| `hermes_review` | `{revision}` (`hermes.round/v2`) | submit a Revision; then the same adaptive behaviour as `hermes_ask` (Tasks, or a 50 s block handing off to `hermes_wait`). `tasks/cancel` cancels the Revision; the Design Review stays Open. |
| `hermes_review_show` | `{design_review_id}` | show a Design Review |
| `hermes_review_close` | `{design_review_id}` | close a Design Review |

- **Errors:** a tool result with `isError: true` and `structuredContent: {code, ...}` using the same codes.
- **Delivery:** a Tasks Answer counts as delivered on the first `tasks/get` that returns it as `completed`.
- **Not in Phase 1:** URL-mode and form-mode elicitation.
- **Design Review tools** ([design-review.md](design-review.md#mcp)): both hosts pass a Revision's `source.path` to the Hub, which reads it; a relative path fails `invalid_round`. `hermes_ask`'s description gains "For HTML/UI designs use hermes_review." `hermes_review` without a `revision` object fails `invalid_round`; `hermes_review_show` and `hermes_review_close` without a `design_review_id` fail `not_found`.
- **Pinned at implementation ([S7](https://github.com/jazhou-adobe/hermes-hub/issues/29)):**
  - Both hosts negotiate 2026-07-28 or any 2025 revision (the stdio shim pins the era per connection). The Tasks extension is declared in the server capabilities and honoured only on a 2026-07-28 request that declares it in its own `clientCapabilities`.
  - The blocking wait sends `notifications/progress` every 10 s when the call carries a `progressToken`.
  - A task is `{taskId, status, createdAt, lastUpdatedAt, ttlMs: null, pollIntervalMs: 5000}`. A Round cancelled by its Agent reads `cancelled`; every other ended Round reads `completed` with the Answer as the tool result.
  - `tasks/cancel` always acknowledges with `{}`, also when the Round had already ended. An unknown or foreign Round is `-32602`; a request that does not declare Tasks is `-32021`; other Hub errors are `-32603` with `data: {code, ...}`.
  - `hermes_wait` and `hermes_cancel` without a `round_id` fail with `not_found`; `hermes_ask` without a `round` object fails with `invalid_round`.
  - The text content of each result repeats the structured one (`ERROR <code> <message>` for errors, as on the CLI).

## CLI (`hermes-hub`)

Run through the wrapper `<clone>/bin/hermes-hub` by its path ([operations](hub-operations.md)).

| Command | Does |
|---|---|
| `hermes-hub ask <file\|-> [--wait\|--no-wait] [--out <file>] [--supersedes <id>]` | submit, then wait in a loop of 25 s long-polls unless `--no-wait` |
| `hermes-hub wait <id> [--out <file>]` | wait in a loop until the Round ends |
| `hermes-hub cancel <id>` | cancel |
| `hermes-hub review submit <path\|url> [--manifest <file\|->] [--review <dr-id>] [--supersedes <round-id>] [--title <t>] [--source-ref <ref>] [--no-wait] [--out <file>]` | submit a Revision, then wait like `ask`. Flags carry `source`, `design_review_id`, `supersedes`, `review_title` and `source_ref`; the manifest carries the rest; a field in both is a usage error. A relative path is resolved against the cwd. |
| `hermes-hub review show <dr-id> [--out <file>]` | show a Design Review |
| `hermes-hub review close <dr-id>` | close a Design Review |
| `hermes-hub inbox [--format lines\|json]` | inbox |
| `hermes-hub watch` | events; one `ANSWER` line per ended Round, for Monitor and notify-style tools |
| `hermes-hub mcp` | the stdio MCP shim |
| `hermes-hub start` | starts the Hub detached in the data folder; output in `logs/hub.out`; exits 1 if it exits early or a Hub already runs there |
| `hermes-hub stop` | stops the Hub holding the data folder's `hub.lock` (SIGTERM, waits 15 s); exits 1 if none runs |
| `hermes-hub restart` | `stop` if a Hub holds the data folder's `hub.lock`, then `start`; exits 1 if either step fails |
| `hermes-hub password [--user <name>] [--remove]` | sets the Basic auth password other devices sign in with (`remote-auth.json`, argon2id hash), or removes it; applies to the running Hub at once |
| `hermes-hub hub` | runs the Hub in the foreground (Ctrl-C) |

**Output (line markers):**

```
ROUND r_01jd3k8w2m http://127.0.0.1:<port>/rounds/r_01jd3k8w2m
ANSWER {"schema":"hermes.answer/v1","round_id":"r_01jd3k8w2m","outcome":"answered",...}
ROUND r_49ynqmrzj22j http://127.0.0.1:<port>/rounds/r_49ynqmrzj22j design_review=dr_01jd3k8w2m revision=3
WARN root_relative_urls 2 files: topo/pricing.html, topo/index.html · use relative URLs (Vite base: './')
REVIEW {"design_review_id":"dr_01jd3k8w2m","title":"Pricing","status":"open",...}
```

- The `ROUND` line is printed as soon as the Round is accepted.
- `ANSWER` is printed on one line when the Round ends, and is also written to `--out`.
- With `--no-wait`, only `ROUND` is printed.
- Errors print `ERROR <code> <message>`.
- `review submit` prints `ROUND … design_review=<id> revision=<n>`, and the `WARN root_relative_urls` line on stderr when a bundle uses root-relative URLs.
- `review show` and `review close` print one `REVIEW {json}` line; `show` also writes it to `--out`.
- While waiting, a lost connection is retried with backoff, because the Round is safe in the Hub. `hub_unavailable` is reported only if the Hub cannot be reached at submit time, or stays unreachable for 5 minutes.

**Exit codes:** `0` for any ended Round, whatever its Outcome, and for `review show` and `review close`; Agents read `outcome`. Failures:

| Exit | Meaning |
|---|---|
| `2` | Usage error |
| `3` | `hub_unavailable` |
| `4` | Rejected: `invalid_round`, `too_large`, `unsupported_schema`, `idempotency_conflict`, `round_ended`, `flood_cap`, `not_found`, `advisor_cannot_ask`, `invalid_project`, `revision_pending`, `source_unreachable`, `unsupported_source` |
| `5` | `unknown_session`, `forbidden` or `auth_required` |

## Left to other tickets

- **Security:** settled in [security.md](security.md): local only, a session token as the `Hermes-Session` header, and the browser guard.
- **Agent identity:** settled in [agent-identity.md](agent-identity.md): detection, `POST /v1/sessions` on every CLI run, and discovery via `HERMES_HUB_URL` → `$HERMES_HUB_HOME/hub.json` (when set) → `http://127.0.0.1:4747` ([operations](hub-operations.md)).
- **Hub Skill:** settled in [hub-skill.md](hub-skill.md): CLI by default, MCP Tasks on Claude Code (taught through the MCP tool descriptions), and `hermes-hub doctor` for the sandbox snippets.
- **Claude Code hooks adapter:** dropped. Agents run `hermes-hub inbox` after resuming ([hub-skill.md](hub-skill.md)).
- **Design Reviews:** settled in [design-review.md](design-review.md): the `review` commands, `/v1/revisions`, `/v1/design-reviews/{id}`, the `hermes_review*` tools and their errors.
