# Design Reviews: hermes.round/v2 and hermes.answer/v2, field by field

A **Design Review** is the Human's review of a rendered UI over several **Revisions**. Each
Revision is one `review submit`; the Human looks at it in the viewer, leaves Comments and
Verdicts, and sends. You get one `hermes.answer/v2` per Revision, then submit the next Revision
of the same Design Review until the Human approves or rejects it.

## Submitting

```bash
{{hermes-hub}} review submit <abs path|url> [--manifest m.json] [--review <dr-id>] [--title <title>] --label <label> --out answer.json
```

- The positional is the **source**: an absolute path to an `.html` file, a bundle folder, a
  screenshots folder or one image, or a `http://localhost:PORT/…` dev server. A relative path is
  resolved against your cwd.
- **Flags** carry `review_title` (`--title`, required on the first Revision, renames later),
  `design_review_id` (`--review`, from the last Answer; leave it out to start a new Design
  Review), `supersedes` (`--supersedes <round-id>`) and `source_ref` (`--source-ref`).
- **`--manifest m.json`** (or `-` for stdin) carries the rest: `context`, `variants`, `pages`,
  `changed`, `carry`, `rubric`, `recommended`. A field given both as a flag and in the manifest
  is a usage error; so are `schema` and `source` in the manifest.
- It prints `ROUND <round-id> <url> design_review=<dr-id> revision=<n>` at once, then
  `ANSWER {…}` when the Human sends, and writes the Answer to `--out`. Same rules as `ask`:
  background job, never poll.
- `WARN root_relative_urls …` on stderr means some files use `/…` URLs that won't load: switch
  them to relative URLs and say so in the next Revision.

## Manifest fields

| Field | Required | Notes |
|---|---|---|
| `context` | | Markdown, at most 16 KiB: what this Revision changed and why. |
| `variants` | | 2–4 `{id, label}`. Ids are case-sensitive (`^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$`), labels at most 80 characters. Needs `pages`. |
| `pages` | | `[{id, label?, states: [{id, label?, target \| targets}]}]`. The first page × state is where the viewer opens. Ids follow `^[a-z0-9][a-z0-9_-]{0,63}$`. |
| `changed` | from Rev 2 | `[{page, state}]` you changed since the last Revision; `[]` when nothing changed. A listed page × state loses its Verdict. |
| `carry` | | `[{comment, disposition, note}]`, one per Comment you addressed: `resolved`, `declined` (with your reason) or `reply` (a question back). `note` is plain text, at most 2,000 characters. |
| `rubric` | | `{scale: {min, max, labels?}, criteria: [{id, label, detail?}]}`, integers 0–10 with `min < max`; `labels` maps values to words. Send it on **every** Revision that should be scored; it is not carried over. |
| `recommended` | | Your variant id. Never preselected. |

**Targets** are relative to the source (never `/…` or a scheme) and may carry `?query` or
`#hash`. `target` is one render for the page × state (the same for every variant); `targets`
maps variant ids to renders. Leave `pages` out for a single file, a folder with `index.html`, a
single image or a dev server's root: you get one page × state, `main` / `default`.

## Examples

**One file, first Revision:** no manifest needed.

```bash
{{hermes-hub}} review submit /Users/me/billing-ui/design/settings.html --title "Billing settings sheet" --label billing --out /tmp/hermes-billing/answer1.json
```

**A bundle with two variants, Revision 2** (`--review dr_01jd3k8w2m`). The manifest:

