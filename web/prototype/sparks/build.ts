/*
 * THROWAWAY PROTOTYPE — Sparks preview screens for a Design Review (issue #76, map #68). Not production code.
 *
 * Question: what should the Sparks section of the Command Center look like? Three structurally different variants of
 * the same data, as a static-HTML bundle for the Design Review viewer (its variant switcher replaces a floating bar):
 *   A "Pages"     — a /sparks list page like the Answered log; each Spark on its own page.
 *   B "Two panes" — a compact Spark list (like the Feed index) beside the open Spark.
 *   C "Board"     — Captured / Handed off / Dropped columns (like Lanes) with the Spark in a non-modal drawer.
 *
 * Run from the repo root: `bun web/prototype/sparks/build.ts`. Writes web/prototype/sparks/out/ (A|B|C/<page>/<state>.html,
 * assets/ with the real app.css bundle plus the prototype glue) and web/prototype/sparks/manifest.json.
 * Markup is copied from the Command Center (web/src, the dump of the running app) and uses only .hh-* classes; the few
 * layout gaps live in sparks-proto.css, each rule commented as glue. Nothing persists, nothing is wired.
 */
import { mkdirSync, rmSync, copyFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const HERE = import.meta.dir;
const ROOT = resolve(HERE, "../../..");
const OUT = join(HERE, "out");
const ICONS: Record<string, string> = await Bun.file(join(ROOT, "web/design-system/preview/hermes-icons.json")).json();

// ---------------------------------------------------------------------------------------------------------------------
// Sample data: the one place to change what the screens show. "Today" is Wednesday 16 December 2026.
// ---------------------------------------------------------------------------------------------------------------------

const TODAY = "2026-12-16";
const BASE = "/Users/jazhou/Git/AI/cyber-avatar";
/** The Hub's known projects (hermes-data/projects.json roots), shown by folder name. */
const PROJECTS = [
  `${BASE}/projects/jazhou-adobe/naplango`,
  `${BASE}/projects/jazhou-adobe/music-notes`,
  `${BASE}/projects/jazhou-adobe/training-track`,
  `${BASE}/projects/jazhou-adobe/hermes-hub`,
  BASE,
];

type Status = "captured" | "handed-off" | "dropped";
type AgentId = "claude" | "codex" | "omp";
const AGENTS: Record<AgentId, { label: string; bin: string }> = {
  claude: { label: "Claude Code", bin: "claude" },
  codex: { label: "Codex", bin: "codex" },
  omp: { label: "omp", bin: "omp" },
};
/** The agent this browser copied last: listed first in the Handoff menu, marked "Last used". */
const LAST_USED: AgentId = "claude";
const AGENT_ORDER: AgentId[] = [LAST_USED, ...(Object.keys(AGENTS) as AgentId[]).filter((a) => a !== LAST_USED)];

interface Handoff {
  at: string;
  form: "markdown" | "command";
  agent?: AgentId;
  /** Heredoc delimiter suffix, random per copy. */
  suffix?: string;
  /** Snapshot: exactly what was copied. */
  title: string;
  note: string;
  project: string | null;
}

interface Spark {
  id: string;
  title: string;
  note: string;
  project: string | null;
  status: Status;
  captured: string;
  changed: string;
  handoffs: Handoff[];
}

const NOTE_V1 = `Three Agents on three repos make the Feed one long list. Group it by project root.

- One section per project
- The Feed index gets the same groups`;

const NOTE_V2 = `Three Agents on three repos make the Feed one long list. Group it by project root.

## Shape
- One section per project, arrival order inside each
- A folded section keeps its count, e.g. \`naplango · 3\`
- The Feed index gets the same groups

## Open question
Does \`j\`/\`k\` cross groups, or stay inside one?`;

/** The note while it is being edited: one line added at the end of Shape. */
const NOTE_DRAFT = NOTE_V2.replace("The Feed index gets the same groups", "The Feed index gets the same groups\n- Projects with no Pending Rounds stay hidden");

const HUB = `${BASE}/projects/jazhou-adobe/hermes-hub`;
const H1: Handoff = { at: `${TODAY}T10:41`, form: "markdown", title: "Group Feed Rounds by project", note: NOTE_V1, project: HUB };
const H2: Handoff = { at: `${TODAY}T10:52`, form: "command", agent: "claude", suffix: "k3f9", title: "Group Feed Rounds by project", note: NOTE_V2, project: HUB };

/** The Spark every spark/* state shows (except dropped), in the status the state needs. */
function mainSpark(status: "captured" | "handed-off"): Spark {
  return {
    id: "s-feed-groups",
    title: "Group Feed Rounds by project",
    note: NOTE_V2,
    project: HUB,
    status,
    captured: `${TODAY}T09:14`,
    changed: status === "handed-off" ? H2.at : `${TODAY}T10:35`,
    handoffs: status === "handed-off" ? [H2, H1] : [],
  };
}

const OTHERS: Spark[] = [
  {
    id: "s-offline",
    title: "Offline mode for practice tests",
    note: `Kids on the bus lose signal halfway through a test.

- Cache the next 3 tests on open
- Queue answers, sync when back online
- Show **Offline · answers saved** instead of an error`,
    project: PROJECTS[0]!,
    status: "captured",
    captured: `${TODAY}T08:47`,
    changed: `${TODAY}T08:47`,
    handoffs: [],
  },
  {
    id: "s-musicxml",
    title: "Import MusicXML from MuseScore",
    note: "",
    project: PROJECTS[1]!,
    status: "captured",
    captured: "2026-12-15T21:03",
    changed: "2026-12-15T21:03",
    handoffs: [],
  },
  {
    id: "s-mileage",
    title: "Weekly mileage chart on the plan page",
    note: `Bars per week, planned vs run. Long run marked.

1. Reuse the week totals from \`plan.summary\`
2. Direct labels, no legend`,
    project: PROJECTS[2]!,
    status: "captured",
    captured: "2026-12-14T07:30",
    changed: "2026-12-14T07:30",
    handoffs: [],
  },
  {
    id: "s-standby",
    title: "A quieter Standby scene for night shifts",
    note: "Darker sky, no moving parts. Maybe only the clock and the Pending count.",
    project: null,
    status: "captured",
    captured: "2026-12-12T23:18",
    changed: "2026-12-12T23:18",
    handoffs: [],
  },
  {
    id: "s-spaced",
    title: "Spaced repetition for missed questions",
    note: `Missed questions come back after 1, 3 and 7 days.

- One queue per child
- Never more than 5 a day`,
    project: PROJECTS[0]!,
    status: "handed-off",
    captured: "2026-12-11T19:40",
    changed: "2026-12-13T16:20",
    handoffs: [
      {
        at: "2026-12-13T16:20",
        form: "command",
        agent: "claude",
        suffix: "p8w2",
        title: "Spaced repetition for missed questions",
        note: "Missed questions come back after 1, 3 and 7 days.\n\n- One queue per child\n- Never more than 5 a day",
        project: PROJECTS[0]!,
      },
    ],
  },
  {
    id: "s-garmin",
    title: "Garmin .fit file import",
    note: `Parse \`.fit\` exports instead of asking for CSV.

## Why set aside
Strava sync covers it for now; revisit if the Strava token keeps expiring.

\`\`\`
bun add fit-file-parser
\`\`\``,
    project: PROJECTS[2]!,
    status: "dropped",
    captured: "2026-12-08T18:05",
    changed: "2026-12-11T09:02",
    handoffs: [],
  },
  {
    id: "s-voices",
    title: "Name the avatar voice presets",
    note: "`voice_3` means nothing in the config. Names like *calm*, *coach*.",
    project: PROJECTS[4]!,
    status: "dropped",
    captured: "2026-12-05T12:44",
    changed: "2026-12-09T10:10",
    handoffs: [],
  },
];

function allSparks(main: Spark): Spark[] {
  return [main, ...OTHERS].sort((a, b) => b.changed.localeCompare(a.changed));
}

// ---------------------------------------------------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------------------------------------------------

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const icon = (name: string) => `<svg class="hh-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${ICONS[name]}"></path></svg>`;
const folder = (root: string | null) => (root ? root.split("/").pop()! : "No project");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (at: string) => `${Number(at.slice(8, 10))} ${MONTHS[Number(at.slice(5, 7)) - 1]}`;
const hhmm = (at: string) => at.slice(11, 16);
/** "10:52" today, "15 Dec" before. */
const when = (at: string) => (at.startsWith(TODAY) ? hhmm(at) : day(at));
const whenFull = (at: string) => (at.startsWith(TODAY) ? `today ${hhmm(at)}` : `${day(at)} ${hhmm(at)}`);

const STATUS: Record<Status, { word: string; tone?: string; icon: string }> = {
  captured: { word: "Captured", tone: "info", icon: "file" },
  "handed-off": { word: "Handed off", tone: "success", icon: "send" },
  dropped: { word: "Dropped", icon: "x" },
};
const badge = (s: Status) => `<span class="hh-badge"${STATUS[s].tone ? ` data-tone="${STATUS[s].tone}"` : ""}>${icon(STATUS[s].icon)} ${STATUS[s].word}</span>`;

const formWord = (h: Handoff) => (h.form === "markdown" ? "Markdown" : `${AGENTS[h.agent!].label} command`);

/** Inline markdown: code spans, bold, italics. */
function inline(text: string): string {
  return esc(text)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>");
}

/** Block markdown for notes: headings (shifted by `shift` levels), lists, fenced code, paragraphs. */
function md(text: string, shift: number): string {
  const out: string[] = [];
  const lines = text.split("\n");
  let para: string[] = [];
  let list: { tag: "ul" | "ol"; items: string[] } | null = null;
  const flush = () => {
    if (para.length) out.push(`<p>${inline(para.join(" "))}</p>`);
    para = [];
    if (list) out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i)}</li>`).join("")}</${list.tag}>`);
    list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith("```")) {
      flush();
      const code: string[] = [];
      while (++i < lines.length && !lines[i]!.startsWith("```")) code.push(lines[i]!);
      out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
      continue;
    }
    const h = /^(#{1,6}) (.*)$/.exec(line);
    const ul = /^- (.*)$/.exec(line);
    const ol = /^\d+\. (.*)$/.exec(line);
    if (h) {
      flush();
      const level = Math.min(6, h[1]!.length + shift);
      out.push(`<h${level}>${inline(h[2]!)}</h${level}>`);
    } else if (ul || ol) {
      if (para.length) flush();
      const tag = ul ? "ul" : "ol";
      if (list && list.tag !== tag) flush();
      list ??= { tag, items: [] };
      list.items.push((ul ?? ol)![1]!);
    } else if (line.trim() === "") flush();
    else {
      if (list) flush();
      para.push(line);
    }
  }
  flush();
  return out.join("\n");
}

