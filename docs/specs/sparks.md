# Sparks (v1)

Status: **confirmed by the Human on 2026-12-16** (Round `r_d93hrd1vchr2`, which also approved the details the spec filled in and the test seams), ticket [Land the confirmed Sparks spec on main and decompose it into build issues](https://github.com/jazhou-adobe/hermes-hub/issues/77) on the [Sparks map](https://github.com/jazhou-adobe/hermes-hub/issues/68). Decided in:
- charting (Rounds `r_78ga1ay4c9rm`, `r_jjn45x45rd60`, `r_r4vrvcynpb9j`);
- the rescope (`r_96zpwvabm08h`);
- [What exactly does each Handoff form produce: markdown and the agent command?](https://github.com/jazhou-adobe/hermes-hub/issues/75);
- [What do the Sparks screens look like? Preview screens as a Design Review](https://github.com/jazhou-adobe/hermes-hub/issues/76);
- the fog triage of the landing ticket (`r_eq13v0818sd8`).

- **Evidence:** the throwaway prototype on branch [`prototype/sparks-screens`](https://github.com/jazhou-adobe/hermes-hub/tree/prototype/sparks-screens/web/prototype/sparks) holds three variants, and the Human chose **A · Pages** (Design Review `dr_0c7xt3s6ratt`).
- **Builds on:** [command-center.md](command-center.md) (chrome, keys, live updates), [security.md](security.md) (this Mac and other devices), [hub-operations.md](hub-operations.md) (database, migrations, backups) and the [hub-skill](hub-skill.md) `projects.json`.
- **Terms:** `GLOSSARY.md`, section *Sparks*: **Spark**, **Handoff**, **Captured / Handed off / Dropped**.

**What Sparks are.** Agents ask the Human through Rounds; Sparks run the other way. The Human writes down an idea as a Spark: a title, an optional markdown note and an optional project. They keep it until they hand it off to be carried out elsewhere, as markdown or as a ready-to-paste agent command. **The Hub never starts any work and runs no model.** A Spark exists only in the Command Center: no Agent, CLI command or MCP tool reads or writes Sparks.

## Model

### The Spark record (`sp_…`)

| Field | Notes |
|---|---|
| `id` | `sp_` plus 12 lowercase base-36 characters, assigned by the Hub. |
| `title` | One line, 1–200 characters after trimming; newlines are refused. Required. |
| `note` | Markdown, 0–64 KiB (UTF-8). Rendered with the Command Center's markdown renderer (the one Rounds and Attachments use). |
| `project` | A project root (absolute path) or none. Chosen from the Hub's `projects.json` entries. A root that later leaves `projects.json` stays on the Spark and is shown with "not in projects.json". |
| `status` | `captured`, `handed_off` or `dropped` (below). |
| `captured_at` | When it was created. The list is ordered by it, newest first. |
| `updated_at` | Its last change of title, note, project or status. |
| `handoffs` | Its Handoffs, oldest first (below). |

### Status

```mermaid
stateDiagram-v2
  [*] --> captured: Capture
  captured --> handed_off: Handoff
  handed_off --> handed_off: Handoff again
  handed_off --> captured: Set back to Captured
  captured --> dropped: Drop
  handed_off --> dropped: Drop
  dropped --> captured: Restore
  dropped --> [*]: Delete
```

- **Editing** the title, note or project is allowed while Captured or Handed off. It never changes the status. A Dropped Spark is read-only until it is restored.
- **Set back to Captured**, **Drop** and **Restore** keep the Handoff history.
- **Restore** always returns to Captured, even if the Spark had Handoffs.
- **Delete** is allowed only while Dropped and needs a confirm. It removes the Spark and its Handoff history from the Hub (backups keep them until they age out).

### Handoffs

A **Handoff** is recorded every time the Human copies a Spark out from its Handoff menu. Showing the text in the copy-by-hand dialog (below) also counts. Each record is immutable; the history can't be edited or trimmed.

| Field | Notes |
|---|---|
| `at` | When it was copied. |
| `form` | `markdown` or `agent_command`. |
| `agent` | `claude`, `codex` or `omp` for `agent_command`; none for `markdown`. |
| `title`, `note`, `project` | The Spark's values at that moment (the snapshot). |

A Handoff of a Captured Spark makes it Handed off. A Handoff of a Dropped Spark is refused (`spark_dropped`).

## What a Handoff copies

**Markdown** (`form: markdown`), with the parts joined by one blank line and empty parts left out:

```markdown
# <title>

<note>

Project: <project root>
```

**Agent command** (`form: agent_command`): `claude`, `codex` or `omp` with that markdown as the first message of an **interactive** session ([research](https://github.com/jazhou-adobe/hermes-hub/blob/research/handoff-prompt-limits/docs/research/handoff-prompt-limits.md)):

```zsh
claude "$(cat <<'SPARK_k3f9q2'
# <title>

<note>

Project: <project root>
SPARK_k3f9q2
)"
```

- The delimiter is `SPARK_` plus 6 random lowercase base-36 characters, picked fresh for each copy. It is redrawn if a line of the markdown equals it.
- The quoted delimiter keeps `$`, backticks, quotes and backslashes literal in zsh and bash.
- There is **no `cd` and there are no flags** (model, permissions, auto-approve). The Human pastes the command where it should run; the `Project:` line tells the agent where the work belongs.

## Command Center

Layout **A · Pages** from the prototype. Visuals come from the design system. The **Sparks blueprint** is added to `command-center-blueprints.md` with the build, taken from the prototype; gaps the prototype filled with glue go to `web/preview/GAPS.md`.

### Side nav

- A **Sparks** entry between Design Reviews and Answered log, with the **count of Captured Sparks**.
- It needs a Sparks icon (the design system has none; the prototype stood in `file`).

### Sparks list: `/sparks`

- **Page head:** "Sparks", with a count of Sparks shown, and a **Cards | Projects | Table** view switch. Cards is the default; the choice is remembered per browser (local storage), like the Feed's layout switch.
- **Capture field:** at the top. Title only; Enter captures; the new Spark appears at the top of the list as Captured. A hint names `i` for capturing from any page.
- **Filter tray**, as on the Answered log:
  - **status chips** Captured / Handed off / Dropped, with counts. By default Captured and Handed off are on and Dropped is off;
  - **project chips** for each project in use plus **No project**;
  - **search** over titles and notes, matches marked (`mark.hh-match`);
  - "Showing N of M · Clear filters" when filtered.
- **The list:** newest captured first, as cards, cards grouped by project, or a table:
  - **Cards** (default): a responsive grid of equal cards (design review on branch `prototype/sparks-cards`, variant A · Grid). Each card shows:
    - the title, large, up to two lines;
    - about three lines of the note as plain text, its markdown stripped and its lines and list items joined with " · ", or the search snippet with matches marked when searching;
    - the status word;
    - the project's folder name, only when it has one;
    - the captured day ("today", "yesterday", "4 days ago", else "3 Dec");
    - the last Handoff ("Last Handoff · Claude Code command · today"), only when there is one.

    The whole card opens the Spark page; its title is the link and the one keyboard stop.
  - **Projects:** the same cards, grouped by project. Groups follow the project chips' order (roots A–Z, No project last); a project with no matching Spark has no group. Each group has a heading with the project's folder name and its count of Sparks, the root under it, then its cards newest captured first. A card in a group leaves out its project, since the heading names it.
  - **Table:** compact. Each row shows title, project (folder name), status word, and the last Handoff ("Claude Code command · 13 Dec") or "No Handoff yet". A row opens the Spark page.
- **States:**
  - **Has Sparks.**
  - **Empty:** "No Sparks yet.", with the capture field focused.
  - **Filtered empty:** "No Sparks match · Clear filters".
  - **Loading:** skeletons, `aria-busy`.
  - **Offline:** stale banner. Capture and edits are refused with the reason.

### Quick capture: `i` from any page

- An `.hh-dialog` titled "Capture a Spark", with three fields:
  - **Title** (required; Enter captures);
  - **Note** (optional, markdown; `⌘↵` captures from the note);
  - **Project** (optional select of `projects.json` roots, with the root path shown under it).
- Buttons are **Cancel** (Esc) and **Capture Spark**. On capture the dialog closes, focus returns where it was, and a toast "Spark captured" offers **Open**.
- `i` follows the single-key rules: never in a text field, and off when single-key shortcuts are off in Settings.

### Spark page: `/sparks/<id>`

- **Breadcrumbs:** "Sparks / <title>".
- **Head:** the title (editable in place), the status word, captured and updated times, and the actions:
  - **Handoff** (menu button, primary), hidden while Dropped;
  - **Set back to Captured**, only while Handed off;
  - **Drop** while Captured or Handed off;
  - **Restore** and **Delete…** while Dropped.
- **Body:**
  - **Note:** rendered markdown with **Edit note**, which switches to a textarea with Save (`⌘↵`) and Cancel (Esc). An empty note shows "No note".
  - **Details** column beside it: the project select with the root path under it, and the status with its times.
- **Handoff menu:**
  - The three agent commands come first. The agent **this browser used last** leads, marked "Last used" (kept in the browser's local storage). Then the others, in the order Claude Code, Codex, omp. **Copy as markdown** comes last.
  - A preview under the menu shows exactly what the highlighted item copies.
  - Choosing an item copies the text, records the Handoff, and shows a toast: "Claude Code command copied · Handoff recorded".
- **Handoff history:** a table with columns Copied · Form · Project, newest first. Each row has **Show snapshot**, which opens the copied title and note in a full-width row under the entry. When there are no Handoffs it reads "No Handoffs yet. Copy the Spark from Handoff to record the first." While Dropped it reads "Restore the Spark to hand it off."
- **Delete dialog:** an alert dialog, "Delete <title>?" · "It and its Handoff history are removed from this Hub." The safe action "Keep Spark" has focus.
- **Not found:** "No Spark sp_… on this Hub", with a link to Sparks.

### Copying where the clipboard is unavailable

Browsers allow the clipboard only in a secure context. That covers this Mac (`127.0.0.1`) and Hermes Hub.app, but not other devices over plain HTTP ([security.md](security.md)).

When the clipboard write is unavailable or refused, the Command Center opens a **copy-by-hand dialog**: the exact text in a read-only textarea, already selected, with "Copy it with ⌘C (or Ctrl+C)" and **Done**. Showing the dialog records the Handoff, as a copy does.

Capture, edit, Drop, Restore and Delete work on every device.

### Keys

| Key | Action |
|---|---|
| `i` | Capture a Spark (from any page) |

Every other key is unchanged. Inside the dialogs and the note editor, `⌘↵` saves and Esc cancels.

### Live updates

Every change to a Spark (capture, edit, status, Handoff, delete) is pushed on the Command Center's SSE stream as `spark` with `{id, change}`. Every open tab and device then refreshes its list, the Spark page and the nav count in place.

- **Conflicting edits:** if the Spark page is open while another device edits the note, a note being edited is not overwritten. Instead "Changed on another device · Reload" appears above it.
- **Deleted elsewhere:** the open page shows Not found.

## Hub

### Storage

- Two tables in `hub.db`: `sparks` and `spark_handoffs`, plus an FTS5 index over title and note for search. They are added in one migration through `hermes-hub migrate`.
- Sparks are **never pruned**. They ride along in the daily backup, the migrate backup, `hermes-hub backup` and `hermes-hub restore` with no extra work.

### HTTP (Command Center routes, `/cc/*`)

They follow the existing `/cc/*` rules: same origin, the browser guard, Basic auth from other devices ([security.md](security.md)).

| Method and path | Does |
|---|---|
| `GET /cc/sparks?status=&project=&q=` | The list, newest captured first, with counts per status. `status` may repeat; `project=none` means no project. |
| `POST /cc/sparks` `{title, note?, project?}` | Capture. Returns the Spark. |
| `GET /cc/sparks/<id>` | One Spark with its Handoffs. |
| `PATCH /cc/sparks/<id>` `{title?, note?, project?}` | Edit. Refused while Dropped. |
| `POST /cc/sparks/<id>/status` `{to: "captured" \| "dropped"}` | Set back to Captured, Drop and Restore, per the status diagram. |
| `POST /cc/sparks/<id>/handoffs` `{form, agent?}` | Records a Handoff from the stored values and returns it, with the markdown. |
| `POST /cc/sparks/<id>/delete` | Delete, only while Dropped (the same form as `/cc/design-reviews/:id/delete`). |
| `GET /cc/projects` | The `projects.json` roots for the project select (the file `/v1/projects` already serves to the CLI). |

**How copying works:**
- The Command Center builds the copied text itself, from the Spark it shows, with the same rules as the Hub. It writes the clipboard **inside the click**, because Safari drops clipboard access after an `await`.
- Then it posts the Handoff.
- If the post fails, a toast says "Copied, but the Handoff was not recorded · Retry".

**Errors** use the Hub's error shape:

| Error | Status | When |
|---|---|---|
| `invalid_spark` | 400 | A field is invalid; the error names it. |
| `unknown_project` | 400 | The project is not in `projects.json` (only checked on capture or a project change). |
| `spark_not_found` | 404 | No such Spark. |
| `spark_dropped` | 409 | An edit or Handoff of a Dropped Spark. |
| `spark_not_dropped` | 409 | A delete of a Spark that isn't Dropped. |
| `invalid_transition` | 409 | Any other status move. |

## Testing

- **Hub:** engine and HTTP tests beside `test/command-center.test.ts` and `test/answered-log.test.ts`, run against an in-memory database:
  - capture, edit and validation limits;
  - every status transition and refused move;
  - Handoff records and snapshots;
  - search and filters, ordering, delete;
  - SSE `spark` events;
  - the migration and a backup → restore round trip.
- **Copied text:** unit tests of the markdown and agent-command builders. Cover empty note, no project, a note containing `SPARK_` lines, `$`/backticks/quotes, and non-ASCII. Paste each agent command into `zsh -c 'printf %s …'` to prove the text comes back byte for byte.
- **Command Center:** browser tests beside `test/browser/feed-focus.test.ts` (puppeteer-core, the production bundle):
  - `i` capture from the Feed;
  - list filters, search and its default;
  - the Cards | Projects | Table switch, its default and that it survives a reload; a card opening the Spark page; the Projects groups and their order;
  - note edit;
  - Handoff menu order and last used;
  - the toast and the history;
  - the copy-by-hand dialog, with the clipboard stubbed to fail;
  - Drop, Restore and Delete;
  - live update across two pages;
  - axe on each page.
- **Device check (HITL):** on a real iPad over plain HTTP, check capture, edit and the copy-by-hand Handoff. In Hermes Hub.app, check that the clipboard copy works.

## Changes to other specs

- **Command Center:**
  - the Sparks surface is added to Surfaces;
  - `i` is added to Keys;
  - the `spark` event is added to Live updates;
  - the side nav gains Sparks.
- **Security:** `/cc/sparks*` and `/cc/projects` are Command Center routes under the same guard. The copy-by-hand dialog is the answer, for Sparks, to the missing clipboard on plain HTTP.
- **Operations:** Sparks live in `hub.db` and so are part of every backup and restore. They are never pruned.
- **Hub Skill:** none. Agents have no door to Sparks; `projects.json` is only read.

## Not in v1

- Brainstorms, or any AI model run by the Hub (dropped by the Human).
- Handoff as a prefilled GitHub issue (dropped).
- The Hub starting agents or any work.
- Sparks from the CLI, MCP or Agents.
- Manual ordering, tags, attachments, and import or export of Sparks.
- Keys inside the Sparks list (`j`/`k`) beyond `i`.