```json
{
  "context": "Rev 2. Pricing has an annual toggle, and the Pro CTA is the primary button in both directions.",
  "variants": [
    { "id": "A", "label": "Field Notebook" },
    { "id": "B", "label": "Topographic Survey" }
  ],
  "pages": [
    { "id": "home", "label": "Home", "states": [
      { "id": "default", "targets": { "A": "notebook/index.html", "B": "topo/index.html" } }
    ] },
    { "id": "pricing", "label": "Pricing", "states": [
      { "id": "monthly", "targets": { "A": "notebook/pricing.html", "B": "topo/pricing.html" } },
      { "id": "annual", "label": "Annual billing", "targets": { "A": "notebook/pricing.html?billing=annual", "B": "topo/pricing.html?billing=annual" } }
    ] }
  ],
  "changed": [ { "page": "pricing", "state": "monthly" }, { "page": "pricing", "state": "annual" } ],
  "carry": [
    { "comment": "c1", "disposition": "resolved", "note": "The Pro CTA is the primary button in both variants." },
    { "comment": "c2", "disposition": "declined", "note": "Kept the serif headings: they are the brand type." },
    { "comment": "c3", "disposition": "reply", "note": "Annual price per month, or per year with the saving?" }
  ],
  "rubric": {
    "scale": { "min": 1, "max": 5, "labels": { "1": "Poor", "3": "OK", "5": "Great" } },
    "criteria": [ { "id": "hierarchy", "label": "Clear hierarchy" }, { "id": "legibility", "label": "Legible at 390" } ]
  },
  "recommended": "B"
}
```

```bash
{{hermes-hub}} review submit /Users/me/acme-site/design/pricing-dist --review dr_01jd3k8w2m --manifest /tmp/hermes-pricing/rev2.json --label pricing --out /tmp/hermes-pricing/answer2.json
```

**A dev server, Revision 3.** States come from `?query` and `#hash`, never from saved state:

```json
{
  "pages": [
    { "id": "today", "states": [ { "id": "default", "target": "today" }, { "id": "empty", "target": "today?fixture=empty" } ] },
    { "id": "plan", "states": [ { "id": "week", "target": "plan#week" }, { "id": "error", "target": "plan?fixture=error" } ] }
  ],
  "changed": [ { "page": "plan", "state": "error" } ],
  "carry": [ { "comment": "c5", "disposition": "resolved", "note": "The error now offers Retry and Back to today." } ]
}
```

```bash
{{hermes-hub}} review submit http://localhost:3310/ --review dr_01jd4p7q3x --manifest /tmp/hermes-habit/rev3.json --source-ref "$(git rev-parse --short HEAD)" --label habit --out /tmp/hermes-habit/answer3.json
```

Keep the dev server running until the Answer arrives: the Hub stores nothing from it and frames it
live, so a stopped server shows the Human "Dev server not responding". Leave Vite's
`server.hmr.clientPort`/`host` (and similar pins) unset: they bypass the Hub's HMR bridge, so edits
stop reaching the Human's view.

**Screenshots** (no HTML, e.g. SwiftUI): one image per target. The viewer shows each at the
viewport nearest its pixel width, with no theme toggle.

```json
{
  "context": "SwiftUI, so no HTML: screenshots from the simulator. Light mode only for now.",
  "pages": [
    { "id": "welcome", "states": [ { "id": "default", "target": "welcome.png" } ] },
    { "id": "notify", "label": "Notifications", "states": [ { "id": "default", "target": "notify.png" } ] }
  ]
}
```

```bash
{{hermes-hub}} review submit /Users/me/habit-ios/design/shots --title "Habit app onboarding" --manifest /tmp/hermes-onboarding/rev1.json --label onboarding --out /tmp/hermes-onboarding/answer1.json
```

## Design phase: an app's own server

Use this when the designs live in the app's repo and are served by the app's own HTTP process on
this Mac. The Hub is the review tool; the app builds none of its own.

1. **Serve** the design folder on a free loopback port, in the background, and keep it running
   for the whole Design Review: `python3 -m http.server 8123 --bind 127.0.0.1` from the folder,
   or the app's own `vite`/`next dev`. Only `http://localhost`, `127.0.0.1` or `[::1]` URLs with
   a port are accepted.
2. **List every page** in the manifest, one target per page × state. The viewer frames only the
   targets you declare, so a page missing from `pages` cannot be reviewed:

   ```json
   {
     "context": "Checkout redesign, Rev 1: cart and payment.",
     "pages": [
       { "id": "cart", "label": "Cart", "states": [
         { "id": "default", "target": "cart.html" },
         { "id": "empty", "label": "Empty cart", "target": "cart.html?state=empty" }
       ] },
       { "id": "payment", "label": "Payment", "states": [ { "id": "default", "target": "payment.html" } ] }
     ]
   }
   ```

