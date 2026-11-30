# Using Design Reviews

A **Design Review** is how an Agent asks you to review a rendered UI through the Hub: an HTML file, a bundle folder with several pages and variants, screenshots, or a running local dev server. The Agent submits a **Revision**; you look at it in the viewer, leave Verdicts, Comments, a Pick and scores, and press **Send**; the Agent gets one `hermes.answer/v2` and submits the next Revision until you approve or reject it.

This page is the how-to. The behaviour is specified in [design-review.md](specs/design-review.md) (data model), [design-review-viewer.md](specs/design-review-viewer.md) (viewer) and [revision-contents.md](specs/revision-contents.md) (storage, dev servers).

## 1. Set up once

1. Start the Hub: `bin/hermes-hub migrate && bin/hermes-hub start` (from the clone; the Command Center is at http://127.0.0.1:4747/).
2. Give your Agents the Hub Skill, which teaches them the whole review loop:
   ```bash
   bin/hermes-hub skill install ~/Git/my-app        # one project
   bin/hermes-hub skill install --all ~/Git         # every repository under ~/Git
   bin/hermes-hub skill update --all                # after pulling a new Hub version
   ```
   Claude Code uses the MCP tools instead: `bin/hermes-hub setup claude` registers `hermes_review`, `hermes_review_show` and `hermes_review_close`.
3. Optional, for the iPad or another computer: `bin/hermes-hub password` (see the README's *Other devices*).

`bin/hermes-hub doctor` checks the Hub, the Skill copy and the MCP registration.

## 2. Ask an Agent for a review

Tell the Agent what to show you, e.g. *"Put the pricing page up for review in Hermes Hub"*, *"Send me both hero variants to pick from, scored on hierarchy and clarity"*, or *"Review the running dev server on :5173"*. With the Skill installed it picks the source, writes the manifest and waits for your Answer in the background.

You can also submit one yourself:

```bash
bin/hermes-hub review submit /abs/path/pricing.html --title "Pricing page" --out answer.json
bin/hermes-hub review submit /abs/path/dist --title "Pricing" --manifest manifest.json   # bundle: pages, variants, rubric
bin/hermes-hub review submit /abs/path/shots --title "Onboarding"                         # a screenshots folder
bin/hermes-hub review submit http://localhost:5173/ --title "Pricing" --source-ref "$(git rev-parse --short HEAD)"
```

| Source | What the Hub does |
|---|---|
| One `.html` file, or a folder with `index.html` | Copies it (content-addressed, up to 256 MiB per Revision) and frames it sandboxed |
| A bundle with `pages[]` in the manifest | One render per page × state, optionally per variant (2–4) |
| A screenshots folder or one image | Shows the images; no theme toggle |
| `http://localhost:<port>/…` dev server | Copies nothing; frames it live through a Preview proxy, edits arrive through HMR. Keep the server running until you Send |

A minimal manifest for a two-variant, two-page bundle with a rubric:

```json
{
  "context": "First pass at the pricing redesign.",
  "variants": [{ "id": "A", "label": "Notebook" }, { "id": "B", "label": "Topographic" }],
  "pages": [
    { "id": "home", "states": [{ "id": "default", "targets": { "A": "a/index.html", "B": "b/index.html" } }] },
    { "id": "pricing", "states": [
      { "id": "monthly", "targets": { "A": "a/pricing.html", "B": "b/pricing.html" } },
      { "id": "annual",  "targets": { "A": "a/pricing.html?billing=annual", "B": "b/pricing.html?billing=annual" } }
    ] }
  ],
  "rubric": { "scale": { "min": 1, "max": 5 }, "criteria": [{ "id": "hierarchy", "label": "Clear hierarchy" }] },
  "recommended": "A"
}
```

Every field is described in the Skill's [design-review reference](../skill/hermes-hub/references/design-review.md).

## 3. Review it in the Command Center

A pending Revision arrives as a Feed card ("New Revision" notification) with page × state chips and **Open viewer**. Every Design Review is also listed at **`/reviews`**; the viewer is `/reviews/<dr_id>`.

- **Rail** (default): page × states on the left with their Verdicts ("Approved", "Approved in Rev 2", "Not reviewed (changed)") and open-Comment counts; the design in the centre; the feedback rail on the right with **This page/state**, **Overall** and **History** tabs.
- **Board** (`b`): every page × state (× variant) as a live tile; click one to open it in Rail.
- **Toolbar:** viewport 1440 / 834 / 390, Fit or 100%, theme Light / Dark / System, variants side by side or one at a time, full screen.

What you can send:

| Feedback | Where | Notes |
|---|---|---|
| Page × state Verdict | This page/state tab, or `a` / `r` | Carries to later Revisions until the Agent marks that page × state `changed` |
| Comments | Composer on This page/state (`c`) | Saved as Drafts as you type; nothing reaches the Agent before Send |
| Resolve / Withdraw / Reopen | On a thread | Reopen needs a reason and overrides the Agent's Carry |
| Overall Verdict | Overall tab | Approve → Approved, Reject → Rejected, none → stays Open (changes requested) |
| Pick | Overall tab (variants only) | One variant, or a Mix with a note |
| Scores | Overall tab score grid (rubric only) | Per page × state, or per variant |

Then **Send** (`⌘↵`). **Dismiss** and **Redirect** end the Revision without feedback; your Comment Drafts stay for the next one. **Close review** ends the whole Design Review.

Keys: `j`/`k` page × state, `a`/`r` approve/reject, `c` comment, `v` viewport, `t` theme, `b` Board, `f` full screen, `⌘↵` Send, `?` key map.

## 4. The loop

1. The Agent reads your Answer: open Comments, Verdicts, Pick and scores.
2. It submits Revision n+1 with `--review <dr_id>`, listing the page × states it changed (`changed`, which resets their Verdicts) and one **Carry** per Comment it addressed (`resolved`, `declined` with a reason, or `reply` with a question).
3. You see "Agent says resolved/declined/asks" on each thread, Reopen anything not fixed, and Send again.

It ends when you send an overall Approve or Reject, or Close it. Older Revisions keep their feedback in **History**, but their renders are pruned once a newer Revision exists (`[retention] contents_days`).

## 5. Afterwards

- **Answered log** (`/log`): each Revision is an entry `<review> · Rev n` with its Verdicts, Pick and score summary. Search covers the review title, your Comments, the Agent's Carry notes and your notes (never the design files). **Copy as Markdown** groups everything by page × state; **Export JSON** exports the submitted `hermes.round/v2` and the Answer as is.
- **CLI:** `bin/hermes-hub review show <dr_id>` prints the record (status, open Comments, the pending Revision); it does not mark anything Delivered. `bin/hermes-hub review close <dr_id>` abandons it.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `WARN root_relative_urls` on submit | The design uses `/…` URLs that can't load from the sandbox; use relative URLs |
| "Dev server not responding" in the viewer | Start the dev server again and press Retry |
| Dev server edits don't appear | Don't pin Vite's `server.hmr.clientPort`/`host`; the Hub bridges HMR itself |
| `revision_pending` | A Revision of that Design Review is still waiting; Send/Dismiss it, or the Agent uses `--supersedes <round-id>` |
| Agent doesn't know about reviews | `bin/hermes-hub skill update --all`, then restart the Agent session |
