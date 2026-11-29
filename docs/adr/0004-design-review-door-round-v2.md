---
status: accepted
---

# Revisions have their own door and travel as `hermes.round/v2`; plain Rounds stay v1

An Agent submits a **Revision** through a dedicated door: `hermes-hub review submit <path|url>` (flags plus an optional JSON manifest), the MCP tool `hermes_review`, or `POST /v1/revisions`. It does not use `ask` with a `design` Question. The submitted document is **`hermes.round/v2`**, which is Revision-shaped: top-level design fields, with no `title` and no `questions[]`. Its Answer is **`hermes.answer/v2`**, which carries a top-level `design` value. Plain Rounds stay `hermes.round/v1` through `ask` and `POST /v1/rounds`, and those refuse `kind: design`.

The Human chose this so that design submissions are explicit on every door. An Agent cannot mistake a Revision for an ordinary Round, a Hub without the feature answers `unsupported_schema` instead of a puzzling validation error, and the design rules get their own CLI help and their own 2 KiB MCP description. `hermes_ask`'s description had no room left for them.

Decided in [What is the Agent door for Design Reviews: CLI command, MCP tool and Hub Skill section?](https://github.com/jazhou-adobe/hermes-hub/issues/53).

## Considered Options

- **An additive `design` Question kind in `hermes.round/v1`, submitted with `ask`** (ADR 0001 as first written). Rejected: there would be one submit path, but the design rules would have had nowhere to live on Claude Code, and versioning would be silent.
- **Both doors (`ask` accepts a design Question, and `review submit` builds the same Round).** Rejected: two documented ways to do one thing.
- **A v2 that is a superset of v1 (`title` plus `questions[]` holding exactly one design Question).** Rejected: it has a required title that the Hub overwrites and a list that must hold exactly one item.
- **A separately named `hermes.revision/v1` document, with the Round and Answer left at v1.** Rejected in favour of an explicit version on both the Round and the Answer.

## Consequences

- **Amends ADR 0001.** There is no `design` Question kind at all: the Hub stores a Revision as a Round with no Questions of its own, its design data in a Revision record beside it (corrected 2026-11-29 while building R1: an internal kind would have had to be guarded in every place that walks a Round's Questions). Ordinary Questions no longer ride along with a Revision; Agents ask them in a plain Round.
- **`hermes.round/v2` means "a Revision", not "the next Round format".** Later additive changes to plain Rounds stay in v1.
- **Two Answer versions are in flight.** `wait`, `inbox`, `watch`, events and MCP Tasks deliver v1 and v2 Answers side by side, and readers branch on `schema`.
- **No `idempotency_key` or `policy` on a Revision.** A Revision only waits. A retried submit gets `revision_pending` naming the Round it already made.