3. **Submit** as a background job:
   `{{hermes-hub}} review submit http://localhost:8123/ --title "Checkout" --manifest /tmp/hermes-checkout/rev1.json --source-ref "$(git rev-parse --short HEAD)" --label checkout --out /tmp/hermes-checkout/answer1.json`.
   The Human steps through the pages, comments on each page × state, and sends once: the
   Answer's `design.comments` holds every open Comment with its `page`, `state` and `text`.
4. **Execute** every open Comment in the app's repo. The server keeps serving the edited files.
5. **Next Revision** with `--review <dr-id>`: the same `pages`, `changed` listing each page ×
   state you touched, and one `carry` per Comment (`resolved`, `declined` with the reason, or
   `reply`). Repeat until `design.status` is `approved` or `rejected`, then stop the server.

## The Answer (hermes.answer/v2)

`outcome` is `answered`, `dismissed`, `redirected` (follow `message`) or `cancelled`; never
`expired`. `note` is the Human's remark on the whole Revision. When answered, `design` holds:

- `status`: the Design Review after this Send. `approved` or `rejected` ends it; `open` means
  changes requested: submit the next Revision with `--review`.
- `overall`: `{verdict: approve | reject | null, note}`.
- `scopes`: every page × state, with its `verdict` and `verdict_revision` (a Verdict from an
  earlier Revision carries over until you list that page × state in `changed`), whether you
  `changed` it, and its `scores` (without variants).
- `pick`: `{variant}` or `{mix, note}` (build the mix: combine as the note says) or `null`.
- `variant_scores`: `[{variant, criterion, value, note?}]` with variants.
- `comments`: every open Comment plus every Comment the Human changed on this Send. `change` is
  `new`, `reopened` (your fix didn't land), `resolved`, `withdrawn`, or `null` (still open,
  unchanged). `thread` is the conversation, oldest first.
- `warnings`: fix any `root_relative_urls`.

```json
{
  "schema": "hermes.answer/v2",
  "round_id": "r_49ynqmrzj22j",
  "outcome": "answered",
  "decided_at": "2026-11-29T16:20:00.000Z",
  "design": {
    "design_review_id": "dr_01jd3k8w2m", "revision": 3, "status": "open", "source_ref": "a1b2c3d",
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
}
```

**Act on every open Comment.** In the next Revision, `carry` each one you addressed and list
every page × state you touched in `changed`. A page × state with an Approve and
`changed: false` is done. An overall Approve with a `pick.mix` means: build the mix, no
further Revision needed.

## show and close

- `{{hermes-hub}} review show <dr-id>` prints `REVIEW {…}`: the status, the pending Revision (if
  any), each page × state's Verdict and every open Comment. Use it when you resume without the
  last Answer, or after a `design: null` Answer (dismissed, redirected, cancelled).
- `{{hermes-hub}} review close <dr-id>` ends the Design Review without a verdict when the work is
  abandoned, and cancels its pending Revision. A no-op once approved or rejected.

## Errors

| `code` | Do |
|---|---|
| `revision_pending` | A Revision of this Design Review is already pending (`round_id`). Wait on it (`{{hermes-hub}} wait <round-id>`), or, if it is yours, replace it with `--supersedes <round-id>`. |
| `source_unreachable` | The path is missing or unreadable, or the dev server didn't answer. Fix the source. |
| `unsupported_source` | A remote or `https` URL, or a single file that is neither HTML nor an image. |
| `too_large` | Over a Revision cap (`limit`); `path` names the file. Leave build caches and media out of the folder. |
| `invalid_round` | Fix each `errors[].pointer`: a missing target, a target leaving the folder, an unknown or closed `carry` id, `changed` missing from Rev 2, `review_title` missing on Rev 1, an undeclared variant, a bad Rubric scale. |
| `not_found` | Unknown Design Review id, or you superseded another session's Revision. |
