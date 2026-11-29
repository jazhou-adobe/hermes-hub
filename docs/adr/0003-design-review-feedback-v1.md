---
status: accepted
---

# Design Review feedback in v1: page/state comments the Agent resolves, verdicts that don't wait on comments

Design Review feedback in v1 is built for speed of iteration, not for pinpoint control.

- **Comments attach to a page × state**, with an optional variant, not to an element. The anchor research ([#48](https://github.com/jazhou-adobe/hermes-hub/issues/48)) showed how to pin to elements, but pins are deferred.
- **The Agent's word resolves a comment** (`resolved` or `declined`, with a note, in its next Revision). The Human can reopen it or withdraw their own comment.
- **A page/state verdict is independent of open comments**, and so is the overall verdict. An approve with comments still open means "approved with changes", and those comments go to the Agent in the same Answer.
- **Comment Drafts live on the Design Review**, not on a Revision's Round. The Human can write them while no Revision is Pending, and they go out with the next Send.

Decided in [How do comments, anchors, the resolve loop, verdicts and scores work across Revisions?](https://github.com/jazhou-adobe/hermes-hub/issues/52).

## Considered Options

- **Element, region and screenshot pins in v1, with #48's overlay and anchor fallback chain.** Deferred. It is the largest piece of the viewer, and page/state threads carry most design feedback. The round 1 answers on pins are kept as the starting point for later: comments shared across viewports with a `hidden` status, optional screenshot box maps, and an Agent re-point that counts as `attached`.
- **The Agent proposes a resolution and the Human confirms it.** Rejected: it is a confirm step on every comment. Reopen covers a bad fix.
- **Training-track's rule: approved only when no unresolved comment follows the latest approve.** Rejected, so that the Human can approve with small fixes left to the Agent.
- **Comment Drafts on the Revision's Round Draft, kept as "Not sent" when the Revision ends unsent.** Rejected: comments written while the Agent works, or on a dismissed Revision, would be lost.

## Consequences

- **Amends ADR 0001.**
  - Supersede carries comments by page/state, not "pins re-matched by anchor".
  - Dismiss, redirect and cancel keep draft comments on the Design Review instead of making them "Not sent".
  - Verdicts, the pick and scores stay on the Revision's Round Draft, carry over on Supersede, and become "Not sent" otherwise.
- **The status words mean less on their own.**
  - `approved` can coexist with open comments and rejected page/states.
  - A page/state counts as approved when its latest verdict is approve. That verdict carries forward until the Agent marks the page/state changed.
- **Approvals are tied to Revisions.** Every verdict records the Revision it was given on, and the Design Review keeps, per Revision, whether it received any approve. Storage ([#51](https://github.com/jazhou-adobe/hermes-hub/issues/51)) keeps those Revisions' contents from being pruned.
- **No plain reply.** The Human answers an Agent's `reply` by writing a new comment on the same page/state.
