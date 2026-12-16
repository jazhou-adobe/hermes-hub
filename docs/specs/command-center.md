# Command Center behaviour (v1)

Status: **confirmed by the Human on 2026-11-20**, ticket [How should the Command Center flow work? Rough clickable prototype](https://github.com/jazhou-adobe/hermes-hub/issues/12).

**Amended by the Human on 2026-11-29** for Design Reviews ([#54](https://github.com/jazhou-adobe/hermes-hub/issues/54), fog defaults in [#55](https://github.com/jazhou-adobe/hermes-hub/issues/55)): the Revision card, Feed rules, the Feed shelf, notifications, Standby counts, the Design Reviews page and keys. The viewer itself is [design-review-viewer.md](design-review-viewer.md).

**Amended for Sparks** ([sparks.md](sparks.md), [#77](https://github.com/jazhou-adobe/hermes-hub/issues/77)): the Sparks surface, the side-nav entry, the `i` key and the `spark` event.

- **Evidence:** the throwaway prototype on branch [`prototype/command-center`](https://github.com/jazhou-adobe/hermes-hub/tree/prototype/command-center/prototype/command-center). It has five variants; the Human chose **feed**.
- **Visual source:** the Flight Director 2169 design in [`jazhou-adobe/apollo-tokens`, `brands/hermes/design`](https://github.com/jazhou-adobe/apollo-tokens/tree/0b316ce29a5f18e14ddae1cfc4b2639a466ca9a1/brands/hermes/design) @ `0b316ce`, which includes the Command Center additions from the [additions brief](https://github.com/jazhou-adobe/apollo-tokens/blob/0b316ce29a5f18e14ddae1cfc4b2639a466ca9a1/brands/hermes/design/briefs/command-center-additions.md) (status: [command-center-additions-status.md](https://github.com/jazhou-adobe/apollo-tokens/blob/0b316ce29a5f18e14ddae1cfc4b2639a466ca9a1/brands/hermes/design/briefs/command-center-additions-status.md)). The gaps the build found and contributed are listed in [`web/preview/GAPS.md`](../../web/preview/GAPS.md).
- **Builds on:** every other spec in [`docs/specs/`](README.md).
- **Terms:** `GLOSSARY.md`.

This spec covers **behaviour only**: states, actions, order and keys. Visuals come from the design system.

## Surfaces

| Surface | Purpose |
|---|---|
| **Triage (Feed)** | Every Pending Round, fully expanded and answerable in place. This is the home page. |
| **Round detail** `/rounds/<id>` | One Round at its own URL, opened from a notification, the log or a terminal link. |
| **Design Reviews** `/reviews` | Every Design Review (status, latest Revision, N of M approved, open Comments, Drafts); a row opens the viewer at `/reviews/<dr_id>` ([viewer spec](design-review-viewer.md)). |
| **Sparks** `/sparks` | The Human's own ideas (title, note, project), captured here or with `i` from any page, and handed off as markdown or an agent command; a row opens the Spark at `/sparks/<id>` ([Sparks spec](sparks.md)). The side nav counts Captured Sparks. |
| **Answered log** | Ended Rounds: Outcome, who set each value, `suggested_by`, Delivered or "Not picked up", "Replaced by". |
| **Agents** | The session roster (callsign, Live/Idle/Gone, Running, pending count, Detection, resume handle, Message or Connect on this Mac only ([agent-identity](agent-identity.md#messages-omp-only)), Forget), then on this Mac the running omp instances not on the roster with Detect and Message, a **Forget N Gone** button in the page head when any session is Gone (one confirm dialog forgets every Gone session, each as a single Forget), plus a **Lanes** view: one lane per Agent session with its Pending Rounds. |
| **Settings** | **Live:** notifications, quiet hours, sound, appearance, single-key shortcuts. **Read-only, from `config.toml`:** port, limits, Advisors, Auto-ask rules ([operations](hub-operations.md)). Storage size. There is no sign-in, no tokens and no exposure (security spec). |

## Triage: the Feed

- **One scrolling column** of every Pending Round in **arrival order**. A Superseding Round takes its predecessor's position.
- **Each Round is fully expanded:**
  - the head (status word, callsign, title, policy sentence and next-deadline timer, links, context);
  - every Question with its Attachments at full height, where diffs fold only runs of 8 or more unchanged lines;
  - notes;
  - its own **action bar**: Send Answer, Dismiss, Redirect, Ask advisor.
  - Only the action bar of the Round **in view** sticks to the bottom of the viewport.
- **The Feed index** is a slim sticky list on the left. Each entry shows the callsign, title, time to the next Lock, **Lock soon**, and **▸ In view**. Clicking an entry scrolls to that Round. Filter chips narrow the Feed by callsign and by project.
- **Lock soon:** when a Round's next deadline is under 60 s, it is marked "Lock soon" in words plus a visual cue, on both its index entry and its head.
- **After Send, Dismiss or Redirect** the Round leaves the Feed for the log, and the Feed **scrolls to the next Pending Round** and focuses it.
- **Rounds that end in place** stay where they are, read-only, until the Human removes them:
  - **expired** (the last Question locked), **superseded** (with "Replaced by r_… · Open"), and **cancelled** by the Agent or by Forget;
  - each shows its Outcome sentence, the Draft as "Not sent" with **Copy draft**, and **Remove from feed**.
- **New Rounds** append at the end. Focus and scroll position never move, and a polite live-region announcement plays.
- **Empty, loading, reconnecting and offline** states follow the design's system blueprints.
- **Standby:** with no Pending Round, the Feed shows a tracking scope with the session's live and idle Agents in orbit, how long the Feed has been quiet, the Agent count, and rotating loop chatter. An empty Feed shows it as a full-viewport cinematic backdrop behind the shell (title card, letterbox with the image credit, opening sequence). It opens on a random scene, never the one shown last: **Holding orbit** (the scope over the photographed Earth and Milky Way), **Planned hold** (launch control, the count held at T–0, each Agent polled GO or STANDBY), **Deck secure** (the carrier's flight deck, Live Agents on the catapult, Idle ones chocked on the plotting board, Gone ones below), **Today's sky** (each Round answered today a star, each Agent a constellation, the newest star ringed) or **Night side** (the station over Earth's night side, Agents on tracks above the limb). Each scene holds a still, lit picture (lamps, chase lights, stars, city lights) after its opening sequence; the only continuing motion is a slow camera push on the photographed scenes, and the constellations draw themselves in once. Motion pauses while the window is in the background or after a minute without input, and a scene change while paused swaps without the transit. After five minutes on one scene it moves to another through a transit: shutters close, a scan line and the next scene's name cross the seam, the shutters open on the new scene. `s` / `Shift+S` step to the next / previous scene the same way (a hint in the letterbox names the scene) and restart the five minutes. Above Rounds that ended in place it sits compact (the scope only). Reduced motion stills it and swaps scenes without the transit.
- **Feed counts** ("N Rounds in the Feed · arrival order") sit in the app bar beside Pending while the Feed is open.
- **Feed counts** count a pending Revision as one Round.
- **Layout switch** in the Feed head: **Two columns** (the default; from 64rem each Question's prompt sits beside its answer) or **Wide** (the answer, options or text field sits below the prompt at full width). The choice is kept per browser.
- **Theme toggle** in the app bar, before Keyboard shortcuts: one button that steps to the next theme in the order Settings › Appearance lists them (Flight Director 2169, Dark, Light). Its label and tooltip name the current theme and the next one. It saves the theme as Settings does, so every device follows; it is disabled while the Hub is unreachable, and a failed save puts the theme back.
- **The side nav** hides and shows from the app-bar toggle or `[`. The choice is kept per browser. Hidden, the page takes the full width. It gains a **Design Reviews** entry, under Triage.

## Revisions in the Feed

- **Same rules as Rounds:** a pending Revision takes its place in **arrival order**, and a Superseding Revision takes its predecessor's position.
- **The compact card** replaces the fully expanded Round:
  - the head reads "Pending · Design Review", the callsign and the title `<review title> · Rev n`, with the Revision's `context`;
  - the source (path or URL), "N of M approved", open Comments, "changed since Rev n−1", the Draft count, and page × state chips with their Verdicts (each opens the viewer on that page × state);
  - **Open viewer**, and the **full action bar**: Send, Dismiss, Redirect and **Close review**, all on the same Draft as the viewer. There is no Ask advisor on a Revision;
  - the root-relative-URL banner when `design.warnings[]` has `root_relative_urls`;
  - no render: the Hub makes no thumbnails in v1.
- **The index entry** shows the callsign and title, with no Lock timer and no Lock soon: a Revision only waits.
- **The Feed shelf** sits under the Feed and lists Design Reviews with unsent Drafts and no Pending Revision ("go out with the next Revision's Send"). Shelf entries are not Rounds: no index entry, no timer, no Send, and they never notify. The Human can close it until its contents change ([viewer spec](design-review-viewer.md#drafts)).
- **Standby** counts pending Revisions as Pending Rounds; a Feed holding only shelf entries still shows Standby.
- A Revision that ends in place (superseded, cancelled) follows the rules above, with "Not sent" for its Verdicts, Pick and scores.

## Answering a Round

- **Question kinds** follow the schema.
  - The **Recommended option** is marked and **preselected**: an open single, multi or approve/reject Question opens on it, so Send takes it unless the Human changes it. A saved Draft value wins over the preselection, and an Advisor's Suggestion may replace a Question still on it.
  - Free-text Recommended text is shown with "Use it" and is never prefilled.
- **Locked Questions** (their policy fired) go read-only and show "Policy applied recommended · HH:MM" or "Policy cancelled · HH:MM". Their Draft value is kept as "Not sent". The Round stays Pending until no open Question is left (lifecycle).
- **Drafts are saved to the Hub** as the Human types (debounced). They survive a reload, are carried over on Supersede, and are recorded as "Not sent" when a Lock or Outcome overtakes them. A policy never sends a Draft.
- **Send Answer** needs every required open Question answered. It is immediate and immutable.
- **Dismiss** takes an optional note.
- **Redirect** needs a "do this instead" message.
- **Edit-then-approve:** on approve/reject Questions with an editable Proposal, the Human edits the Proposal, then approves. The Question is marked "Edited", and Reset restores the Agent's version.
- **Ask advisor** (delegation spec):
  - a picker of the configured Advisors plus an optional brief;
  - "Advisor working · m:ss" with Cancel;
  - on return, a Suggestion fills empty open Questions marked "Suggested by ADVISOR" with the rationale; set Questions get "ADVISOR suggests … · Accept"; an unparseable reply is shown as a plain briefing.
  - Auto-ask rules start the Advisor when the Round arrives.

## Keys (single-key shortcuts can be switched off in Settings)

| Key | Action |
|---|---|
| `j` / `k` | Next / previous Round in the Feed |
| `1`–`9` | Choose an option in the current Question |
| `a` / `r` | Approve / reject the current approve/reject Question |
| `Tab` / `Shift+Tab` | Move between Questions and controls |
| `n` | Notes for the Round in view |
| `⌘↵` / `Ctrl↵` | Send the Round in view |
| `d` | Dismiss |
| `e` | Redirect |
| `v` | Ask advisor |
| `[` | Show / hide the side nav |
| `s` / `Shift+S` | Next / previous Standby scene, while the Feed is empty (Holding orbit → Planned hold → Deck secure → Today's sky → Night side) |
| `b` / `c` / `t` / `f` | In the Design Review viewer: Board, comment, theme, full screen ([viewer keys](design-review-viewer.md#keys)); there `j`/`k`, `a`/`r` and `v` act on page × states and the viewport |
| `i` | Capture a Spark, from any page ([Sparks spec](sparks.md#quick-capture-i-from-any-page)) |
| `?` | Key map |

- **The current Question** is the focused Question. Otherwise it is the first open, unanswered Question of the Round in view.
- **Choosing a value** moves on to the next unanswered Question.
- **Keys never fire** while focus is in a text field, except `⌘↵`.

## Notifications (browser notification, plus an in-page toast with Open)

| Event | Notifies |
|---|---|
| A new Round arrives | Yes: callsign, title |
| A new Revision arrives | Yes: "<callsign> · <review title> · Rev n", like a new Round |
| A Revision's Lock | Never: a Revision has no Lock |
| Drafts on an Open Design Review | No |
| A Round's next Lock is 15 s away | Yes: callsign, the Question, and what the policy will do |
| An Advisor Suggestion is ready | Yes: callsign, Advisor |
| Agent gone, Round ended by a policy | No: shown in the Feed and the log only |

Notifications are suppressed while the Command Center tab is visible and focused; the in-page toast still shows. Settings → Notifications holds the permission state, a mute switch (browser and macOS notifications) and a separate **In-page toasts** switch. Toasts off: no toast; the Feed and the live-region announcement still update. Changed 2026-11-27: the mute switch used to leave toasts with no way to hide them.

## Live updates

The Command Center uses its own Human-scoped SSE stream (transports spec). On reconnect it refreshes in place and announces once ("Live · 2 new Rounds · 1 expired while offline").

The stream also carries `spark` events (`{id, change}`) for every change to a Spark, so lists, Spark pages and the nav count refresh in place on every tab and device ([Sparks spec](sparks.md#live-updates)).

## Not in Phase 1

- The phone (glance) surface.
- The strip-bay triage with a single open Round, kept as the design's reference only.
- Focus Queue.
- Lanes as the triage view: they live on the Agents page instead.
- Deadline-first ordering.
