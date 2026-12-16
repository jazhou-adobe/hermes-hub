# Phase 1 specs

These are the confirmed specs for Hermes Hub Phase 1. Each was decided with the Human in one ticket on the [Wayfinder map](https://github.com/jazhou-adobe/hermes-hub/issues/1) and confirmed on 2026-11-20. Terms follow [`GLOSSARY.md`](../../GLOSSARY.md).

| Spec | Covers | Ticket |
|---|---|---|
| [round-schema.md](round-schema.md) (+ [`round.schema.json`](round.schema.json), [`examples/`](examples/)) | What an Agent sends (Round, Question kinds, Attachments, Unanswered Policy) and gets back (Answer, Outcome, `set_by`, `suggested_by`) | [#6](https://github.com/jazhou-adobe/hermes-hub/issues/6) |
| [round-lifecycle.md](round-lifecycle.md) | States, per-Question Lock, strict deadlines, Drafts, supersede, delivery, liveness, idempotency, flood cap | [#7](https://github.com/jazhou-adobe/hermes-hub/issues/7) |
| [transports.md](transports.md) | One Round engine; HTTP API, MCP (shim and `/mcp`, Tasks), CLI, errors and exit codes | [#8](https://github.com/jazhou-adobe/hermes-hub/issues/8) |
| [security.md](security.md) | Network access behind Basic auth (amended 2026-11-27; this Mac needs none), session tokens as identity, browser guard, accepted limits | [#9](https://github.com/jazhou-adobe/hermes-hub/issues/9) |
| [agent-identity.md](agent-identity.md) | Agent session, detection precedence, callsigns, `POST /v1/sessions`, discovery | [#10](https://github.com/jazhou-adobe/hermes-hub/issues/10) |
| [delegation.md](delegation.md) | Advisors, Suggestions, auto-ask rules | [#11](https://github.com/jazhou-adobe/hermes-hub/issues/11) |
| [command-center.md](command-center.md) | The Feed, answering, keys, notifications, live updates | [#12](https://github.com/jazhou-adobe/hermes-hub/issues/12) |
| [hub-skill.md](hub-skill.md) | Hub Skill content and distribution, `doctor`, `setup claude`, the resume rule | [#13](https://github.com/jazhou-adobe/hermes-hub/issues/13) |
| [frontend-stack.md](frontend-stack.md) | React 19 single-page app served by the Hub, design-system copy, SSE store | [#15](https://github.com/jazhou-adobe/hermes-hub/issues/15) |
| [friendly-grill-client.md](friendly-grill-client.md) | friendly-grill as a thin client (cyber-avatar repo) | [#17](https://github.com/jazhou-adobe/hermes-hub/issues/17) |
| [answered-log.md](answered-log.md) | Retention (forever), filters, FTS search, export | [#18](https://github.com/jazhou-adobe/hermes-hub/issues/18) |
| [hub-operations.md](hub-operations.md) | Run from a clone, the data folder (`HERMES_HUB_HOME` or the launch folder), `config.toml`, migrations, backups, logs, notifications | [#19](https://github.com/jazhou-adobe/hermes-hub/issues/19) |
| [macos-app.md](macos-app.md) | `Hermes Hub.app`: a WKWebView window around the Command Center, a configurable Hub URL, no Hub management | none (decided in chat, 2026-11-27) |

## Design Reviews

Confirmed on 2026-11-29 on the [Design Reviews map](https://github.com/jazhou-adobe/hermes-hub/issues/46). The decisions behind them are recorded in [ADRs 0001–0005](../adr/).

| Spec | Covers | Tickets |
|---|---|---|
| [design-review.md](design-review.md) (+ [`round.v2.schema.json`](round.v2.schema.json), [`answer.v2.schema.json`](answer.v2.schema.json), `examples/revision*.json`, `examples/answer-v2*.json`) | Design Review and Revision model, status, Comments, Carry, Verdicts, Pick, Rubric, Drafts, the `hermes.answer/v2` design value, and the door (`review submit/show/close`, `/v1/revisions`, `hermes_review*`) | [#50](https://github.com/jazhou-adobe/hermes-hub/issues/50), [#52](https://github.com/jazhou-adobe/hermes-hub/issues/52), [#53](https://github.com/jazhou-adobe/hermes-hub/issues/53) |
| [revision-contents.md](revision-contents.md) | Ingest, caps, the content-addressed store, `/r/<token>/` sandbox serving, the Storage shim, the preview proxy, pruning, backups | [#47](https://github.com/jazhou-adobe/hermes-hub/issues/47), [#49](https://github.com/jazhou-adobe/hermes-hub/issues/49), [#51](https://github.com/jazhou-adobe/hermes-hub/issues/51) |
| [design-review-viewer.md](design-review-viewer.md) | `/reviews/<dr_id>`: Rail, Board, viewports, theme, variants, threads, verdicts, scores, Feed card and shelf, keys | [#54](https://github.com/jazhou-adobe/hermes-hub/issues/54) |

Element-anchored pins are not in v1; see the map's Out of scope. The throwaway viewer prototype is on branch [`prototype/design-review-viewer`](https://github.com/jazhou-adobe/hermes-hub/tree/prototype/design-review-viewer/prototype/design-review-viewer).

## Sparks

Decided on the [Sparks map](https://github.com/jazhou-adobe/hermes-hub/issues/68) (2026-12-15 to 2026-12-16). Brainstorms with an AI model were charted, then dropped by the Human.

| Spec | Covers | Tickets |
|---|---|---|
| [sparks.md](sparks.md) | The Spark record and status, Handoff as markdown or an agent command and its history, the Sparks pages (layout A · Pages), quick capture with `i`, copying without a clipboard, `/cc/sparks*`, storage and backups | [#75](https://github.com/jazhou-adobe/hermes-hub/issues/75), [#76](https://github.com/jazhou-adobe/hermes-hub/issues/76), [#77](https://github.com/jazhou-adobe/hermes-hub/issues/77) |

The throwaway screens prototype is on branch [`prototype/sparks-screens`](https://github.com/jazhou-adobe/hermes-hub/tree/prototype/sparks-screens/web/prototype/sparks).

**Where the specs disagree, the later ticket wins.** Each spec's "Changes to other specs" section records what it amended. The table is in decision order.

**Primary sources:**
- [Research notes](../research/README.md).
- The throwaway Command Center prototype on branch [`prototype/command-center`](https://github.com/jazhou-adobe/hermes-hub/tree/prototype/command-center/prototype/command-center).
- The Flight Director design in [`jazhou-adobe/apollo-tokens`, `brands/hermes/design`](https://github.com/jazhou-adobe/apollo-tokens/tree/0b316ce29a5f18e14ddae1cfc4b2639a466ca9a1/brands/hermes/design) @ `0b316ce`, together with its [additions brief](https://github.com/jazhou-adobe/apollo-tokens/blob/0b316ce29a5f18e14ddae1cfc4b2639a466ca9a1/brands/hermes/design/briefs/command-center-additions.md).

## Open items

Known gaps left by the 2026-11-27 changes (remote access, Standby, side nav). None blocks use; each names the spec it belongs to.

| Item | Spec |
|---|---|
| Settings doesn't show `host` or whether a remote password is set; only `hermes-hub config` does. | [hub-operations](hub-operations.md), [security](security.md) |
| Remote sign-in has no lockout or rate limit; each wrong guess costs one argon2 verification. | [security](security.md) |
| No TLS: on a LAN the password and every Round travel in clear text. Tailscale encrypts; Tailscale Serve (HTTPS) would also give remote devices a secure context for browser notifications. | [security](security.md) |
| The browser guard refuses host names other than this Mac's own, so Tailscale MagicDNS names don't work; use the `100.x` address. | [security](security.md) |
| `host` takes only `0.0.0.0` or `127.0.0.1`, because local tools reach the Hub at `127.0.0.1`; binding to one interface (the tailnet only) isn't possible. | [security](security.md) |
| `hermes-hub password` was checked with piped input and once at a terminal by the Human; there's no automated test of the hidden prompt. | [security](security.md) |
| Standby: the full scene leaves at once when a Round arrives (no exit transition), and on very short viewports the title card can overlap the side nav. | [command-center](command-center.md) |
