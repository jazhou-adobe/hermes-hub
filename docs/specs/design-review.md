# Design Reviews: model, feedback and the Agent door (v1)

Status: **confirmed by the Human on 2026-11-29**, tickets [How does a Design Review relate to Rounds?](https://github.com/jazhou-adobe/hermes-hub/issues/50), [How do comments, anchors, the resolve loop, verdicts and scores work across Revisions?](https://github.com/jazhou-adobe/hermes-hub/issues/52) and [What is the Agent door for Design Reviews?](https://github.com/jazhou-adobe/hermes-hub/issues/53), with the theme rule from [How should the Command Center Design Review viewer look and behave?](https://github.com/jazhou-adobe/hermes-hub/issues/54) and the fog defaults from [Land the confirmed Design Review specs](https://github.com/jazhou-adobe/hermes-hub/issues/55). Decisions: [ADR 0001](../adr/0001-design-review-as-rounds.md), [0003](../adr/0003-design-review-feedback-v1.md), [0004](../adr/0004-design-review-door-round-v2.md), [0005](../adr/0005-design-theme-and-frame-injection.md). Terms follow `GLOSSARY.md`.

- **Builds on:** the [schema](round-schema.md), [lifecycle](round-lifecycle.md) and [transports](transports.md) specs.
- **Companions:** [revision-contents.md](revision-contents.md) (how the Hub reads, stores, serves and prunes Contents, and the preview proxy) and [design-review-viewer.md](design-review-viewer.md) (what the Human sees).
- **Machine-readable:** [`round.v2.schema.json`](round.v2.schema.json) (the Revision document) and [`answer.v2.schema.json`](answer.v2.schema.json) (the Answer and the `REVIEW` document), JSON Schema 2020-12.
- **Examples:** [`revision-single-file.json`](examples/revision-single-file.json), [`revision-bundle-rev2.json`](examples/revision-bundle-rev2.json), [`revision-dev-server.json`](examples/revision-dev-server.json), [`revision-screenshots.json`](examples/revision-screenshots.json), [`answer-v2-answered.json`](examples/answer-v2-answered.json), [`answer-v2-dismissed.json`](examples/answer-v2-dismissed.json), [`answer-v2-superseded.json`](examples/answer-v2-superseded.json). All validate with ajv (strict). The schemas reject, among others, a relative `source.path`, a first Revision with no `review_title`, a Revision naming a Design Review with no `changed`, `recommended` without `variants`, a Revision carrying `questions`, an `answered` Answer with `design: null`, and a `dismissed` one with a `design` value.

**Pins are not in v1.** Comments sit on a page × state; element pins, anchors and the overlay are deferred (map, Out of scope).

## Model

A **Design Review** is a thin record beside the Rounds. Each **Revision** is an ordinary Round with no Questions of its own; its design data (the document, the Contents manifest, the `/r/` token) lives in the Revision record beside it. The Round lifecycle gives Revisions waiting, Outcomes, the Feed, Drafts, the log, delivery tracking and MCP Tasks. The record holds what must outlive one immutable Answer: the title, the page × state list, the Comment threads and the status.

### The Design Review record (`dr_…`)

| Field | Notes |
|---|---|
| `id` | `dr_…`, assigned by the Hub on the first Revision. |
| `title` | The first Revision's `review_title`; a later `review_title` renames it. |
| `status` | `in_review`, `open`, `approved`, `rejected` or `closed` (below). |
| `revisions` | Every Revision in order, each with its Round id, number `n` (from 1), callsign, and `got_approve` (whether any Approve was given on it, overall or on one page × state; [revision-contents.md](revision-contents.md) never prunes such a Revision). |
| `scopes` | Every page × state ever submitted, with its latest Verdict and `verdict_revision`. A page × state missing from the latest Revision is **Page removed**. |
| `comments` | The Comment threads, ids `c1`, `c2`, … in sequence per Design Review. |
| `comment_drafts` | The Human's unsent new Comments, reopens and withdrawals ([Drafts](#drafts)). |

The Round of a Revision is titled `<review title> · Rev <n>` by the Hub; its `context` is the document's `context`.

### Start and continuity

- **Start is implicit.** A Revision without `design_review_id` creates the Design Review. The submit response, the `ROUND` line and the Answer carry the id.
- **Any Agent session that names the id** may add a Revision, `show` it or `close` it. Each Revision shows the callsign of the session that sent it.
- **Only the sending session** may cancel or supersede its own pending Revision (as for any Round).
- **Flood cap:** a pending Revision counts toward the session's 10 pending Rounds. There is no separate cap on Design Reviews.
- **Advisors** skip Revisions: Ask advisor is not offered on them and Auto-ask rules don't start on them. An Advisor run cannot submit one (`advisor_cannot_ask`).

### Status

| Status | Meaning | Reached by |
|---|---|---|
| `in_review` | A Revision is Pending. | Any new Revision, from any status. |
| `open` | None is Pending and the Design Review has not ended. Means "changes requested". | Send with no overall Verdict; Dismiss, Redirect, Agent cancel or Forget Agent of the pending Revision. |
| `approved` | Ended by an overall Approve. | Send with overall `approve`, whatever page × state Verdicts and open Comments remain. |
| `rejected` | Ended by an overall Reject. | Send with overall `reject`. |
| `closed` | Ended without a Verdict. | **Close**, by the Human in the Command Center or by an Agent on any door. |

A later Revision reopens an Approved, Rejected or Closed Design Review (`in_review`).

### Close

| From | Effect |
|---|---|
| `in_review` | The pending Revision's Round ends `cancelled`, with `cancelled_by: human` or `agent` (who closed). Status `closed`. |
| `open` | Status `closed`. |
| `approved`, `rejected`, `closed` | **No-op.** Returns the current status. |

Close keeps Comment Drafts; they go out with the next Revision's Send if one comes.

### Forget Agent

Forget Agent cancels the session's pending Revision Rounds (`cancelled_by: human`), like its other Rounds. Its Design Reviews stay: each becomes `open`, and any session may continue it.

## Lifecycle of a Revision

```mermaid
stateDiagram-v2
  [*] --> pending: review submit (Design Review → in_review)
  pending --> pending: Supersede (same Revision number, Draft carried)
  pending --> answered: Human sends (→ approved / rejected / open)
  pending --> dismissed: Human dismisses (→ open)
  pending --> redirected: Human redirects (→ open)
  pending --> cancelled: Agent cancel, Forget Agent (→ open) or Close (→ closed)
```

- **A Revision only waits.** It has no Unanswered Policy, so it never Locks and never expires. The document has no `policy` field; the Hub refuses `apply_recommended` and `cancel` on a Revision.
- **One pending Revision per Design Review.** A new Revision while one is pending, from any session and without `supersedes`, fails `revision_pending` (409) with the pending `round_id` and its `callsign`.
  - **No idempotency key:** a retried submit gets `revision_pending` naming the Round the first attempt made, and the Agent collects it with `wait`. A retried *first* Revision has no id to collide on and starts a second Design Review; the Agent closes the stray one with `review close`.
- **Supersede** changes your own pending Revision: submit a complete document with `supersedes: <round id>`.
  - The Hub checks that the old Round is a pending Revision of the same Design Review from the same session. Another session's Revision fails `not_found`; an ended one fails `round_ended` with its Outcome; a plain Round fails `invalid_round` at `/supersedes`.
  - The old Round ends `cancelled` (`cancelled_by: agent`, `superseded_by`). The new one takes its place in the Feed and keeps its **Revision number**.
  - The Round Draft (Verdicts, Pick, scores, Round note) carries over. Comment Drafts are on the Design Review and are untouched. The new document's `carry` **replaces** the old one in full.
  - `design_review_id` may be left out (it comes from the old Round); if given, it must match.
- **After Send** the next Revision is a new Round, number `n+1`, naming the same Design Review. Open Comments carry forward from the record.
- **Outcomes per Revision:**

| Outcome | Design Review | Round Draft (Verdicts, Pick, scores) | Comment Drafts | Pending Carry | Answer `design` |
|---|---|---|---|---|---|
| `answered` | `approved`, `rejected` or `open` | Sent | Sent; get ids | Applied | the value below |
| `dismissed`, `redirected` | `open` | Kept as **Not sent** | Stay on the Design Review | Dropped: the Comments stay open and must be carried again | `null` |
| `cancelled` (Agent, Forget Agent) | `open` | Not sent | Stay | Dropped | `null` |
| `cancelled` (Close) | `closed` | Not sent | Stay | Dropped | `null` |
| `cancelled` (superseded) | stays `in_review` | Carried to the new Revision | Stay | Replaced by the new `carry` | `null` |

After a `null` `design`, the Agent reads the open Comments with `review show`.

## Feedback

### Comments

- **A Comment sits on one page × state** of the Design Review, with an optional variant. A thread is the Comment plus its history. Threads are listed per page × state. A remark about the whole Revision is the Round `note`.
- **Context stamped on every Comment:** page, state, variant, the viewport it was written at (`1440`, `834` or `390`), the theme (`light` or `dark`), the Revision, and for Dev-server sources the HMR generation. Comments are shared across viewports and themes.
- **Variants:** a Comment on a variant follows that variant id while later Revisions still have it; otherwise it shows on the only or first design, and its `variant` stays the original id.
- **A page × state that disappears** from a later Revision keeps its open Comments, listed under **Page removed**. They are never dropped and still go to the Agent.
- **Ids** are given at Send, in sequence per Design Review (`c1`, `c2`, …). After Send, a Comment's text is fixed.

**Statuses and who changes them** (each change records who and in which Revision, as a thread entry):

| Status | Set by | Thread `action` |
|---|---|---|
| `open` | A new Comment (`comment`); the Human's **Reopen** of a resolved or declined Comment, with a reason (`reopened`) | `comment`, `reopened` |
| `resolved` | The Agent's Carry `resolved`, or the Human resolving their own Comment | `resolved` |
| `declined` | The Agent's Carry `declined`, shown as "Agent declined: <note>" | `declined` |
| `withdrawn` | The Human withdrawing their own Comment | `withdrawn` |

- An Agent Carry `reply` leaves the Comment open and adds a `reply` entry ("Agent asks").
- **No plain Reply.** To answer a `reply`, or to add to an open Comment, the Human writes a new Comment on the same page × state.

### Carry (the resolve loop)

- **The Agent's word resolves.** In its next Revision the Agent sends one `carry` entry per Comment it addressed: `{comment, disposition: "resolved" | "declined" | "reply", note}`. Comments left out stay open.
- **A Carry takes effect on Send.** While pending it shows as "Agent says resolved/declined" (or "Agent asks") with the note. The Human may **Reopen** it in the Draft, with a reason, before Send; the Comment then stays open with `change: "reopened"`.
- A Revision that ends without Send leaves the Comment open, so the Agent carries it again. A Supersede replaces the pending `carry` in full.
- An unknown id, an id already closed, or the same id twice fails `invalid_round` at `/carry/<i>/comment`.

### Verdicts

- **Per page × state:** `approve`, `reject` or none. It does **not** wait on open Comments: a page × state counts as approved when its latest Verdict is `approve` ("approved with changes"). "N of M approved" counts page × states of the latest Revision.
- **Carried forward:** a Verdict stays, shown as "Approved in Rev 2", unless the Agent lists that page × state in `changed`, which resets it to "Not reviewed (changed)" (`verdict: null`).
- **`verdict_revision`** records the Revision the Verdict was given on; a carried Verdict keeps pointing there. The Revision it was given on gets `got_approve` when it is an Approve.
- **Overall Verdict:** optional and independent. `approve` → `approved`, `reject` → `rejected`, even with rejected page × states or open Comments; those Comments still go to the Agent in that Answer, as changes to make without another look. None → `open`.

### Pick

Only on a Revision with `variants`: `{variant: "B"}`, `{mix: ["A", "B"], note}` (at least two variants and a note), or none. An overall Approve may come with a mix; the Agent then builds the mix without another Revision. `recommended` marks the Agent's variant and is never preselected.

### Rubric and scores

- **The Agent defines the Rubric on each Revision:** `{scale: {min, max, labels?}, criteria: [{id, label, detail?}]}`. `min` and `max` are integers within 0–10 with `min < max`; `labels` maps scale values to words (`{"1": "Poor", "5": "Great"}`). A Revision without `rubric` has no scores; the Rubric is not carried from an earlier Revision.
- **Scores** are integers within the scale, each optional, each with an optional note.
- **What is scored:** without variants, each page × state (`scopes[].scores`); with variants, each variant once overall (`variant_scores`).

### Drafts

| Draft | Lives on | Written when | Fate |
|---|---|---|---|
| New Comments, Reopens, Withdrawals | **The Design Review** | Any status, also with no Revision Pending | Autosave, survive reload, dismiss, redirect, cancel, supersede, Close and the gap between Revisions; go out with the next Revision's Send. The Agent sees none of them before. |
| Verdicts, Pick, scores, Round note | **The Revision's Round Draft** | While the Revision is Pending | Carried by Supersede; kept as **Not sent** if the Revision ends without Send. |

The storage of Drafts is in [revision-contents.md](revision-contents.md); the Feed shelf that lists Design Reviews with unsent Comment Drafts is in [design-review-viewer.md](design-review-viewer.md).

### Dev-server sources

Each Comment and Verdict given on a Dev-server source is stamped with the HMR generation the Human saw. The Revision carries the Agent's optional `source_ref`. There is no render snapshot and no warning at Send. A dev server that stops answering after submit is shown to the Human ("Dev server not responding", Retry); the Agent is not told.

## The Revision document (`hermes.round/v2`)

A `hermes.round/v2` document **is** a Revision: no `title`, no `questions[]`, no `policy`, no `idempotency_key` (each refused with `invalid_round`). Other unknown fields are ignored, as in v1. No ordinary Questions ride along; ask them in a plain v1 Round.

| Field | Req | Notes |
|---|---|---|
| `schema` | ✓ | `"hermes.round/v2"` |
| `source` | ✓ | `{path}` or `{url}`, below. |
| `design_review_id` | | `dr_…`. Leave out to start a new Design Review. |
| `review_title` | Rev 1 | Plain text, ≤ 120. Later it renames the Design Review. |
| `context` | | Markdown, ≤ 16 KiB, raw HTML stripped: what changed. |
| `variants` | | 2–4 `{id, label}` at Revision level. Ids are case-sensitive (`^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$`); labels ≤ 80. Requires `pages`. |
| `pages` | | `[{id, label?, states: [{id, label?, target \| targets}]}]`, below. |
| `changed` | Rev ≥ 2 | `[{page, state}]`; `[]` means nothing changed. A listed page × state resets its Verdict. |
| `carry` | | `[{comment, disposition, note}]`; `note` plain text, ≤ 2,000. |
| `rubric` | | `{scale: {min, max, labels?}, criteria: [{id, label, detail?}]}`, on each Revision. |
| `source_ref` | | ≤ 200, the Agent's ref (for example `a1b2c3d+dirty`). Echoed in the Answer. |
| `recommended` | | A declared variant id. Refused without `variants`. |
| `supersedes` | | Round id of your own pending Revision of this Design Review. |

### Source

| Form | Accepts | Refused |
|---|---|---|
| `{path}` | An absolute path on this Mac: an `.html`/`.htm` file, a bundle folder, a screenshots folder, or a single image. The Hub reads it as the Human's user, on every door, and copies it into Contents at submit ([revision-contents.md](revision-contents.md)). | A relative path: `invalid_round` on HTTP and MCP (the CLI resolves it first). A missing or unreadable path: `source_unreachable`. A single file that is neither HTML nor an image: `unsupported_source`. |
| `{url}` | `http://localhost`, `127.0.0.1` or `[::1]` with a port and a path. The Hub probes it at submit and keeps it as a reference; the Human sees it through the Preview proxy. | A remote host or `https`: `unsupported_source`. No answer to the probe: `source_unreachable`. |

### Pages, states and targets

- **Order is the viewer's order**, and the first page × state is where the viewer opens. Page and state ids follow the v1 id rule (`^[a-z0-9][a-z0-9_-]{0,63}$`); a state id is unique within its page.
- **A target** is relative to the source (the folder, or the dev-server URL) and may carry `?query` or `#hash`. It never starts with `/` or a scheme. A target that resolves outside the folder, or names a missing file, fails `invalid_round` at its pointer.
- **`target`** gives one render for the page × state; in a Revision with variants it is the same render for every variant. **`targets`** maps declared variant ids to renders; an undeclared key fails `invalid_round`, and a variant left out has no render of that page × state.
- **`pages` left out:** one page `main` with state `default`, rendering the file, the folder's `index.html`, the single image, or the URL. A folder without `index.html` fails `invalid_round` at `/pages`.
- **Screenshots:** one image per target. The viewer offers the preset nearest the image's pixel width and no theme toggle ([viewer](design-review-viewer.md)).

### Hub checks beyond the schema

`invalid_round` with `errors[]` (JSON pointer + message) for: a relative path; a missing target; a target or symlink leaving the folder; an unknown or closed `carry` id; `changed` missing on Rev ≥ 2 (also through `supersedes`); `review_title` missing on Rev 1; `recommended` without variants or naming an undeclared one; a `changed` or `targets` key naming an unknown page × state or variant; `scale.min ≥ scale.max` or a `labels` key outside the scale; a v1-only field.

## The Answer (`hermes.answer/v2`)

| Field | Notes |
|---|---|
| `schema` | `"hermes.answer/v2"` |
| `round_id` | The Revision's Round id. |
| `outcome` | `answered`, `dismissed`, `redirected` or `cancelled`. Never `expired`. |
| `message` | Required when `redirected`. |
| `note` | The Human's Round note: a Revision-wide remark. |
| `decided_at` | When the Outcome was reached. |
| `cancelled_by` | `agent` or `human`; only when `cancelled`. |
| `superseded_by` | Only when superseded. |
| `design` | The value below when `answered`; otherwise `null`. |

There is no `questions` map and no `set_by`: only the Human sets a Revision's feedback.

### The `design` value

It carries **this Revision's feedback, every open Comment, and every Comment whose status the Human changed on this Send** (new, reopened, resolved, withdrawn). Comments the Agent closed and the Human did not reopen are left out: the Agent already knows them.

| Field | Notes |
|---|---|
| `design_review_id`, `revision` | The Design Review and this Revision's number. |
| `status` | The Design Review's status after this Send: `open`, `approved` or `rejected`. |
| `source_ref` | Echoed when the Revision gave one. |
| `overall` | `{verdict: "approve" \| "reject" \| null, note: string \| null}` |
| `pick` | `{variant}`, `{mix, note}` or `null`. |
| `variant_scores` | `[{variant, criterion, value, note?}]`; only with variants, else `[]`. |
| `scopes` | Every page × state of this Revision in its order: `{page, state, verdict, verdict_revision, changed, hmr_generation?, scores}`. `verdict_revision` is `null` with no Verdict. `changed` is whether this Revision listed it. `hmr_generation` appears for Dev-server sources when the Verdict was given on this Revision. `scores` is `[{criterion, value, note?}]`, filled only without variants. |
| `comments` | `[{id, status, change, page, state, variant, text, created_revision, viewport, theme, hmr_generation?, thread}]`. `change` is `new`, `reopened`, `resolved`, `withdrawn` or `null` (carried unchanged). `text` is the first entry's text. `thread` is `[{by: "human" \| "agent", revision, action, text}]`, oldest first. |
| `warnings` | `[{code: "root_relative_urls", files}]`, or `[]`. |

```json
{
  "design_review_id": "dr_01jd3k8w2m", "revision": 3, "status": "open", "source_ref": "a1b2c3d+dirty",
  "overall": { "verdict": null, "note": "Close. Fix pricing, then I'll approve." },
  "pick": { "mix": ["A", "B"], "note": "A's layout with B's colours" },
  "variant_scores": [ { "variant": "A", "criterion": "hierarchy", "value": 4, "note": "CTA reads first" } ],
  "scopes": [
    { "page": "pricing", "state": "annual", "verdict": "reject", "verdict_revision": 3, "changed": true, "scores": [] },
    { "page": "home", "state": "default", "verdict": "approve", "verdict_revision": 2, "changed": false, "scores": [] }
  ],
  "comments": [
    { "id": "c7", "status": "open", "change": "new", "page": "pricing", "state": "annual", "variant": "B",
      "text": "Make the Pro CTA the primary button.", "created_revision": 3, "viewport": 834, "theme": "dark",
      "thread": [ { "by": "human", "revision": 3, "action": "comment", "text": "Make the Pro CTA the primary button." } ] }
  ],
  "warnings": []
}
```

The full document, with a reopened and a withdrawn Comment, is [`answer-v2-answered.json`](examples/answer-v2-answered.json).

### The `REVIEW` document

`review show` and `review close` return `{design_review_id, title, status, latest_revision, pending: {round_id, revision, callsign} | null, scopes: [{page, state, verdict, verdict_revision}], comments}`. `scopes` are the latest Revision's; `comments` are every open Comment in the Answer shape (`change` is `null`). Closed Comments and unsent Drafts are left out. Schema: `answer.v2.schema.json#/$defs/Review`.

## The door

Revisions have their own door on every transport. Plain Rounds stay `hermes.round/v1` through `ask` and `POST /v1/rounds`, which refuses a `kind: design` Question (`invalid_round`). `wait`, `cancel`, `inbox`, `watch` and events work on Revision Rounds as on any Round and deliver v1 and v2 Answers side by side; readers branch on `schema`.

### CLI

```
hermes-hub review submit <path|url> [--manifest <file|->] [--review <dr-id>] [--supersedes <round-id>]
                         [--title <review title>] [--source-ref <ref>] [--no-wait] [--out <file>] [identity]
hermes-hub review show <dr-id> [--out <file>] [identity]
hermes-hub review close <dr-id> [identity]
```

- **Positional source:** an argument starting with `http://` or `https://` is `{url}` (the Hub refuses `https`); anything else is `{path}`, resolved against the CLI's cwd. The document the Hub receives is always absolute.
- **Flags vs the manifest:**

  | Carried by | Fields |
  |---|---|
  | Positional and flags | `source`, `design_review_id` (`--review`), `supersedes`, `review_title` (`--title`), `source_ref` (`--source-ref`) |
  | `--manifest <file\|->` (JSON, `-` for stdin) | `context`, `variants`, `pages`, `changed`, `carry`, `rubric`, `recommended` |

  A field given in both places is a usage error (exit 2). The CLI adds `schema`. A first Revision of one file needs no manifest: `review submit /abs/page.html --title Pricing`.
- **Waiting** works like `ask`: the default waits in a loop of 25 s long-polls, `--no-wait` prints only `ROUND`, and `--out` writes the Answer.
- **`identity`** is the usual `--label` (or `HERMES_LABEL`), as on `ask`.

**Output (line markers):**

```
ROUND r_49ynqmrzj22j http://127.0.0.1:<port>/rounds/r_49ynqmrzj22j design_review=dr_01jd3k8w2m revision=3
WARN root_relative_urls 2 files: topo/pricing.html, topo/index.html · use relative URLs (Vite base: './')
ANSWER {"schema":"hermes.answer/v2","round_id":"r_49ynqmrzj22j","outcome":"answered",...}
REVIEW {"design_review_id":"dr_01jd3k8w2m","title":"Pricing","status":"open",...}
ERROR revision_pending r_ev77c7m0mqw8 CLAUDE·acme-site · a Revision of dr_01jd3k8w2m is pending
```

- `ROUND` is printed as soon as the Revision is accepted. `WARN` goes to stderr, after `ROUND`.
- `ANSWER` is one line when the Revision ends, also written to `--out`.
- `REVIEW` is one line for `show` and `close`, also written to `--out` (`show`).
- Errors print `ERROR <code> <message>`.

**Exit codes:** `0` for any ended Revision, whatever its Outcome, and for `show` and `close` (a no-op close included). `2` usage; `3` `hub_unavailable`; `4` rejected, now including `revision_pending`, `source_unreachable` and `unsupported_source` (and `not_found` for an unknown Design Review); `5` `unknown_session`, `forbidden` or `auth_required`.

### HTTP (reference)

Every route needs the `Hermes-Session` header.

| Operation | Request | Success |
|---|---|---|
| submit | `POST /v1/revisions` (body: `hermes.round/v2`) | `201 {round_id, url, status: "pending", design_review_id, revision, warnings[]}` |
| show | `GET /v1/design-reviews/{id}` | `200` `REVIEW` |
| close | `POST /v1/design-reviews/{id}/close` | `200` `REVIEW` with the resulting status |
| get / wait | `GET /v1/rounds/{id}?wait=25` | `{status: "pending", next_deadline: null}`, or the `hermes.answer/v2` |
| cancel | `POST /v1/rounds/{id}/cancel` | `200` with the Answer (`cancelled`, `design: null`); the Design Review becomes `open` |
| hub info | `GET /v1/hub` | `schemas: ["hermes.round/v1", "hermes.round/v2"]`; `limits` gains `revision_file_bytes`, `revision_bytes`, `revision_files` |

- Each submit route takes one schema: a `hermes.round/v1` body on `/v1/revisions`, or a `hermes.round/v2` body on `/v1/rounds`, fails `unsupported_schema` with `supported` naming the route's own. A Hub without Design Reviews answers `unsupported_schema` to v2.
- There is no `200` replay: Revisions have no idempotency key.
- **Delivery:** an ended Revision counts as Delivered when its Answer is returned by `wait`, `inbox`, events or MCP Tasks. Reading a Design Review through `show` does **not** count as Delivered.

### MCP

Both hosts (the stdio shim and `/mcp`) serve the same tools. Both pass `source.path` to the Hub, which reads it; `/mcp` is loopback-only, so every path names a file on this Mac. A relative path fails `invalid_round`, as there is no cwd.

| Tool | Input | Behaviour |
|---|---|---|
| `hermes_review` | `{revision: <hermes.round/v2>}` | Like `hermes_ask`. With Tasks: returns a task (`taskId` = Round id); `tasks/get` completes with the v2 Answer; `tasks/cancel` cancels the Revision and the Design Review stays Open. Without Tasks: blocks up to 50 s, then returns `{status: "pending", round_id, design_review_id, revision}` and hands off to `hermes_wait`. Without a `revision` object: `invalid_round`. |
| `hermes_review_show` | `{design_review_id}` | show; the `REVIEW` document. |
| `hermes_review_close` | `{design_review_id}` | close; the `REVIEW` document. |

Without a `design_review_id`, `show` and `close` fail `not_found`. `hermes_ask`'s description gains one line: **"For HTML/UI designs use hermes_review."**

**`hermes_review` description** (≤ 2 KiB):

> Ask the Human to review HTML/UI designs (one Revision of a Design Review) and wait for feedback. Use it whenever the Human must see rendered UI; never put designs in hermes_ask. revision (hermes.round/v2):
> - source: {path: an absolute path on this Mac to an .html file, a bundle folder or screenshots} or {url: http://localhost:PORT/…}
> - review_title: required on the first Revision
> - design_review_id: from an earlier Answer or hermes_review_show; omit it to start a new Design Review
> - context: what changed
> - variants: [{id,label}]
> - pages: [{id,label,states:[{id,label,target|targets:{variant:target}}]}], with targets relative to the source plus ?query/#hash; the first opens first
> - changed: [{page,state}], required from Rev 2 ([] = none)
> - carry: [{comment,disposition:resolved|declined|reply,note}] for comments you addressed
> - rubric: {scale:{min,max},criteria:[{id,label}]} on each Revision
> - source_ref; recommended (your variant); supersedes (your own pending round_id)
>
> Bundles use relative URLs (Vite base './'). Theme with prefers-color-scheme: the viewer's Light/Dark toggle drives it; nothing sets [data-theme] or .dark. Storage is memory-only and resets on every load. Returns like hermes_ask, an Answer with design {…}: act on every open comment. Errors: revision_pending (hermes_wait on its round_id, or supersede your own), source_unreachable, unsupported_source, too_large (path), invalid_round (pointer).

`hermes_review_show`: "The Design Review's status, pending Revision, verdicts and every open comment. Use it when you resume without the last Answer." `hermes_review_close`: "End a Design Review without a verdict when the work is abandoned. Cancels its pending Revision; a no-op once Approved or Rejected."

### Errors (every door)

New and changed codes; the rest are in [transports.md](transports.md).

| `code` | HTTP | When | Extra |
|---|---|---|---|
| `revision_pending` | 409 | A Revision of this Design Review is pending, from any session. Supersede works only on your own. | `round_id`, `callsign` |
| `source_unreachable` | 422 | The path is missing or unreadable, or the dev server doesn't answer the probe. | `pointer`, `source` |
| `unsupported_source` | 422 | A remote or `https` URL, or a single file that is neither HTML nor an image. | `pointer`, `reason` |
| `too_large` | 413 | Over `revision_file_bytes`, `revision_bytes` or `revision_files` ([revision-contents.md](revision-contents.md)). | `limit`, `pointer`, **`path`** |
| `invalid_round` | 422 | The Hub checks above. | `errors[]` |
| `not_found` | 404 | An unknown Design Review id; superseding another session's Revision. | |

### Warnings

**Root-relative URLs** (`src="/…"`) in a stored bundle are accepted with a warning, shown in four places: `warnings[{code: "root_relative_urls", files}]` in the submit response, the CLI `WARN` line, `design.warnings[]` in the Answer (so Agents on MCP Tasks see it), and a banner for the Human on the Feed card and in the viewer.

## Hub Skill

`SKILL.md` gains a short **§"Design Reviews"** (when, the commands, the rules). A new **`references/design-review.md`** covers every v2 field, four examples (one file, a bundle with variants, a dev server, screenshots), the v2 Answer and the errors. Claude Code learns the same from the `hermes_review*` descriptions. Details in [hub-skill.md](hub-skill.md).

- **When:** a Design Review whenever the Human must look at rendered UI to decide (layout, style, variants, flows). A plain Round with an image Attachment is only context for a non-visual decision.
- **Commands:** `review submit` as a background job, with the same never-poll rules as `ask`; `--supersedes` to change your own pending Revision; `review show` when you resume without the last Answer; `review close` when the work is abandoned.
- **Rules:**
  - Bundles use relative URLs (Vite `base: './'`, no absolute `assetPrefix`).
  - Don't pin the HMR host (`server.hmr.clientPort` or `host`).
  - **Theme with `prefers-color-scheme`: the viewer's Light/Dark toggle drives it. Nothing sets `[data-theme]` or `.dark` on your page. Storage is memory-only and resets on every load.** So show states with `?query`/`#hash` targets, never with saved state.
  - One page × state per target. A variant is a whole alternative, not a toggle inside a page.
  - Carry every Comment you addressed, list `changed`, and re-send the Rubric on each Revision.
  - Act on every open Comment in the Answer.
  - Use absolute paths, and keep secrets out of the folder you name.
- **Not taught:** no `data-review-id` rule (pins are deferred); nothing about a dev server going down (the Agent is not told).

## In the log and the Feed

- **Log** ([answered-log.md](answered-log.md)): each ended Revision is an entry titled `<review> · Rev n`, with its Verdicts, Pick and score summary. Search indexes the review title, the Human's Comments, Carry notes and notes, never Contents.
- **Feed** ([design-review-viewer.md](design-review-viewer.md), [command-center.md](command-center.md)): Revisions follow the Round rules (arrival order; a Supersede takes its predecessor's place). A new Revision notifies like a new Round, with no Lock notice. Comment Drafts on an Open Design Review sit in the Feed shelf and never notify. Standby counts Revisions as Pending Rounds.

## Changes to other specs

- **[round-schema.md](round-schema.md):** a v2 section points here; `/v1/rounds` refuses `kind: design`; `round.schema.json` is unchanged (it already admits only the four v1 kinds).
- **[round-lifecycle.md](round-lifecycle.md):** Revisions only wait, one may be pending per Design Review (`revision_pending`), Supersede keeps the Revision number and replaces the Carry, a Carry applies on Send, `show` is not delivery.
- **[transports.md](transports.md):** the `review` commands and markers, `POST /v1/revisions` and the Design Review routes, the three MCP tools and the `hermes_ask` line, `GET /v1/hub` schemas and limits, the new error codes, `path` on `too_large`.
- **[hub-skill.md](hub-skill.md):** the outline gains §"Design Reviews" and `references/design-review.md`, with #54's theme line.
- **[answered-log.md](answered-log.md):** Revision entries, search, Copy as Markdown and Export JSON for Revisions; pruned Contents are an exception to "forever".
- **ADR 0001** as amended by ADR 0003 and ADR 0004: no ordinary Questions alongside a Revision, Comments carried by page × state, Comment Drafts on the Design Review.

## Left to other tickets / Not in v1

- **Contents, caps, serving, the Preview proxy, pruning, backups, the Storage shim:** [revision-contents.md](revision-contents.md).
- **The viewer, the Board, the Feed card and shelf, keys, notifications:** [design-review-viewer.md](design-review-viewer.md).
- **Not in v1:** element, region, screenshot and text pins (anchors, anchor statuses, Re-pin, the Agent re-point hint, `data-review-id`); thumbnails rendered by the Hub; a visual diff or reopening older renders; Advisor pre-review; Rubric presets kept by the Human; feedback streamed live to the Agent; screenshot capture widths or themes declared in the document.
