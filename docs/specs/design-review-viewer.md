# Design Review viewer (v1)

Status: **confirmed by the Human on 2026-11-29**, tickets [How should the Command Center Design Review viewer look and behave?](https://github.com/jazhou-adobe/hermes-hub/issues/54) (resolution and [ADR 0005](../adr/0005-design-theme-and-frame-injection.md)), with the viewer effects of [#52](https://github.com/jazhou-adobe/hermes-hub/issues/52) ([ADR 0003](../adr/0003-design-review-feedback-v1.md)), [#53](https://github.com/jazhou-adobe/hermes-hub/issues/53) ([ADR 0004](../adr/0004-design-review-door-round-v2.md)), [#47](https://github.com/jazhou-adobe/hermes-hub/issues/47) and the fog defaults of [#55](https://github.com/jazhou-adobe/hermes-hub/issues/55). Terms follow `GLOSSARY.md`.

- **Evidence:** the throwaway prototype on branch [`prototype/design-review-viewer`](https://github.com/jazhou-adobe/hermes-hub/tree/prototype/design-review-viewer/prototype/design-review-viewer) (Rail, Sheet and Board layouts; the Human chose **Rail with Board as an overview toggle**) and its probes ([RESULTS.txt](https://github.com/jazhou-adobe/hermes-hub/blob/prototype/design-review-viewer/prototype/design-review-viewer/probe/RESULTS.txt), [RESULTS-inherit.txt](https://github.com/jazhou-adobe/hermes-hub/blob/prototype/design-review-viewer/prototype/design-review-viewer/probe/RESULTS-inherit.txt)), measured in Chrome 158 and WebKit 26.5. Not run on a physical iPad or in Hermes Hub.app [INFERENCE: same WebKit].
- **Builds on:** [design-review.md](design-review.md) (the model, Comments, Verdicts, the Answer), [revision-contents.md](revision-contents.md) (Contents, `/r/<token>/`, the Preview proxy, the Storage shim), [command-center.md](command-center.md) (the shell, the Feed, keys, notifications) and [security.md](security.md) (the sandbox).

This spec covers **behaviour only**: layout, states, actions and keys. Visuals come from the design system.

## Routes and entry points

| Route / place | Shows |
|---|---|
| **`/reviews/<dr_id>`** | The viewer. It always shows the **latest Revision** of the Design Review, whatever its status. |
| `/rounds/<id>` of the latest Revision | Opens the viewer on that Design Review (`/reviews/<dr_id>`). |
| **Design Reviews** page `/reviews` (side nav) | Every Design Review: title, status (In review / Open / Approved / Rejected / Closed), latest Revision, "N of M pages approved", open Comments, Draft count. Sorted by last activity. A row opens `/reviews/<dr_id>`; a Closed row also carries **Delete** (see [Send, Dismiss, Redirect, Close review](#send-dismiss-redirect-close-review)). |
| Feed card | A pending Revision's compact card (command-center spec), with **Open viewer** and page × state chips that open the viewer on that page × state. |
| Feed shelf | Design Reviews with unsent Drafts (see [Drafts](#drafts)). |

An unknown `dr_id` shows the Command Center's not-found state.

## Layout: Rail

- **Left column, pages:** grouped by page in the Revision's `pages[]` order. The column header shows **"N of M pages approved"**. Each page heading shows the page's Verdict word ("Approved", "Approved in Rev 2", "Rejected", "Not reviewed", "Not reviewed (changed)", "N of M states approved"); under it, each state shows its open-Comment count and a "changed" mark when listed in `changed[]`. A **"Page removed"** group lists page × states that a later Revision no longer has but that still hold open Comments. The **◂** button in its header (or `p`) folds the column to a strip at the edge; the strip's **▸** unfolds it.
- **Centre, the stage:** the frame under the toolbar.
- **Right, the feedback rail**, with three tabs:

| Tab | Holds |
|---|---|
| **This page/state** | Its page's Verdict (approve / reject / clear, for every state of the page), its scores (Revisions without variants), its threads, its Drafts and the composer |
| **Overall** | The overall Verdict, the Pick, the score grid and the Round note |
| **History** | Earlier Revisions' feedback (see [History](#history)) |

- **The action bar** sits at the bottom of the feedback rail: **Send**, **Dismiss**, **Redirect** and **Close review**, all acting on the same Round Draft as the Feed card. It shows only while a Revision is Pending; on an Open, Approved or Rejected Design Review only **Close review** remains, and on a Closed one **Delete review** takes its place.
- **The rail folds** with the **▸** button beside its tabs (or `]`) to a strip at the right edge, so the stage takes its width; the strip's **◂** or `c` unfolds it. While it is folded and a Revision is Pending, the toolbar carries **Send**.
- **The head** is one line: the status word, the callsign, `<review title> · Rev n`, and the source (path or URL) with `source_ref` when given, truncated with the full text on hover. **Context** opens the Revision's `context` (Markdown) in a panel under it.

## Layout: Board

- **`b`** (or the toolbar's Board toggle) swaps the stage for the Board; `b` again returns to Rail.
- **One tile per page,** or per page × variant when the Revision has variants, in `pages[]` order, showing the page's first state. Each tile is labelled with its page (and variant), its page Verdict word and the open-Comment count across its states.
- **Live, lazy tiles:** each tile is a live frame, loaded when it scrolls into view. **At most 8 tiles are live at once.** A tile scrolled out of view unloads to a placeholder (its label and "Scroll to load"), and reloads when it comes back. When more than 8 are in view, the 8 nearest the top stay live.
- **Clicking a tile** opens that page's first state (and variant) in Rail.
- The Hub renders **no thumbnails** in v1; the Board uses the same frames as Rail, at the current viewport preset, scaled to the tile.

## Toolbar

| Control | Behaviour |
|---|---|
| **Viewport** | Presets **1440**, **834** and **390** set the frame's **width only**. The frame fills the stage height and the design scrolls inside it. |
| **Fit / 100%** | **Fit** (the default) scales the frame to the stage width and shows the percentage. **100%** shows it unscaled, with horizontal scroll if wider. |
| **Theme** | **Light**, **Dark** or **System** (see [Theme](#theme)). |
| **Variants** | **Side by side** (the default): two variants in one row, a 2×2 grid for 3 or 4. **One at a time:** one frame with A–D chips. **⤢** on a variant opens it full screen. The `recommended` variant carries a marker; it is never preselected. |
| **Full screen** | `f` or the toolbar button; `Esc` leaves. |
| **Board** | Toggles Rail and Board (`b`). |

The viewport and theme in effect when the Human writes a Comment or sets a Verdict are recorded on it (`viewport`, `theme`, design-review spec). Comments are shared across viewports and themes.

## Theme

ADR 0005.

- The viewer sets **`color-scheme: light`** or **`color-scheme: dark`** on the `<iframe>` element, always explicitly. The design follows `prefers-color-scheme`; a change fires the media query's `change` event, so the design re-themes without reloading.
- **System** is resolved by the viewer to `light` or `dark` from the Command Center's own `prefers-color-scheme`, and re-resolved when that changes. The viewer never sets `normal` or leaves the value unset: WebKit reads `normal` as light, and an unset value may inherit the Command Center's `color-scheme: dark`.
- Nothing sets `[data-theme]` or `.dark` on a design's page.
- This works the same for stored Contents (opaque sandbox) and for the Preview proxy.

## Frames, injection and popups

- **Stored Contents** are framed from `/r/<token>/…` with `<iframe sandbox="allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox">` (no `allow-same-origin`), matching the `/r/*` CSP `sandbox` header ([security](security.md)). Only the **Storage shim** is injected, and only into Contents HTML ([revision-contents](revision-contents.md)). v1 injects no overlay.
- **Dev-server sources** are framed through the Preview proxy: the viewer calls `POST /cc/previews {round_id}` → `{origin, up, enter_url}` and frames `enter_url` with `<iframe sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox">` ([revision-contents](revision-contents.md)). Nothing is injected and storage works natively.
- **Never `allow-top-navigation`:** a design cannot navigate the Command Center.
- **Popups open outside the sandbox:** `target=_blank` and `window.open` from a design open a new browser tab, unsandboxed by the frame (a `/r/` page opened this way still carries its CSP sandbox header, so it stays opaque). In Hermes Hub.app they open in the default browser ([macos-app](macos-app.md)).

## Page × state navigation

- The viewer opens on the page × state remembered for this Design Review, else the first page × state of `pages[]`.
- `j` / `k` step to the next / previous page × state in the left column's order, skipping "Page removed" entries (which have no render); clicking reaches them.
- A page × state chip on the Feed card opens `/reviews/<dr_id>` on that page × state.

## Threads

- **Threads are listed per page × state**, on its *This page/state* tab. A thread on a variant is labelled with it and shows with that variant; if the latest Revision no longer has the variant, it shows with the only or first design.
- **A thread** is the Comment (id `c1`, `c2`, …) and its history: each entry shows who (Human / Agent), the Revision, the action (comment, resolved, declined, reply, reopened, withdrawn) and the text.
- **Status words:** "Open", "Resolved", "Agent declined: <reason>".
- **Actions:**

| On | Action | Result |
|---|---|---|
| A resolved or declined Comment | **Reopen**, with a reply (required) | Open again and back on the Agent's list; a Draft until Send |
| The Human's own open Comment | **Resolve** or **Withdraw** | Closed by the Human; a Draft until Send |
| An open Comment | (no plain Reply) | To add to it, write a new Comment on the same page × state |

- **"Page removed":** threads of a page × state missing from the latest Revision stay under that group with no render. Open ones still go to the Agent in every Answer; they are never dropped.
- **After Send** a Comment's text is fixed; only its status can change later.

## Carries on a pending Revision

- A pending Revision's Carries show on their threads as **"Agent says resolved"** or **"Agent says declined"**, with the Agent's note. They are **not applied yet**.
- **On Send** each Carry closes its Comment, unless the Human **Reopens** it in the Draft before Send (with a reason).
- An Agent `reply` shows as **"Agent asks"** with the note. The Comment stays open; the Human answers with a new Comment.
- If the Revision ends without Send (Dismiss, Redirect, cancel, expiry, Close), the Carries do not apply and the Comments stay open. A Supersede replaces the pending Carries in full.

## Verdicts, Pick and scores

- **Page Verdict:** approve, reject or none, set on the page's tab or with `a` / `r`. The Human approves a page once all its states are right; the viewer writes the one Verdict on every state of the page, so the Answer's `scopes` still carries one Verdict per page × state. Each Verdict records the Revision it was given on.
  - A Verdict carried from an earlier Revision shows **"Approved in Rev N"** (or "Rejected in Rev N").
  - A state listed in the Revision's `changed[]` resets to **"Not reviewed (changed)"**, and so does its page until the Human decides the page again.
  - A page counts as approved when every state's latest Verdict is approve, whatever Comments are open.
- **"N of M pages approved"** counts pages, in the left column, on the Feed card (whose chips are one per page) and on the Design Reviews page.
- **Overall Verdict** (Overall tab): Approve, Reject or none, optional and independent of the page × state Verdicts. Approve gives Approved, Reject gives Rejected; none leaves the Design Review Open after Send (changes requested). Open Comments still go to the Agent either way.
- **Pick** (Overall tab, only with variants): one variant, or **Mix** of two or more with a note, or none. The `recommended` marker is shown; nothing is preselected. An overall Approve may come with a Mix.
- **Score grid** (only when the Revision has a `rubric`): columns are the Rubric's criteria, with the scale's labels when given.
  - Without variants: one row per page × state (also shown on that page × state's tab).
  - With variants: one row per variant, scored once overall.
  - Each score is optional, an integer within the scale, and may carry a note.
- **Verdicts, the Pick and scores live on the Revision's Round Draft.** They are editable only while that Revision is Pending; on an Open Design Review they are read-only. Supersede carries them to the new Revision; a Revision that ends unsent keeps them as "Not sent".

## Drafts

- **Comments and thread actions** (new Comments, Reopens, Resolves and Withdrawals) are Drafts **on the Design Review**, in any status, Pending Revision or not. They autosave as the Human types (debounced) and survive reload, Dismiss, Redirect, cancel, Supersede and the gap between Revisions. The Agent sees none of them before Send.
- **Each Draft** shows "Draft · goes out with the next Revision's Send", with Edit and Discard.
- **The Feed shelf** sits under the Feed and lists the Design Reviews that hold unsent Drafts and have no Pending Revision: title, status, Draft count, **Open**. Shelf entries are not Rounds: no index entry, no timer, no Send, and they never notify. **Close** (×) hides the shelf in this browser until its contents change (a new Design Review on it, or a Draft added or removed); the Drafts themselves stay.
- A Design Review that is In review has its Drafts counted on its Feed card instead.

## Send, Dismiss, Redirect, Close review

| Action | Needs | Result |
|---|---|---|
| **Send** (`⌘↵`) | A Pending Revision | Sends `hermes.answer/v2` with the Round Draft and every Design Review Draft; applies the Carries not reopened. Immediate and immutable. |
| **Dismiss** | Optional note | Ends the Revision as dismissed. Comment Drafts stay on the Design Review; Verdicts, Pick and scores are kept as "Not sent"; Carries do not apply. |
| **Redirect** | A "do this instead" message | As Dismiss, with the message. |
| **Close review** | Confirmation | Cancels a Pending Revision and ends the Design Review as Closed. |
| **Delete review** | A Closed Design Review; confirmation | `POST /cc/design-reviews/:id/delete` removes it from the Hub: its Revisions' Rounds (and their Answered log entries), Comments, threads, Verdicts and Drafts, and the Contents files no other Revision refers to. Any other status fails `review_not_closed` (409): an Agent may still send the next Revision. Earlier backups keep a copy. The viewer then opens the Design Reviews page. |

- **After Send** the viewer stays on the Design Review (now Open, Approved or Rejected) and a toast offers **Next**: the next pending Revision in Feed order. With none, the toast has no Next.
- The Feed card's action bar does the same on the same Draft.

## History

- The **History** tab lists earlier Revisions, newest first: `Rev n`, its Outcome, its Verdicts, Pick and score summary, the Comments and thread actions sent on it, its Carries and its note.
- **No renders:** `/r/<token>/` of an older Revision stops serving once a newer Revision exists ([revision-contents](revision-contents.md)), so History and an older Revision's `/rounds/<id>` show feedback only.

## Viewer states

| State | Shows |
|---|---|
| **Dev server not responding** | When `POST /cc/previews` returns `up: false` or the frame fails to load: a panel in place of the frame, naming the URL, with **Retry** (repeats `POST /cc/previews`). Comments and Verdicts still work, stamped with the last HMR generation the viewer saw. The Agent is not told. |
| **Screenshots** | A plain `<img>`, one image per target. The presets are limited to the captured widths: in v1 the Hub reads the image's pixel width and the viewer offers only the preset nearest to it (dividing by 1, 2 or 3 for @1x/@2x/@3x captures). The theme toggle is hidden, because a v1 target holds one image (no field names a second theme). |
| **Root-relative URLs** | A banner from `design.warnings[]` (`root_relative_urls`): "N files use root-relative URLs and may not load: a.html, …". Also shown on the Feed card. |
| **Open** (no Revision Pending) | The latest Revision still renders. Verdicts, Pick and scores are read-only. New Comments, Reopens and Withdrawals become Drafts. |
| **Approved / Rejected / Closed** | As Open, with the status in the head. Drafts still work; a later Revision reopens the Design Review. |
| **Page removed** | Its own group with no render; its open Comments are kept and still go to the Agent. |

## Keys

They follow the single-key switch in Settings and never fire in a text field, except `⌘↵`.

| Key | Action |
|---|---|
| `j` / `k` | Next / previous page × state |
| `a` / `r` | Approve / reject the current page (all its states) |
| `c` | Comment on the current page × state (focuses the composer) |
| `v` | Cycle the viewport (1440 → 834 → 390) |
| `t` | Cycle the theme (Light → Dark → System) |
| `b` | Board / Rail |
| `p` / `]` | Hide / show the Pages column / the Feedback rail |
| `f` | Full screen |
| `Esc` | Leave full screen |
| `⌘↵` / `Ctrl↵` | Send |
| `[` / `?` | Side nav / key map, as everywhere |

## Remembered per browser

| What | Scope |
|---|---|
| Viewport preset | Last used, per browser |
| Fit / 100% | Last used, per browser |
| Theme | Last used, per browser; starts at **System** |
| Rail / Board | Last used, per browser |
| Pages column, Feedback rail shown or hidden | Last used, per browser |
| Current page × state | Per Design Review, per browser |

Drafts are not browser state: they are saved to the Hub.

## iPad (touch)

- 44 pt targets.
- The page × state column collapses into a **Pages** button that opens it as a sheet.
- The feedback rail stays.
- With a hardware keyboard `j` / `k` and the other keys still work.

## Changes to other specs

- **[command-center.md](command-center.md):** the compact Feed card, Feed rules and notifications for Revisions, Standby counts, the Design Reviews side-nav entry and the viewer keys.
- **[macos-app.md](macos-app.md):** new windows from frames open in the default browser through a `WKUIDelegate`; subframe navigations that leave the Hub are cancelled silently.
- **[security.md](security.md)** (owner B): the `/r/*` sandbox header and iframe attributes gain `allow-popups allow-popups-to-escape-sandbox`, never `allow-top-navigation`.
- **[hub-skill.md](hub-skill.md)** (owner A): the theme line "Theme with `prefers-color-scheme`: the viewer's Light/Dark toggle drives it. Nothing sets `[data-theme]` or `.dark` on your page. Storage is memory-only and resets on every load."

## Left to other tickets / Not in v1

- **Pins** (element, region, screenshot and text-selection anchors), Re-pin, the Unanchored group, "Pins unavailable" and any in-frame overlay.
- **Thumbnails** rendered by the Hub.
- **Ask advisor** on a Revision.
- **The Sheet layout** from the prototype, kept as reference only.
- Where Drafts and Contents are stored, retention and Prune: [revision-contents](revision-contents.md).
