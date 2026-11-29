---
status: accepted (amended by ADR 0003 and ADR 0004)
---

# Design Review Revisions are Rounds; the Design Review is a thin record beside them

The Hub already makes Rounds work end to end: waiting, Outcomes, the Feed, Drafts, the answered log, idempotency, delivery tracking and MCP Tasks, over the CLI, the stdio shim and `/mcp`. Comment threads, however, have to outlive a single immutable Answer.

We therefore store each **Revision** as a Round, with its design data in a Revision record beside it. A thin **Design Review** record (`dr_…`) holds the title, the page × state list, the comment threads and the status. The first Revision creates it implicitly, and any Agent session that names its id may add a Revision. [ADR 0004](0004-design-review-door-round-v2.md) later gave Revisions their own door and the `hermes.round/v2` document: the Round has no Questions of its own (there is no `design` kind), and ordinary Questions do not ride along with a Revision.

Decided in [How does a Design Review relate to Rounds?](https://github.com/jazhou-adobe/hermes-hub/issues/50).

## Considered Options

- **A Question kind alone, with Rounds linked by an id.** Rejected because carrying threads forward, tracking status and "N of M approved" would have to be rebuilt from earlier Answers every time.
- **A first-class entity with its own lifecycle, routes and tools.** Rejected because it duplicates wait, Outcomes, the Feed, the log, MCP Tasks and idempotency, leaving two paths to keep in step.

## Consequences

- **One pending Revision per Design Review.** Changing it while it is pending is a Supersede, which carries that Revision's verdicts, pick and scores over; comments carry by page/state. After Send, the next Revision is a new Round naming the same Design Review.
- **A Revision only waits.** It has no Unanswered Policy, and Advisors skip it.
- **Dismiss, redirect and Agent cancel end only that Revision.** The Design Review stays Open. Draft comments stay on the Design Review and go out with the next Send; only the verdicts, pick and scores of a Revision that ends without Send are kept as Not sent. Only an overall approve or reject verdict, or Close by the Human or an Agent, ends the Design Review, and a later Revision reopens it. An overall approve does not wait on open comments or page/state verdicts (see [ADR 0003](0003-design-review-feedback-v1.md)).
- **The Answer carries the to-do list.** An answered Revision's Answer includes every comment still open, so the Agent needs no second call to see them. After dismiss, redirect or cancel the `design` value is `null`, and the Agent reads open comments with `review show`.
