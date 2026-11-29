# Answered log: retention, search, export (v1)

Status: **confirmed by the Human on 2026-11-20**, ticket [What does the answered log keep and offer?](https://github.com/jazhou-adobe/hermes-hub/issues/18).

- **Builds on:** the [Command Center](command-center.md), [lifecycle](round-lifecycle.md) and [schema](round-schema.md) specs.
- **Terms:** `GLOSSARY.md`.

**Amended by the Human on 2026-11-29** ([#51](https://github.com/jazhou-adobe/hermes-hub/issues/51), fog triage in [#55](https://github.com/jazhou-adobe/hermes-hub/issues/55)): ended Design Review Revisions are log entries ([Revisions in the log](#revisions-in-the-log)), and a Revision's Contents are pruned, an exception to "forever" ([revision-contents.md](revision-contents.md)).

## What the log shows

The log is the Command Center's record of every ended Round, newest first and grouped by day. Each entry shows:

- the Outcome in words;
- the callsign and the project;
- each Question with its value and **who set it**: You, Policy, or "suggested by ADVISOR";
- the notes;
- **Delivered** with its time, or **Not picked up**;
- "Replaced by r_…" for superseded Rounds;
- the Advisor runs;
- any Draft that was never sent, shown as "Not sent".

## Retention: everything, forever

- Rounds, Answers, Attachments, Drafts and Advisor runs are **never pruned or deleted** in Phase 1. Design Review records, Revisions, Comments and every other piece of Design Review feedback are kept forever too.
- **Exception: Revision Contents.** The files a Revision's stored Contents hold are **pruned** after `[retention] contents_days` once a newer Revision of the same Design Review arrives; the latest Revision and any Revision with an Approve are kept ([revision-contents.md](revision-contents.md)). The entry, its feedback and its Round stay, shown as "contents pruned".
- **Accepted consequence:** the database grows with inline Attachments, up to 4 MiB per Round. Settings → Storage shows the database size and the share taken by Attachments, plus the size and file count of Contents (no cap, no alert). The data location and backups belong to the Hub operations ticket.

## Filters and search

- **Filter chips:** Outcome, callsign, project (git root) and date range. Chips combine (AND), and the Feed's callsign and project chips use the same model.
- **Full-text search** uses **SQLite FTS5** over Round `title` and `context`, Question `prompt` and `detail`, option labels and details, free-text answers, the Human's notes, and redirect messages.
  - **Not indexed:** Attachment contents.
  - **Results** are ranked by relevance, with the match highlighted.
  - **Search and filters combine.**
- **Empty result:** "No Rounds match · Clear filters".

## Revisions in the log

Each ended Revision is one log entry, like any Round ([design-review.md](design-review.md)).

- **Title:** `<review title> · Rev n`.
- **Shows:** the Outcome, the callsign and project, its Verdicts (each page × state and the overall one), the Pick, a score summary (per criterion, per page × state or per variant), the Round note, Delivered or Not picked up, "Replaced by r_…" when superseded, and Verdicts, Pick and scores never sent as "Not sent". It shows no render.
- **Search (FTS5)** indexes the review title, the Human's Comments, the Agent's Carry notes and the Human's notes (Round, overall, Pick and score notes). **Never** Contents.
- **Filters:** the same chips; Outcome counts a Revision like a Round.
- **Delivered** follows the Answer: reading a Design Review through `review show` does **not** count as Delivered.

## Export

- **Copy as Markdown** is a button on each log entry and on Round detail. It copies:
  - the title, callsign, project and Outcome with its time;
  - the context;
  - each Question, followed by the answer, its setter and any note;
  - the Round note, or the redirect message;
  - links;
  - Attachments as one line each (kind, title, size), without their bodies.
  - For a Revision: the Verdicts and the Comments sent with it, grouped by page × state (each Comment with its status and thread), then the overall Verdict, the Pick and the scores, instead of Questions.
- **Export JSON** exports the **currently filtered** log as a JSON array of `{round, answer, meta}`:
  - `round`: the `hermes.round/v1` document, or for a Revision the `hermes.round/v2` document as submitted;
  - `answer`: the `hermes.answer/v1` document, or the `hermes.answer/v2` document as is;
  - `meta`: Hub metadata (round id, callsign, project, received_at, delivered_at, superseded_by; for a Revision also `design_review_id` and `revision`).
  - It downloads as `hermes-log-<date>.json`.

## Not in Phase 1

- Deleting Rounds or history.
- Pruning Attachments (Revision Contents are pruned; see Retention).
- A whole-log Markdown export.
- Indexing Attachment contents.
