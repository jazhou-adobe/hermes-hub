# PROTOTYPE · Design Review viewer (throwaway)

Answers [hermes-hub#54](https://github.com/jazhou-adobe/hermes-hub/issues/54): how should the Command Center's Design Review viewer look and behave? Not for main.

## Run

From the worktree root: `PORT=4791 bun prototype/design-review-viewer/server.ts`, then open <http://127.0.0.1:4791/>. It binds `0.0.0.0` and prints LAN addresses for an iPad.

The server serves the app, the copied design system (`web/design-system` on `/ds/`), and fake Revision contents under `/r/<token>/…` with `Content-Security-Policy: sandbox allow-scripts allow-forms allow-modals; frame-ancestors 'self'`. The viewer frames them with a matching `<iframe sandbox>`, so every design runs in an opaque origin as in #47. The light/dark toggle sets `color-scheme` on the iframe.

## Layouts (picker at the top, keys `1`–`3`, `←`/`→`)

| # | Layout | Axis |
|---|---|---|
| 1 | Rail | page/states left, frame centre, feedback rail right |
| 2 | Sheet | page/states as a strip, frame full width, feedback in a bottom sheet (peek, half, full) |
| 3 | Board | live tiles of every page/state (× variant); a tile opens the frame with the rail |

## Seeded Design Reviews

- **Deck style for the Dev Live talk** (Rev 1): 4 variants × 2 pages, a rubric, the Agent's recommended variant, and a root-relative URL warning. Variant C reads `localStorage`; variant D themes only by `[data-theme]` and has a `target=_blank` link.
- **Training Track app screens** (Rev 3, dev server): 9 page/states, verdicts carried from Revs 1–2, two changed page/states, a removed page with an open comment, pending carries (one "Agent says resolved", one reply), and history.
- **Habit app onboarding**: screenshots only.
- **Billing settings sheet**: Open, with no Revision pending and one Draft comment.

## Prototype state (bottom left, dashed)

Dev server up/down, storage shim and theme bridge injection, `allow-popups`, iPad frame (1180 × 820 with touch targets), "Agent sends next Revision" (supersedes when one is pending), and reset.

## Keys in the viewer

`j`/`k` next or previous page/state · `a`/`r` approve or reject it · `c` comment · `v` cycle viewport · `t` cycle theme · `f` full screen · `Esc` · `⌘↵` Send.

## Probes

- `probe/sandbox-probe.ts`: `color-scheme` → `prefers-color-scheme` in an opaque sandboxed frame, injection before a `<meta>` CSP, storage, and popups, in Chrome and WebKit (results in `probe/RESULTS.txt`).
- `probe/shots.ts`: screenshots of every layout and state into `screenshots/`.