/** First prose line of a note, for list rows and cards. */
function excerpt(note: string): string {
  const line = note.split("\n").find((l) => l.trim() && !l.startsWith("#") && !l.startsWith("```"));
  if (!line) return "";
  const plain = line.replace(/^(- |\d+\. )/, "").replace(/[`*]/g, "");
  return plain.length > 90 ? `${plain.slice(0, 88)}…` : plain;
}

/** Copy as markdown: `# <title>`, blank line, the note, then `Project: <root>` when set. */
function markdownCopy(s: { title: string; note: string; project: string | null }): string {
  return [`# ${s.title}`, s.note, s.project ? `Project: ${s.project}` : ""].filter(Boolean).join("\n\n");
}

/** Copy agent command: exactly `<bin> "$(cat <<'SPARK_xxxx'\n<markdown>\nSPARK_xxxx\n)"`; no cd, no flags. */
function commandCopy(agent: AgentId, markdown: string, suffix: string): string {
  return `${AGENTS[agent].bin} "$(cat <<'SPARK_${suffix}'\n${markdown}\nSPARK_${suffix}\n)"`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Shared chrome (from the running Command Center, scripts/tmp-dump.ts) with the new Sparks nav entry
// ---------------------------------------------------------------------------------------------------------------------

type Variant = "A" | "B" | "C";
const VARIANTS: { id: Variant; label: string }[] = [
  { id: "A", label: "A · Pages: list page, a page per Spark" },
  { id: "B", label: "B · Two panes: Spark list beside the open Spark" },
  { id: "C", label: "C · Board: status columns, Spark in a drawer" },
];

interface PageOpts {
  variant: Variant;
  title: string;
  route: "sparks" | "feed";
  captured: number;
  main: string;
  after?: string;
  announce?: string;
  script?: string;
}

function navLink(href: string, iconName: string, label: string, current: boolean, count?: string) {
  return `<a href="${href}"${current ? ' aria-current="page"' : ""}>${icon(iconName)} ${label}${count ?? ""}</a>`;
}

function page(o: PageOpts): string {
  const count = (n: number, words: string) => `<span class="hh-side-nav-count">${n}<span class="hh-visually-hidden"> ${words}</span></span>`;
  return `<!doctype html>
<!-- THROWAWAY PROTOTYPE · Sparks preview, variant ${o.variant} (issue #76). Generated by web/prototype/sparks/build.ts. Not production. -->
<html lang="en" data-theme="hermes-flight-director">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(o.title)} · Hermes Hub · Prototype ${o.variant}</title>
<link rel="icon" type="image/svg+xml" href="../../assets/favicon.svg">
<link rel="stylesheet" href="../../assets/app.css">
<link rel="stylesheet" href="../../assets/sparks-proto.css">
</head>
<body>
<div id="root"><a class="hh-skip-link" href="#main">Skip to content</a>
<header class="hh-app-bar"><span class="hh-tooltip-anchor"><button type="button" class="hh-icon-button" data-variant="ghost" aria-label="Hide navigation" aria-controls="side-nav" aria-expanded="true" aria-describedby="tip-nav">${icon("menu")}</button><span class="hh-tooltip" role="tooltip" id="tip-nav">Hide navigation · [</span></span><span class="hh-app-bar-brand">Hub · 127.0.0.1:4747</span><span class="hh-live-value" data-live="true">Pending · 1</span>${
    o.route === "feed" ? '<span class="hh-mono-sm hh-app-bar-stat">1 Round in the Feed · arrival order</span>' : ""
  }<span class="hh-app-bar-spacer"></span><span class="hh-connection" data-state="live"><span class="hh-connection-lamp" aria-hidden="true"></span><span>Live</span><span class="hh-connection-detail">since 09:02</span></span><span class="hh-tooltip-anchor"><button type="button" class="hh-icon-button" data-variant="ghost" aria-label="Keyboard shortcuts" aria-describedby="tip-keys">${icon("keyboard")}</button><span class="hh-tooltip" role="tooltip" id="tip-keys">Keyboard shortcuts · ?</span></span><span class="hh-tooltip-anchor"><a class="hh-icon-button" data-variant="ghost" href="#" aria-label="Settings" aria-describedby="tip-set">${icon("settings")}</a><span class="hh-tooltip" role="tooltip" id="tip-set">Settings</span></span></header>
<div class="hh-app-shell"><nav class="hh-side-nav hh-app-shell-nav" id="side-nav" aria-label="Command Center">${[
    navLink("../capture/open.html", "bay", "Feed", o.route === "feed", count(1, "pending")),
    navLink("#", "image", "Design Reviews", false, count(1, "in review")),
    navLink("../list/default.html", "file", "Sparks", o.route === "sparks", count(o.captured, "Captured")),
    navLink("#", "check", "Answered log", false),
    navLink("#", "user", "Agents", false, count(2, "sessions")),
    navLink("#", "settings", "Settings", false),
  ].join("")}</nav>
<main id="main" class="hh-app-shell-main" tabindex="-1">
${o.main}
</main></div>
${o.after ?? ""}
<div class="hh-visually-hidden" role="status" aria-live="polite" aria-atomic="true">${o.announce ? `<span>${esc(o.announce)}</span>` : ""}</div>
</div>
${o.script ? `<script>${o.script}</script>` : ""}
</body>
</html>
`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Shared Spark pieces (small parts only; every variant owns its layout)
// ---------------------------------------------------------------------------------------------------------------------

function projectOptions(selected: string | null): string {
  return [`<option value=""${selected === null ? " selected" : ""}>No project</option>`, ...PROJECTS.map((p) => `<option value="${esc(p)}"${p === selected ? " selected" : ""}>${esc(folder(p))}</option>`)].join("");
}

function projectField(id: string, project: string | null, inline = true): string {
  return `<div class="hh-field${inline ? " proto-field-inline" : ""}"><label class="hh-label" for="${id}">Project</label><select class="hh-select" id="${id}" aria-describedby="${id}-hint">${projectOptions(project)}</select><p class="hh-hint hh-mono-sm" id="${id}-hint">${project ? esc(project) : "Handoffs carry no project path."}</p></div>`;
}

/** The Handoff menu button; open, it drops the menu (last-used agent first) and a preview of what the focused item copies. */
function handoffMenu(spark: Spark, o: { open: boolean; align?: "start" | "end"; narrow?: boolean; size?: "sm" }): string {
  const btn = `<button type="button" class="hh-button" data-variant="primary"${o.size ? ` data-size="${o.size}"` : ""} id="handoff-btn" aria-haspopup="menu" aria-expanded="${o.open}"${o.open ? ' aria-controls="handoff-menu"' : ""}>${icon("send")} Handoff ${icon("chevron-down")}</button>`;
  if (!o.open) return `<div class="hh-menu-anchor">${btn}</div>`;
  const items = AGENT_ORDER.map(
    (a, i) =>
      `<button type="button" role="menuitem"${i === 0 ? " autofocus" : ' tabindex="-1"'}>${icon("copy")} Copy ${AGENTS[a].label} command${a === LAST_USED ? ' <span class="hh-badge">Last used</span>' : ""}</button>`,
  ).join("");
  const preview = commandCopy(LAST_USED, markdownCopy(spark), "r7c2");
  return `<div class="hh-menu-anchor">${btn}<div class="proto-handoff-drop" data-align="${o.align ?? "start"}"${o.narrow ? ' data-size="narrow"' : ""}>
<div class="hh-menu" role="menu" id="handoff-menu" aria-labelledby="handoff-btn">${items}<hr class="hh-divider"><button type="button" role="menuitem" tabindex="-1">${icon("markdown")} Copy as markdown</button></div>
<div class="hh-popover hh-stack proto-copy-text" role="group" aria-labelledby="handoff-preview-h"><p class="hh-label" id="handoff-preview-h">Copies · ${AGENTS[LAST_USED].label} command</p><div class="hh-prose"><pre><code>${esc(preview)}</code></pre></div><p class="hh-hint">Paste it in a terminal. No <code class="hh-mono-sm">cd</code>, no flags: the project path is in the text. Each copy records a Handoff.</p></div>
</div></div>`;
}

/** The note: rendered markdown with Edit, or (editing) a markdown textarea with Save and Cancel. */
function noteBlock(spark: Spark, o: { editing: boolean; level: number; id: string }): string {
  const h = `h${o.level}`;
  if (o.editing)
    return `<div class="hh-stack"><div class="hh-field"><label class="hh-label" for="${o.id}-note">Note · markdown</label><textarea class="hh-textarea hh-mono" id="${o.id}-note" rows="13" aria-describedby="${o.id}-note-hint" autofocus>${esc(NOTE_DRAFT)}</textarea><p class="hh-hint" id="${o.id}-note-hint">⌘↵ saves · Esc cancels. The note stays editable after a Handoff; Handoffs keep the text they copied.</p></div><div class="hh-row"><button type="button" class="hh-button" data-variant="primary" aria-keyshortcuts="Meta+Enter Control+Enter">${icon("check")} Save note <kbd class="hh-kbd" aria-hidden="true">⌘↵</kbd></button><button type="button" class="hh-button" data-variant="ghost">Cancel</button><span class="hh-mono-sm">Unsaved · 1 line added</span></div></div>`;
  const body = spark.note
    ? `<div class="hh-body hh-prose hh-measure">${md(spark.note, o.level - 1)}</div>`
    : `<p class="hh-body-sm">No note yet. A title is enough; add detail when it helps the Handoff.</p>`;
  return `<div class="hh-stack"><div class="proto-head"><${h} class="hh-heading-md" id="${o.id}-note-h">Note</${h}><button type="button" class="hh-button" data-variant="ghost" data-size="sm" aria-describedby="${o.id}-note-h">${icon("markdown")} ${spark.note ? "Edit note" : "Add a note"}</button></div>${body}</div>`;
}

/** Status actions beside the Handoff menu. Dropped: Restore only, never a Handoff menu. */
function statusActions(spark: Spark, size?: "sm"): string {
  const sz = size ? ` data-size="${size}"` : "";
  if (spark.status === "dropped") return `<button type="button" class="hh-button" data-variant="primary"${sz}>${icon("refresh")} Restore</button>`;
  return [
    spark.status === "handed-off" ? `<button type="button" class="hh-button"${sz}>${icon("arrow-left")} Set back to Captured</button>` : "",
    `<button type="button" class="hh-button" data-variant="ghost"${sz}>${icon("x")} Drop</button>`,
  ].join("");
}

function droppedAlert(spark: Spark): string {
  return `<div class="hh-alert" data-tone="info" role="status"><span class="hh-badge" data-tone="info">${icon("x")} Dropped</span><strong>Set aside ${whenFull(spark.changed)}</strong><div class="hh-body-sm">A Dropped Spark has no Handoff. Restore returns it to Captured; the note and any Handoff history stay as they are.</div></div>`;
}

function snapshot(h: Handoff, open: boolean, id: string): string {
  return `<details class="hh-detection"${open ? " open" : ""}><summary class="hh-detection-summary" id="${id}-s">${icon("chevron-down")} ${open ? "Snapshot" : "Show snapshot"}<span class="hh-visually-hidden"> of the ${hhmm(h.at)} Handoff</span></summary><div class="hh-stack proto-copy-text"><dl class="hh-dl"><dt>Title</dt><dd>${esc(h.title)}</dd><dt>Project</dt><dd class="hh-mono-sm">${h.project ? esc(h.project) : "No project"}</dd></dl><div class="hh-prose"><pre><code>${esc(h.form === "markdown" ? markdownCopy(h) : commandCopy(h.agent!, markdownCopy(h), h.suffix!))}</code></pre></div></div></details>`;
}

const HISTORY_NOTE = "Each copy is recorded with the title and note exactly as they were. Records can't be edited.";
const NO_HISTORY: Record<Status, string> = {
  captured: "No Handoffs yet. Copy the Spark from Handoff to record the first.",
  "handed-off": "No Handoffs yet. Copy the Spark from Handoff to record the first.",
  dropped: "No Handoffs. Restore the Spark to hand it off.",
};

function historyTable(spark: Spark, level: number, id: string): string {
  const h = `h${level}`;
  const head = `<${h} class="hh-heading-md" id="${id}-hist-h">Handoff history <span class="hh-mono">· ${spark.handoffs.length}</span></${h}>`;
  if (!spark.handoffs.length) return `${head}<p class="hh-body-sm">${NO_HISTORY[spark.status]}</p>`;
  const rows = spark.handoffs
    .map(
      (ho, i) =>
        // The snapshot gets its own full-width row under its entry, so an open snapshot never stretches the entry row.
        `<tr><td class="hh-mono">${whenFull(ho.at)}</td><td>${ho.form === "markdown" ? icon("markdown") : icon("code")} ${formWord(ho)}</td><td class="hh-mono" title="${esc(ho.project ?? "")}">${esc(folder(ho.project))}</td></tr><tr><td colspan="3">${snapshot(ho, i === spark.handoffs.length - 1, `${id}-snap-${i}`)}</td></tr>`,
    )
    .join("");
  return `${head}<p class="hh-body-sm">${HISTORY_NOTE}</p><div class="hh-table-wrap" data-density="compact" role="region" tabindex="0" aria-label="Handoff history, newest first"><table class="hh-table"><caption class="hh-visually-hidden">Handoff history, newest first</caption><thead><tr><th scope="col">Copied</th><th scope="col">Form</th><th scope="col">Project</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function historyList(spark: Spark, level: number, id: string): string {
  const h = `h${level}`;
  const head = `<${h} class="hh-heading-md" id="${id}-hist-h">Handoff history <span class="hh-mono">· ${spark.handoffs.length}</span></${h}>`;
  if (!spark.handoffs.length) return `${head}<p class="hh-body-sm">${NO_HISTORY[spark.status]}</p>`;
  return `${head}<p class="hh-body-sm">${HISTORY_NOTE}</p><ul class="hh-list" aria-labelledby="${id}-hist-h">${spark.handoffs
    .map(
      (ho, i) =>
        `<li class="hh-list-row"><div class="hh-list-row-main hh-stack"><span class="hh-body-sm"><strong>${ho.form === "markdown" ? icon("markdown") : icon("code")} ${formWord(ho)}</strong></span><span class="hh-mono-sm">${whenFull(ho.at)} · <span title="${esc(ho.project ?? "")}">${esc(folder(ho.project))}</span></span>${snapshot(ho, i === spark.handoffs.length - 1, `${id}-snap-${i}`)}</div></li>`,
    )
    .join("")}</ul>`;
}

function lastHandoff(s: Spark): string {
  const h = s.handoffs[0];
  return h ? `<span class="hh-mono-sm">${formWord(h)} · ${when(h.at)}</span>` : `<span class="hh-body-sm">No Handoff yet</span>`;
}

function toast(): string {
  return `<section class="hh-toast-region" data-placement="top" aria-label="Notifications"><div class="hh-toast"><span class="hh-badge" data-tone="success">${icon("check")} Copied</span><span class="hh-body-sm">${AGENTS.claude.label} command copied · Handoff recorded</span><button type="button" class="hh-button" data-variant="ghost" data-size="sm">Dismiss<span class="hh-visually-hidden"> notification</span></button></div></section>`;
}
const TOAST_ANNOUNCE = `${AGENTS.claude.label} command copied · Handoff recorded · Group Feed Rounds by project`;

const statusCounts = (sparks: Spark[]) => ({
  captured: sparks.filter((s) => s.status === "captured").length,
  "handed-off": sparks.filter((s) => s.status === "handed-off").length,
  dropped: sparks.filter((s) => s.status === "dropped").length,
});

const pressed = (on: boolean, label: string, title?: string) =>
  `<button type="button" class="hh-chip" aria-pressed="${on}"${title ? ` title="${esc(title)}"` : ""}>${on ? `${icon("check")} ` : ""}${label}</button>`;

function statusChips(sparks: Spark[], on: Status | null): string {
  const c = statusCounts(sparks);
  return (Object.keys(STATUS) as Status[]).map((s) => pressed(on === s, `${STATUS[s].word} <span class="hh-mono-sm">· ${c[s]}</span>`)).join("");
}

function projectChips(sparks: Spark[]): string {
  const used = [...PROJECTS.filter((p) => sparks.some((s) => s.project === p))];
  return [...used.map((p) => pressed(false, esc(folder(p)), p)), sparks.some((s) => !s.project) ? pressed(false, "No project") : ""].join("");
}

/** Where a Spark's title links: the two Sparks with a page state open it; the rest stay in place (prototype). */
function sparkHref(s: Spark): string {
  if (s.id === "s-feed-groups") return s.status === "handed-off" ? "../spark/handed-off.html" : "../spark/captured.html";
  if (s.id === "s-garmin") return "../spark/dropped.html";
  return "#";
}

const KBD_HINTS = `<ul class="hh-kbd-hints" aria-label="Keyboard shortcuts"><li><kbd class="hh-kbd">i</kbd><span>capture a Spark, from any page</span></li><li><kbd class="hh-kbd">?</kbd><span>all keys</span></li></ul>`;

// ---------------------------------------------------------------------------------------------------------------------
// Capture dialog (`i` from any page), over the Feed. Same in every variant except where the Spark lands.
// ---------------------------------------------------------------------------------------------------------------------

const FEED_MAIN = (await Bun.file(join(HERE, "feed-main.html")).text())
  // The dump came from an in-memory Hub with a placeholder Round; give it realistic copy.
  .replaceAll("CLAUDE·api", "CLAUDE·naplango")
  .replace('<span class="hh-mono-sm">api</span>', '<span class="hh-mono-sm">naplango</span>')
  .replace('title="/tmp/api">api<', `title="${PROJECTS[0]}">naplango<`)
  .replaceAll(">Pick a cache<", ">Cache in front of the lessons API<")
  .replace("<p>ctx</p>", "<p>Lesson pages load in 900 ms on a cold start. A cache cuts that to under 100 ms.</p>")
  .replace(">Which?<", ">Which cache should go in front of <code>/v1/lessons</code>?<")
  .replace('<span class="hh-option-label">A</span>', '<span class="hh-option-label">Redis, shared by every instance</span>')
  .replace('<span class="hh-option-label">B</span>', '<span class="hh-option-label">In-process LRU per instance</span>')
  .replace("received 17:39", "received 10:48");

function captureDialog(variant: Variant): string {
  const lands = variant === "C" ? "It lands at the top of the Captured column." : "It lands in Sparks as Captured.";
  return `<dialog class="hh-dialog" id="capture" aria-labelledby="capture-h" aria-describedby="capture-d"><form method="dialog">
<div class="hh-overlay-head"><h2 class="hh-heading-md" id="capture-h">Capture a Spark</h2><button type="button" class="hh-icon-button" data-variant="ghost" aria-label="Close">${icon("x")}</button></div>
<div class="hh-overlay-body hh-stack">
<p class="hh-body-sm" id="capture-d">${lands} Hand it off later from its Handoff menu.</p>
<div class="hh-field"><label class="hh-label" for="capture-title">Title (required)</label><input class="hh-input" id="capture-title" value="Pin a Round to the top of the Feed" aria-describedby="capture-title-hint" autofocus><p class="hh-hint" id="capture-title-hint">One line. Enter saves.</p></div>
<div class="hh-field"><label class="hh-label" for="capture-note">Note (optional, markdown)</label><textarea class="hh-textarea" id="capture-note" rows="3" placeholder="Why, what shape, open questions" aria-describedby="capture-note-hint"></textarea><p class="hh-hint" id="capture-note-hint">⌘↵ saves from the note. You can edit it at any time.</p></div>
${projectField("capture-project", HUB, false).replace(">Project<", ">Project (optional)<")}
</div>
<div class="hh-overlay-foot"><button type="button" class="hh-button" data-variant="ghost">Cancel <kbd class="hh-kbd" aria-hidden="true">Esc</kbd></button><button type="submit" class="hh-button" data-variant="primary">${icon("check")} Capture Spark <kbd class="hh-kbd" aria-hidden="true">↵</kbd></button></div>
</form></dialog>`;
}

function capturePage(variant: Variant): string {
  const captured = statusCounts(allSparks(mainSpark("handed-off"))).captured;
  return page({
    variant,
    title: "Feed",
    route: "feed",
    captured,
    main: FEED_MAIN,
    after: captureDialog(variant),
    script: "document.getElementById('capture').showModal();",
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// State model: which Spark is shown, how, and the list around it
// ---------------------------------------------------------------------------------------------------------------------

type ListState = "default" | "empty" | "filtered";
type SparkState = "captured" | "editing" | "handoff-menu" | "handed-off" | "dropped";

interface View {
  sparks: Spark[];
  spark: Spark;
  editing: boolean;
  menu: boolean;
  toast: boolean;
}

function sparkView(state: SparkState): View {
  const main = mainSpark(state === "handed-off" || state === "dropped" ? "handed-off" : "captured");
  const sparks = allSparks(main);
  return {
    sparks,
    spark: state === "dropped" ? sparks.find((s) => s.id === "s-garmin")! : main,
    editing: state === "editing",
    menu: state === "handoff-menu",
    toast: state === "handed-off",
  };
}

const LIST_SPARKS = allSparks(mainSpark("handed-off"));

// ---------------------------------------------------------------------------------------------------------------------
// Variant A · Pages
// ---------------------------------------------------------------------------------------------------------------------

function aCapture(autofocus: boolean): string {
  return `<form class="hh-card hh-stack" aria-label="Capture a Spark" action="#"><div class="hh-row proto-capture-row"><div class="hh-field proto-grow"><label class="hh-label" for="cap-title">Capture a Spark</label><input class="hh-input" id="cap-title" placeholder="One line: the Spark" aria-describedby="cap-hint"${autofocus ? " autofocus" : ""}></div>${projectField("cap-project", null).replace(
    /<p class="hh-hint[^]*?<\/p>/,
    "",
  ).replace('aria-describedby="cap-project-hint"', "")}<button type="submit" class="hh-button" data-variant="primary">${icon("check")} Capture</button></div><p class="hh-hint" id="cap-hint">Enter saves it as Captured; add a note on its page. Or press <kbd class="hh-kbd">i</kbd> on any page.</p></form>`;
}

function aList(state: ListState): string {
  const sparks = state === "empty" ? [] : LIST_SPARKS;
  const shown = state === "filtered" ? sparks.filter((s) => s.status === "handed-off") : sparks;
  const c = statusCounts(sparks);
  const head = `<div class="hh-page-head"><h1 class="hh-heading-lg" id="sparks-h">Sparks</h1><span class="hh-mono" role="status">${sparks.length} Sparks · ${c.captured} Captured · last change first</span>${KBD_HINTS}</div>`;
  if (state === "empty")
    return `<section class="hh-page" aria-labelledby="sparks-h">${head}${aCapture(true)}<div class="hh-empty-state"><h2 class="hh-heading-md">No Sparks yet.</h2><p class="hh-body-sm hh-measure">A Spark is a one-line title, an optional markdown note and an optional project. Capture one above or press <kbd class="hh-kbd">i</kbd> on any page; hand it off to Claude Code, Codex or omp when you are ready.</p></div></section>`;
  const tray = `<div class="hh-tray hh-filter-tray" data-density="compact"><div class="hh-field"><label class="hh-label" for="sparks-search">Search</label><input id="sparks-search" class="hh-input" type="search" placeholder="Titles and notes" value=""></div><div role="group" aria-labelledby="f-status" class="hh-row"><span class="hh-label" id="f-status">Status</span>${statusChips(sparks, state === "filtered" ? "handed-off" : null)}</div><div role="group" aria-labelledby="f-project" class="hh-row"><span class="hh-label" id="f-project">Project</span>${projectChips(sparks)}</div><div class="hh-filter-tray-actions"><span class="hh-mono-sm" role="status">Showing ${shown.length} of ${sparks.length}</span>${
    state === "filtered" ? `<span aria-hidden="true">·</span><button type="button" class="hh-button" data-variant="ghost" data-size="sm">${icon("x")} Clear filters</button>` : ""
  }</div></div>`;
  const rows = shown
    .map(
      (s) =>
        `<tr><td><a class="hh-link" href="${sparkHref(s)}">${esc(s.title)}</a>${s.note ? `<br><span class="hh-body-sm">${esc(excerpt(s.note))}</span>` : ""}</td><td class="hh-mono-sm" title="${esc(s.project ?? "")}">${esc(folder(s.project))}</td><td>${badge(s.status)}</td><td>${lastHandoff(s)}</td><td class="hh-mono">${when(s.changed)}</td></tr>`,
    )
    .join("");
  const table = `<div class="hh-table-wrap" data-density="compact" role="region" tabindex="0" aria-label="Sparks, last change first"><table class="hh-table"><caption class="hh-visually-hidden">Sparks, last change first</caption><thead><tr><th scope="col">Spark</th><th scope="col">Project</th><th scope="col">Status</th><th scope="col">Last Handoff</th><th scope="col">Changed</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  return `<section class="hh-page" aria-labelledby="sparks-h">${head}${aCapture(false)}${tray}${table}</section>`;
}

function aSpark(v: View): string {
  const s = v.spark;
  const actions =
    s.status === "dropped"
      ? `${droppedAlert(s)}<div class="hh-row">${statusActions(s)}</div>`
      : `<div class="hh-row">${handoffMenu(s, { open: v.menu })}${statusActions(s)}</div>`;
  const details = `<section class="hh-card hh-stack" aria-labelledby="facts-h"><h2 class="hh-heading-md" id="facts-h">Details</h2>${projectField("spark-project", s.project, false)}<dl class="hh-dl"><dt>Status</dt><dd>${STATUS[s.status].word}</dd><dt>Captured</dt><dd class="hh-mono-sm">${whenFull(s.captured)}</dd><dt>Changed</dt><dd class="hh-mono-sm">${whenFull(s.changed)}</dd><dt>Handoffs</dt><dd class="hh-mono-sm">${s.handoffs.length}</dd></dl></section>`;
  return `<section class="hh-page" aria-labelledby="spark-h">
<nav class="hh-breadcrumbs" aria-label="Breadcrumb"><ol><li><a class="hh-link" href="../list/default.html">Sparks</a></li><li><span aria-current="page">${esc(s.title)}</span></li></ol></nav>
<div class="hh-page-head"><h1 class="hh-heading-lg" id="spark-h">${esc(s.title)}</h1>${badge(s.status)}<span class="hh-mono-sm">${esc(folder(s.project))} · captured ${whenFull(s.captured)}</span></div>
${actions}
<div class="proto-detail"><section class="hh-card" aria-label="Note">${noteBlock(s, { editing: v.editing, level: 2, id: "spark" })}</section>${details}</div>
<section class="hh-shelf hh-stack" aria-labelledby="spark-hist-h">${historyTable(s, 2, "spark")}</section>
</section>`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Variant B · Two panes
// ---------------------------------------------------------------------------------------------------------------------

function bIndex(sparks: Spark[], selected: string | null, filter: Status | null): string {
  const shown = filter ? sparks.filter((s) => s.status === filter) : sparks;
  const capture = `<form class="hh-stack" aria-label="Capture a Spark" action="#"><div class="hh-row proto-capture-row"><div class="hh-field proto-grow"><label class="hh-label" for="cap-title">Capture a Spark</label><input class="hh-input" id="cap-title" placeholder="One line: the Spark" aria-describedby="cap-hint"${sparks.length ? "" : " autofocus"}></div><button type="submit" class="hh-button" data-size="sm" data-variant="primary">Capture</button></div><p class="hh-hint" id="cap-hint">Enter saves · <kbd class="hh-kbd">i</kbd> from any page</p></form>`;
  const list = shown.length
    ? `<nav aria-label="Spark list"><ul class="hh-feed-index-list">${shown
        .map(
          (s) =>
            `<li class="hh-feed-index-item"><a class="hh-feed-index-link" href="${sparkHref(s)}"${s.id === selected ? ' aria-current="location"' : ""}><span class="hh-feed-index-meta">${badge(s.status)}<span class="hh-mono-sm" title="${esc(s.project ?? "")}">${esc(folder(s.project))}</span></span><span class="hh-feed-index-title">${esc(s.title)}</span><span class="hh-feed-index-meta">${
              s.handoffs[0] ? `<span class="hh-mono-sm">${formWord(s.handoffs[0])} · ${when(s.handoffs[0].at)}</span>` : `<span class="hh-mono-sm">Captured ${when(s.captured)}</span>`
            }<span class="hh-feed-index-inview">${icon("chevron-right")} Open</span></span></a></li>`,
        )
        .join("")}</ul></nav>`
    : `<p class="hh-body-sm">No Sparks yet. Capture the first above.</p>`;
  const filters = sparks.length
    ? `<fieldset class="hh-feed-index-filters"><legend class="hh-visually-hidden">Filter by status</legend>${statusChips(sparks, filter)}</fieldset><fieldset class="hh-feed-index-filters"><legend class="hh-visually-hidden">Filter by project</legend>${projectChips(sparks)}</fieldset>`
    : "";
  const status = filter
    ? `<span class="hh-row"><span class="hh-mono-sm" role="status">Showing ${shown.length} of ${sparks.length}</span><span aria-hidden="true">·</span><button type="button" class="hh-button" data-variant="ghost" data-size="sm">Clear filters</button></span>`
    : `<span class="hh-mono-sm" role="status">${sparks.length ? `Showing ${sparks.length} of ${sparks.length}` : "0 Sparks"}</span>`;
  return `<aside class="hh-feed-index hh-panel" data-density="compact" aria-labelledby="index-h"><div class="hh-feed-index-head"><h2 class="hh-heading-md" id="index-h">Spark list</h2>${status}</div>${capture}${filters}${list}${KBD_HINTS}</aside>`;
}

function bPanel(v: View): string {
  const s = v.spark;
  const head = `<div class="proto-head"><div class="hh-stack"><div class="hh-row">${badge(s.status)}<span class="hh-mono-sm">captured ${whenFull(s.captured)}</span></div><h2 class="hh-heading-lg" id="spark-h">${esc(s.title)}</h2></div>${
    s.status === "dropped" ? `<div class="hh-row">${statusActions(s)}</div>` : `<div class="hh-row">${statusActions(s)}${handoffMenu(s, { open: v.menu, align: "end" })}</div>`
  }</div>`;
  return `<section class="hh-panel hh-stack" aria-labelledby="spark-h">${head}${s.status === "dropped" ? droppedAlert(s) : ""}${projectField("spark-project", s.project)}<hr class="hh-divider">${noteBlock(s, { editing: v.editing, level: 3, id: "spark" })}<hr class="hh-divider">${historyTable(s, 3, "spark")}</section>`;
}

function bPage(sparks: Spark[], selected: string | null, filter: Status | null, panel: string): string {
  const c = statusCounts(sparks);
  return `<section class="hh-page" aria-labelledby="sparks-h"><div class="hh-page-head"><h1 class="hh-heading-lg" id="sparks-h">Sparks</h1><span class="hh-mono">${sparks.length} Sparks · ${c.captured} Captured · last change first</span></div><div class="hh-feed">${bIndex(sparks, selected, filter)}<div class="hh-feed-column">${panel}</div></div></section>`;
}

function bList(state: ListState): string {
  if (state === "empty")
    return bPage([], null, null, `<section class="hh-panel" aria-labelledby="ph-h"><div class="hh-empty-state"><h2 class="hh-heading-md" id="ph-h">No Sparks yet.</h2><p class="hh-body-sm hh-measure">A Spark is a one-line title, an optional markdown note and an optional project. Capture one in the list or press <kbd class="hh-kbd">i</kbd> on any page; it opens here.</p></div></section>`);
  return bPage(
    LIST_SPARKS,
    null,
    state === "filtered" ? "handed-off" : null,
    `<section class="hh-panel" aria-labelledby="ph-h"><div class="hh-empty-state"><h2 class="hh-heading-md" id="ph-h">No Spark open</h2><p class="hh-body-sm">Select a Spark in the list to read its note and hand it off.</p></div></section>`,
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Variant C · Board
// ---------------------------------------------------------------------------------------------------------------------

const COLUMN_EMPTY: Record<Status, string> = {
  captured: "No Captured Sparks · capture one above",
  "handed-off": "No Sparks handed off yet",
  dropped: "Nothing dropped",
};

function cCard(s: Spark, selected: boolean, drawer: boolean): string {
  const ex = s.note ? `<p class="hh-body-sm">${esc(excerpt(s.note))}</p>` : "";
  return `<li><article class="hh-card hh-stack proto-card" aria-labelledby="card-${s.id}"${selected ? ' data-selected="true"' : ""}><h3 class="hh-body" id="card-${s.id}"><strong>${esc(s.title)}</strong></h3>${ex}<div class="hh-row"><span class="hh-mono-sm" title="${esc(s.project ?? "")}">${esc(folder(s.project))}</span><span aria-hidden="true">·</span>${lastHandoff(s)}</div><div class="hh-row"><button type="button" class="hh-button" data-size="sm" aria-expanded="${selected}"${drawer ? ' aria-controls="spark-drawer"' : ""} aria-describedby="card-${s.id}">${selected ? `${icon("chevron-right")} In the drawer` : "Open"}</button></div></article></li>`;
}

function cBoard(sparks: Spark[], selected: string | null, filter: Status | null, drawer: string): string {
  const c = statusCounts(sparks);
  const capture = `<form class="hh-stack" aria-label="Capture a Spark" action="#"><div class="hh-row proto-capture-row"><div class="hh-field proto-grow"><label class="hh-label" for="cap-title">Capture a Spark</label><input class="hh-input" id="cap-title" placeholder="One line: the Spark" aria-describedby="cap-hint"${sparks.length ? "" : " autofocus"}></div><button type="submit" class="hh-button" data-size="sm" data-variant="primary">Capture</button></div><p class="hh-hint" id="cap-hint">Enter saves · <kbd class="hh-kbd">i</kbd> from any page</p></form>`;
  const columns = (Object.keys(STATUS) as Status[])
    .map((st) => {
      const col = sparks.filter((s) => s.status === st);
      const hidden = filter !== null && filter !== st;
      const body = hidden
        ? `<li class="hh-strip-bay-slot hh-lane-slot"><p class="hh-body-sm">${c[st]} ${STATUS[st].word} hidden by the filter</p></li>`
        : col.length
          ? col.map((s) => cCard(s, s.id === selected, drawer !== "")).join("")
          : `<li class="hh-strip-bay-slot hh-lane-slot"><p class="hh-body-sm">${COLUMN_EMPTY[st]}</p></li>`;
      return `<li class="hh-shelf hh-lane" aria-labelledby="col-${st}-h"><div class="hh-lane-head"><h2 class="hh-heading-md" id="col-${st}-h">${icon(STATUS[st].icon)} ${STATUS[st].word}</h2><span class="hh-mono">${c[st]}</span></div>${st === "captured" ? capture : ""}<ul class="hh-strip-bay-list hh-lane-list" aria-label="${STATUS[st].word} Sparks">${body}</ul></li>`;
    })
    .join("");
  const shown = filter ? sparks.filter((s) => s.status === filter).length : sparks.length;
  const tools = sparks.length
    ? `<div class="hh-tray hh-filter-tray" data-density="compact"><div class="hh-field"><label class="hh-label" for="sparks-search">Search</label><input id="sparks-search" class="hh-input" type="search" placeholder="Titles and notes" value=""></div><div role="group" aria-labelledby="f-status" class="hh-row"><span class="hh-label" id="f-status">Status</span>${statusChips(sparks, filter)}</div><div role="group" aria-labelledby="f-project" class="hh-row"><span class="hh-label" id="f-project">Project</span>${projectChips(sparks)}</div><div class="hh-filter-tray-actions"><span class="hh-mono-sm" role="status">Showing ${shown} of ${sparks.length}</span>${
        filter ? `<span aria-hidden="true">·</span><button type="button" class="hh-button" data-variant="ghost" data-size="sm">${icon("x")} Clear filters</button>` : ""
      }</div></div>`
    : "";
  return `<section class="hh-page" aria-labelledby="sparks-h"><div class="hh-page-head"><h1 class="hh-heading-lg" id="sparks-h">Sparks</h1><span class="hh-mono">${sparks.length} Sparks · ${c.captured} Captured · newest first in each column</span>${KBD_HINTS}</div>${tools}<div class="hh-lanes-layout"><ul class="hh-lanes proto-board" aria-label="Sparks by status · 3 columns">${columns}</ul>${drawer}</div></section>`;
}

function cDrawer(v: View): string {
  const s = v.spark;
  const actions =
    s.status === "dropped"
      ? `${droppedAlert(s)}<div class="hh-row">${statusActions(s, "sm")}</div>`
      : `<div class="hh-row">${handoffMenu(s, { open: v.menu, narrow: true })}${statusActions(s, "sm")}</div>`;
  return `<aside class="hh-drawer" id="spark-drawer" aria-labelledby="drawer-h"><div class="hh-overlay-head"><h2 class="hh-heading-md" id="drawer-h">${esc(s.title)}</h2><button type="button" class="hh-icon-button" data-variant="ghost" data-size="sm" aria-label="Close Spark drawer">${icon("x")}</button></div><div class="hh-overlay-body hh-stack"><div class="hh-row">${badge(s.status)}<span class="hh-mono-sm">captured ${whenFull(s.captured)}</span></div>${actions}${projectField("spark-project", s.project, false)}<hr class="hh-divider">${noteBlock(s, { editing: v.editing, level: 3, id: "spark" })}<hr class="hh-divider">${historyList(s, 3, "spark")}</div></aside>`;
}

function cList(state: ListState): string {
  if (state === "empty") return cBoard([], null, null, "");
  return cBoard(LIST_SPARKS, null, state === "filtered" ? "handed-off" : null, "");
}

// ---------------------------------------------------------------------------------------------------------------------
// Pages × states
// ---------------------------------------------------------------------------------------------------------------------

const PAGES: { id: string; label: string; states: { id: string; label: string }[] }[] = [
  {
    id: "list",
    label: "Sparks",
    states: [
      { id: "default", label: "8 Sparks across all statuses" },
      { id: "empty", label: "First visit, nothing captured" },
      { id: "filtered", label: "Status filter on: Handed off" },
    ],
  },
  { id: "capture", label: "Quick capture (i)", states: [{ id: "open", label: "Dialog over the Feed, title typed, project chosen" }] },
  {
    id: "spark",
    label: "A Spark",
    states: [
      { id: "captured", label: "Captured, no Handoff yet" },
      { id: "editing", label: "Editing the note" },
      { id: "handoff-menu", label: "Handoff menu open, copy previewed" },
      { id: "handed-off", label: "Handed off: history, snapshot, toast" },
      { id: "dropped", label: "Dropped: Restore, no Handoff menu" },
    ],
  },
];

function render(variant: Variant, pageId: string, state: string): string {
  if (pageId === "capture") return capturePage(variant);
  if (pageId === "list") {
    const st = state as ListState;
    const sparks = st === "empty" ? [] : LIST_SPARKS;
    const main = variant === "A" ? aList(st) : variant === "B" ? bList(st) : cList(st);
    return page({ variant, title: "Sparks", route: "sparks", captured: statusCounts(sparks).captured, main });
  }
  const v = sparkView(state as SparkState);
  const main =
    variant === "A"
      ? aSpark(v)
      : variant === "B"
        ? bPage(v.sparks, v.spark.id, null, bPanel(v))
        : cBoard(v.sparks, v.spark.id, null, cDrawer(v));
  return page({
    variant,
    title: variant === "A" ? `${v.spark.title} · Sparks` : "Sparks",
    route: "sparks",
    captured: statusCounts(v.sparks).captured,
    main,
    after: v.toast ? toast() : "",
    announce: v.toast ? TOAST_ANNOUNCE : undefined,
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Write the bundle and the manifest
// ---------------------------------------------------------------------------------------------------------------------

rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, "assets"), { recursive: true });
const css = Bun.spawnSync(["bun", "build", "web/src/app.css", "--outdir", join(OUT, "assets")], { cwd: ROOT, stdout: "inherit", stderr: "inherit" });
if (css.exitCode !== 0) throw new Error("bun build web/src/app.css failed");
copyFileSync(join(HERE, "sparks-proto.css"), join(OUT, "assets/sparks-proto.css"));
copyFileSync(join(ROOT, "web/src/assets/favicon.svg"), join(OUT, "assets/favicon.svg"));

let files = 0;
for (const { id: variant } of VARIANTS)
  for (const p of PAGES)
    for (const s of p.states) {
      const file = join(OUT, variant, p.id, `${s.id}.html`);
      mkdirSync(dirname(file), { recursive: true });
      await Bun.write(file, render(variant, p.id, s.id));
      files++;
    }

const manifest = {
  variants: VARIANTS,
  pages: PAGES.map((p) => ({
    id: p.id,
    label: p.label,
    states: p.states.map((s) => ({ id: s.id, label: s.label, targets: Object.fromEntries(VARIANTS.map((v) => [v.id, `${v.id}/${p.id}/${s.id}.html`])) })),
  })),
  rubric: {
    scale: { min: 1, max: 5, labels: { "1": "Poor", "3": "OK", "5": "Great" } },
    criteria: [
      { id: "scan", label: "Scanning many Sparks", detail: "Find one among dozens by title, project and status" },
      { id: "capture", label: "Speed of capture", detail: "From a thought to a Captured Spark without leaving the page" },
      { id: "handoff", label: "Clarity of Handoff", detail: "What gets copied, for which agent, and what was recorded" },
      { id: "fit", label: "Fit with the Command Center", detail: "Feels like the Feed, Answered log and Agents" },
    ],
  },
  recommended: "B",
};
await Bun.write(join(HERE, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Wrote ${files} pages to ${OUT} and ${join(HERE, "manifest.json")}`);
