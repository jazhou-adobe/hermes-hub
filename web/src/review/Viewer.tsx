import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { HistoryEntry, ReviewViewerView, ViewerFrame, ViewerScope } from "../../../src/hub/engine.ts";
import { draftCount, pageWord, verdictWord, type VerdictWord } from "../../../src/schema/review-counts.ts";
import type { CarryEntryDoc, CommentDoc, Review, RubricDoc, VariantDoc } from "../../../src/schema/types.ts";
import type { CommentDraftsDoc, DesignDraftValue, Draft, ScopeDraft } from "../../../src/schema/validate.ts";
import { closeReview, deleteReview, dismissRound, openPreview, redirectRound, reviewViewer, saveCommentDrafts, saveDraft, sendRevision } from "../api.ts";
import { hhmm, OUTCOME_WORDS, plural } from "../format.ts";
import { Icon } from "../icons.tsx";
import { isTextField } from "../keys.tsx";
import { Markdown } from "../markdown.tsx";
import { linkClick, navigate } from "../router.ts";
import { announce, getState, notePreviewGeneration, useStore } from "../store.ts";
import { Callsign } from "../feed/Round.tsx";

const DEBOUNCE_MS = 500;
/** The `/r/*` CSP sandbox, duplicated on the frame (design-review-viewer spec: Frames): never `allow-same-origin` or `allow-top-navigation`. */
const FRAME_SANDBOX = "allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox";
/**
 * A dev server through the Preview proxy (revision-contents spec §7): `allow-same-origin` keeps the
 * Preview port's own origin (Next serves nothing to an opaque one), isolated from the Hub by its port.
 */
const PREVIEW_SANDBOX = "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox";
/** The dev-server Revision behind `preview` frames: its Round, and the dev server's origin. */
const PreviewContext = createContext<{ roundId: string; upstream: string } | null>(null);
const VIEWPORTS = [1440, 834, 390] as const;
type Viewport = (typeof VIEWPORTS)[number];
type ThemeChoice = "light" | "dark" | "system";
/** At most this many Board tiles hold a live frame at once (design-review-viewer spec: Layout: Board). */
const LIVE_TILES = 8;
const THEMES: [ThemeChoice, string][] = [
  ["light", "Light"],
  ["dark", "Dark"],
  ["system", "System"],
];

const STATUS: Record<Review["status"], { word: string; tone: string }> = {
  in_review: { word: "In review", tone: "pending" },
  open: { word: "Open", tone: "info" },
  approved: { word: "Approved", tone: "success" },
  rejected: { word: "Rejected", tone: "destructive" },
  closed: { word: "Closed", tone: "expired" },
};

// ── Remembered per browser (design-review-viewer spec) ─────────────────────────────────────

interface Prefs {
  viewport: Viewport;
  fit: boolean;
  theme: ThemeChoice;
  variants: "side" | "one";
  layout: "rail" | "board";
  /** The Pages column and the Feedback rail, each shown or hidden to give the design more room. */
  pagesColumn: boolean;
  feedback: boolean;
}
const PREFS_KEY = "hermes-hub.viewer";
const DEFAULT_PREFS: Prefs = { viewport: 1440, fit: true, theme: "system", variants: "side", layout: "rail", pagesColumn: true, feedback: true };

function loadPrefs(): Prefs {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") as Partial<Prefs>;
    return {
      viewport: VIEWPORTS.includes(saved.viewport as Viewport) ? (saved.viewport as Viewport) : DEFAULT_PREFS.viewport,
      fit: typeof saved.fit === "boolean" ? saved.fit : DEFAULT_PREFS.fit,
      theme: THEMES.some(([t]) => t === saved.theme) ? (saved.theme as ThemeChoice) : DEFAULT_PREFS.theme,
      variants: saved.variants === "one" ? "one" : "side",
      layout: saved.layout === "board" ? "board" : "rail",
      pagesColumn: saved.pagesColumn !== false,
      feedback: saved.feedback !== false,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

const atKey = (drId: string) => `hermes-hub.viewer.at.${drId}`;
const keyOf = (s: { page: string; state: string }) => `${s.page}/${s.state}`;

/** A media query's live match: the Command Center's own scheme (System, ADR 0005) and the iPad layout. */
function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const mq = matchMedia(query);
    const on = () => setMatches(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return matches;
}

/**
 * Screenshots (design-review-viewer spec: Viewer states): the one preset nearest the image's pixel
 * width, read as a @1x, @2x or @3x capture. Null when the width is unknown: every preset stays.
 */
function nearestPreset(width: number | null): Viewport | null {
  if (width === null || width <= 0) return null;
  let best: { p: Viewport; d: number } | null = null;
  for (const ratio of [1, 2, 3]) {
    for (const p of VIEWPORTS) {
      const d = Math.abs(width / ratio - p);
      if (!best || d < best.d) best = { p, d };
    }
  }
  return best!.p;
}

function scopeDraftOf(design: DesignDraftValue, key: string): ScopeDraft | undefined {
  return design.scopes?.find((s) => keyOf(s) === key);
}

/** Merges `patch` into one page × state's Draft; a key set to undefined is removed, and an empty entry is dropped. */
function withScope(design: DesignDraftValue, scope: { page: string; state: string }, patch: Partial<ScopeDraft>): DesignDraftValue {
  const list = design.scopes ?? [];
  const key = keyOf(scope);
  const merged: ScopeDraft = { ...(list.find((s) => keyOf(s) === key) ?? { page: scope.page, state: scope.state }), ...patch };
  if (merged.verdict === undefined) {
    delete merged.verdict;
    delete merged.hmr_generation; // the stamp belongs to the Verdict
  }
  if (!merged.scores?.length) delete merged.scores;
  const rest = list.filter((s) => keyOf(s) !== key);
  const empty = merged.verdict === undefined && merged.scores === undefined;
  return { ...design, scopes: empty ? rest : [...rest, merged] };
}

type Scores = { criterion: string; value: number; note?: string }[];

function setScore(scores: Scores, criterion: string, value: number | undefined, note: string | undefined): Scores {
  const rest = scores.filter((s) => s.criterion !== criterion);
  if (value === undefined) return rest;
  return [...rest, { criterion, value, ...(note?.trim() ? { note } : {}) }];
}

// ── Comment threads (design-review-viewer spec: Threads, Carries) ──────────────────────────

const ACTION_WORDS: Record<CommentDoc["thread"][number]["action"], string> = {
  comment: "commented",
  resolved: "resolved",
  declined: "declined",
  reply: "replied",
  reopened: "reopened",
  withdrawn: "withdrew",
};

function statusWord(c: CommentDoc): { word: string; tone?: string } {
  if (c.status === "open") return { word: "Open", tone: "pending" };
  if (c.status === "resolved") return { word: "Resolved", tone: "success" };
  if (c.status === "withdrawn") return { word: "Withdrawn", tone: "expired" };
  const reason = [...c.thread].reverse().find((e) => e.by === "agent" && e.action === "declined")?.text;
  return { word: `Agent declined${reason ? `: ${reason}` : ""}`, tone: "warning" };
}

const CARRY_WORDS: Record<CarryEntryDoc["disposition"], string> = {
  resolved: "Agent says resolved",
  declined: "Agent says declined",
  reply: "Agent asks",
};

const EMPTY_DRAFTS: CommentDraftsDoc = { new: [], resolve: [], reopen: [], withdraw: [] };

// ── The page ───────────────────────────────────────────────────────────────────────────────

/** `/reviews/<dr_id>`: the latest Revision of a Design Review, whatever its status. */
export function ReviewViewer({ id }: { id: string }) {
  const [data, setData] = useState<ReviewViewerView | null>(null);
  const [missing, setMissing] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const refetch = useCallback(
    () =>
      reviewViewer(id).then(
        (d) => {
          setData(d);
          setMissing(null);
        },
        (err: unknown) => setMissing(err instanceof Error ? err.message : String(err)),
      ),
    [id],
  );
  useEffect(() => {
    void refetch();
  }, [refetch]);

  // Live: any event on a Round of this Design Review (a new Revision, a Send, a Supersede, a Draft) re-reads it.
  const touched = useStore((s) => s.touched);
  const dataRef = useRef(data);
  dataRef.current = data;
  useEffect(() => {
    const d = dataRef.current;
    if (!touched || !d) return;
    const related =
      touched.id === d.pending?.id ||
      touched.id === d.revision.round_id ||
      getState().rounds.find((r) => r.id === touched.id)?.revision?.design_review_id === id;
    if (related) void refetch();
  }, [touched, id, refetch]);

  if (missing && !data) {
    return (
      <section className="hh-page" aria-labelledby="nf-h">
        <h1 className="hh-heading-lg" id="nf-h">
          Not found
        </h1>
        <p className="hh-body">No Design Review {id} on this Hub.</p>
        <p>
          <a className="hh-link" href="/" onClick={linkClick("/")}>
            Open the Feed
          </a>
        </p>
      </section>
    );
  }
  if (!data) {
    return (
      <div aria-busy="true" className="hh-stack">
        <p className="hh-body-sm">Loading the Design Review…</p>
        <span className="hh-skeleton" data-shape="strip"></span>
      </div>
    );
  }
  // A new pending Revision (or none after Send) starts its Round Draft afresh; Comment Drafts reload from the Hub.
  return <ViewerBody key={data.pending?.id ?? `none-${data.revision.round_id}`} data={data} refetch={refetch} sent={sent} onSent={setSent} />;
}

/** A Round Draft the Hub accepts: an unfinished Mix (fewer than two variants, or no note) stays local until it is complete. */
function savable(design: DesignDraftValue): DesignDraftValue {
  const pick = design.pick;
  if (pick && "mix" in pick && (pick.mix.length < 2 || !pick.note.trim())) {
    const { pick: _unfinished, ...rest } = design;
    return rest;
  }
  return design;
}

function ViewerBody({
  data,
  refetch,
  sent,
  onSent,
}: {
  data: ReviewViewerView;
  refetch: () => Promise<void>;
  /** What the last action did ("Revision sent"); kept by the page across the remount a Send causes. */
  sent: string | null;
  onSent: (what: string | null) => void;
}) {
  const drId = data.design_review_id;
  const pending = data.pending;
  const n = data.revision.n;
  const variants = data.revision.variants;
  const rubric = data.revision.rubric;
  const shortcuts = useStore((s) => s.settings.shortcuts);
  const offline = useStore((s) => s.connection === "offline");
  const nextReview = useStore((s) => s.rounds.find((r) => r.status === "pending" && r.revision && r.revision.design_review_id !== drId)?.revision?.design_review_id ?? null);
  const systemDark = useMedia("(prefers-color-scheme: dark)");
  // iPad (touch) and narrow windows: the page × state column becomes a Pages sheet; the rail stays.
  const sheet = useMedia("(pointer: coarse), (max-width: 64rem)");

  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  useEffect(() => localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)), [prefs]);
  const theme: "light" | "dark" = prefs.theme === "system" ? (systemDark ? "dark" : "light") : prefs.theme;
  const board = prefs.layout === "board";
  // Dev-server sources: Comments and Verdicts carry the last HMR generation the viewer saw (design-review spec).
  const upstream = data.revision.source_kind === "dev_server" ? new URL(data.revision.source).origin : null;
  const hmr = useStore((s) => (upstream ? s.hmr[upstream] : undefined));
  const stamp: { hmr_generation?: number } = upstream ? { hmr_generation: hmr ?? 0 } : {};

  const navigable = data.scopes.map(keyOf);
  const allKeys = [...navigable, ...data.removed.map(keyOf)];
  const [at, setAt] = useState<string>(() => {
    const asked = new URLSearchParams(location.search).get("at") ?? localStorage.getItem(atKey(drId));
    return asked && allKeys.includes(asked) ? asked : navigable[0]!;
  });
  const current = allKeys.includes(at) ? at : navigable[0]!;
  useEffect(() => localStorage.setItem(atKey(drId), current), [drId, current]);
  const scope = data.scopes.find((s) => keyOf(s) === current) ?? null;
  const removedScope = scope ? null : data.removed.find((s) => keyOf(s) === current)!;
  const scopeRef = scope ?? removedScope!;

  const [tab, setTab] = useState<"scope" | "overall" | "history">("scope");
  const [shownVariant, setShownVariant] = useState<string | null>(variants[0]?.id ?? null);

  // The Round Draft: Verdicts, Pick, scores and the overall Verdict (saved to the pending Revision's Round).
  const [design, setDesign] = useState<DesignDraftValue>(() => pending?.draft?.design ?? {});
  const [message, setMessage] = useState(pending?.draft?.message ?? "");
  const roundTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const roundUnsaved = useRef<Draft | null>(null);
  const pendingId = pending?.id ?? null;
  const flushRound = useCallback(async () => {
    clearTimeout(roundTimer.current);
    const draft = roundUnsaved.current;
    roundUnsaved.current = null;
    if (draft && pendingId) await saveDraft(pendingId, draft);
  }, [pendingId]);
  function saveRound(nextDesign: DesignDraftValue, nextMessage: string) {
    if (!pending) return;
    roundUnsaved.current = { design: savable(nextDesign), ...(nextMessage ? { message: nextMessage } : {}) };
    clearTimeout(roundTimer.current);
    roundTimer.current = setTimeout(() => void flushRound().catch(() => {}), DEBOUNCE_MS);
  }
  function updateDesign(next: DesignDraftValue) {
    setDesign(next);
    saveRound(next, message);
  }

  // Comment Drafts live on the Design Review in any status (design-review-viewer spec: Drafts).
  const [drafts, setDrafts] = useState<CommentDraftsDoc>(data.comment_drafts ?? EMPTY_DRAFTS);
  const draftsRef = useRef(drafts);
  const draftTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const draftsDirty = useRef(false);
  const flushDrafts = useCallback(async () => {
    clearTimeout(draftTimer.current);
    if (!draftsDirty.current) return;
    draftsDirty.current = false;
    const d = draftsRef.current;
    await saveCommentDrafts(drId, { ...d, new: d.new.filter((x) => x.text.trim()) });
  }, [drId]);
  function updateDrafts(next: CommentDraftsDoc) {
    draftsRef.current = next;
    setDrafts(next);
    draftsDirty.current = true;
    clearTimeout(draftTimer.current);
    draftTimer.current = setTimeout(() => void flushDrafts().catch(() => {}), DEBOUNCE_MS);
  }
  useEffect(
    () => () => {
      void flushRound().catch(() => {});
      void flushDrafts().catch(() => {});
    },
    [flushRound, flushDrafts],
  );

  const [panel, setPanel] = useState<"dismiss" | "redirect" | null>(null);
  const [dismissNote, setDismissNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const closeDialog = useRef<HTMLDialogElement>(null);
  const deleteDialog = useRef<HTMLDialogElement>(null);
  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await deleteReview(drId);
      announce(`Design Review deleted: ${data.title}`);
      navigate("/reviews");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }
  const framesRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const pagesDialog = useRef<HTMLDialogElement>(null);

  const words = new Map(data.scopes.map((s) => [keyOf(s), verdictWord(s, scopeDraftOf(design, keyOf(s))?.verdict, pending !== null, n)]));
  const pages = new Map<string, { label: string; scopes: ViewerScope[] }>();
  for (const s of data.scopes) {
    const p = pages.get(s.page) ?? { label: s.page_label, scopes: [] };
    p.scopes.push(s);
    pages.set(s.page, p);
  }
  // Verdicts are per page (design-review-viewer spec: Verdicts): one Verdict, written on each of its states.
  const pageWords = new Map([...pages].map(([id, p]) => [id, pageWord(p.scopes.map((s) => words.get(keyOf(s))!))]));
  const approved = [...pageWords.values()].filter((w) => w.approved).length;
  const approvedText = `${approved} of ${plural(pages.size, "page")} approved`;
  /** The page's Round Draft Verdict when every state holds the same one. */
  const pageDraft = (page: string): ScopeDraft["verdict"] | undefined => {
    const verdicts = pages.get(page)!.scopes.map((s) => scopeDraftOf(design, keyOf(s))?.verdict);
    return verdicts.every((v) => v === verdicts[0]) ? verdicts[0] : undefined;
  };
  const openCount = (key: string) => data.comments.filter((c) => c.status === "open" && keyOf(c) === key).length;
  const pendingDrafts = draftCount(drafts);

  // Screenshots: plain images, one preset (the nearest to the capture's width), no theme toggle.
  const imageMode = scope !== null && scope.frames.length > 0 && scope.frames.every((f) => f.kind === "image");
  const imagePreset = imageMode ? nearestPreset(scope.frames[0]!.width) : null;
  const viewport: Viewport = imagePreset ?? prefs.viewport;

  async function act(fn: () => Promise<void>, what: string) {
    if (offline) {
      setError("Offline: cannot reach the Hub. Your Drafts stay here.");
      return;
    }
    setBusy(true);
    setError(null);
    onSent(null);
    try {
      await flushRound();
      await flushDrafts();
      await fn();
      announce(`${what}: ${data.title}`);
      onSent(what);
      await refetch();
      requestAnimationFrame(() => document.getElementById("viewer-h")?.focus());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function send() {
    if (!pending || busy) return;
    const pick = design.pick;
    if (pick && "mix" in pick && (pick.mix.length < 2 || !pick.note.trim())) {
      setTab("overall");
      setError("A Mix needs two or more variants and a note.");
      return;
    }
    const overall = design.overall ?? {};
    void act(
      () =>
        sendRevision(pending.id, {
          overall: { verdict: overall.verdict ?? null, ...(overall.note?.trim() ? { note: overall.note } : {}) },
          ...(design.scopes?.length ? { scopes: design.scopes } : {}),
          ...(pick ? { pick } : {}),
          ...(design.variant_scores?.length ? { variant_scores: design.variant_scores } : {}),
        }),
      "Revision sent",
    );
  }

  function toggleVerdict(verdict: "approve" | "reject" | null) {
    if (!pending || !scope) return;
    const patch = pageDraft(scope.page) === verdict ? { verdict: undefined } : { verdict, ...stamp };
    updateDesign(pages.get(scope.page)!.scopes.reduce((d, s) => withScope(d, s, patch), design));
  }

  function step(delta: number) {
    const i = navigable.indexOf(current);
    const next = navigable[i === -1 ? 0 : Math.min(navigable.length - 1, Math.max(0, i + delta))];
    if (next) setAt(next);
  }

  function fullScreen(el: Element | null) {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void el?.requestFullscreen?.();
  }

  // Keys (design-review-viewer spec: Keys): never in a text field except ⌘↵; single keys follow Settings.
  const keysRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keysRef.current = (e: KeyboardEvent) => {
    if (e.defaultPrevented || document.querySelector("dialog[open]")) return;
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      if (!pending) return;
      e.preventDefault();
      send();
      return;
    }
    if (!shortcuts || e.metaKey || e.ctrlKey || e.altKey || isTextField(e.target as Element)) return;
    const k = e.key;
    if (k === "j" || k === "k") step(k === "j" ? 1 : -1);
    else if ((k === "a" || k === "r") && pending && scope) toggleVerdict(k === "a" ? "approve" : "reject");
    else if (k === "c" && scope) {
      setTab("scope");
      setPrefs((p) => ({ ...p, feedback: true }));
      requestAnimationFrame(() => composerRef.current?.focus());
    } else if (k === "v" && !imagePreset) setPrefs((p) => ({ ...p, viewport: VIEWPORTS[(VIEWPORTS.indexOf(p.viewport) + 1) % VIEWPORTS.length]! }));
    else if (k === "t" && !imageMode) setPrefs((p) => ({ ...p, theme: THEMES[(THEMES.findIndex(([t]) => t === p.theme) + 1) % THEMES.length]![0] }));
    else if (k === "b") setPrefs((p) => ({ ...p, layout: p.layout === "board" ? "rail" : "board" }));
    else if (k === "p" && !sheet) setPrefs((p) => ({ ...p, pagesColumn: !p.pagesColumn }));
    else if (k === "]") setPrefs((p) => ({ ...p, feedback: !p.feedback }));
    else if (k === "f") fullScreen(framesRef.current);
    else return;
    e.preventDefault();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keysRef.current(e);
    document.addEventListener("keydown", on);
    return () => document.removeEventListener("keydown", on);
  }, []);

  const variantLabel = (v: string | null) => (v === null ? null : (variants.find((x) => x.id === v)?.label ?? v));
  const frames = scope ? (prefs.variants === "one" && scope.frames.length > 1 ? scope.frames.filter((f) => f.variant === shownVariant).slice(0, 1) : scope.frames) : [];
  const shownFrames = frames.length ? frames : (scope?.frames.slice(0, 1) ?? []);
  const scopeTitle = scope ? `${scope.page_label} · ${scope.state_label}` : `${scopeRef.page} · ${scopeRef.state}`;
  const warnings = data.revision.warnings.filter((w) => w.code === "root_relative_urls");
  const frameTitle = (s: ViewerScope, f: ViewerFrame) =>
    `${data.title}, ${s.page_label} · ${s.state_label}${f.variant ? `, ${variantLabel(f.variant)}` : ""}, ${viewport} px wide${f.kind === "image" ? ", screenshot" : `, ${theme}`}`;

  function pick(key: string) {
    setAt(key);
    pagesDialog.current?.close();
  }

  /** A Board tile opens its page × state (and variant) in Rail (design-review-viewer spec: Layout: Board). */
  function openTile(key: string, variant: string | null) {
    setAt(key);
    if (variant !== null) setShownVariant(variant);
    setPrefs((p) => ({ ...p, layout: "rail" }));
  }

  const tabs = [
    ["scope", "This page/state"],
    ["overall", "Overall"],
    ["history", "History"],
  ] as const;

  const scopeNav = (
    <nav className="hh-viewer-scopes" id="viewer-scopes" aria-label="Pages and states">
      <div className="hh-viewer-panel-head">
        <p className="hh-label hh-viewer-scopes-head">{approvedText}</p>
        {sheet ? null : <PanelToggle open name="pages" keyName="p" controls="viewer-scopes" onToggle={() => setPrefs((p) => ({ ...p, pagesColumn: false }))} />}
      </div>
      {[...pages.entries()].map(([pageId, page]) => {
        const pw = pageWords.get(pageId)!;
        return (
          <section key={pageId} className="hh-viewer-scope-group" aria-label={page.label}>
            <h2 className="hh-label hh-viewer-page-head">
              <span>{page.label}</span>
              <span className="hh-badge" data-tone={pw.tone}>
                {pw.word}
              </span>
            </h2>
            <ul className="hh-viewer-scope-list">
              {page.scopes.map((s) => {
                const key = keyOf(s);
                const open = openCount(key);
                return (
                  <li key={key}>
                    <button type="button" className="hh-viewer-scope" aria-current={key === current ? "true" : undefined} onClick={() => pick(key)}>
                      <span className="hh-viewer-scope-name">{s.state_label}</span>
                      {open ? <span className="hh-mono-sm">{plural(open, "open Comment")}</span> : null}
                      {s.changed ? (
                        <span className="hh-badge" data-tone="info">
                          changed
                        </span>
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      {data.removed.length ? (
        <section className="hh-viewer-scope-group" aria-label="Page removed">
          <h2 className="hh-label">Page removed</h2>
          <ul className="hh-viewer-scope-list">
            {data.removed.map((s) => {
              const key = keyOf(s);
              return (
                <li key={key}>
                  <button type="button" className="hh-viewer-scope" aria-current={key === current ? "true" : undefined} onClick={() => pick(key)}>
                    <span className="hh-viewer-scope-name">
                      {s.page} · {s.state}
                    </span>
                    <span className="hh-mono-sm">{plural(openCount(key), "open Comment")}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </nav>
  );
  const source = `${data.revision.source}${data.revision.source_ref ? ` · ${data.revision.source_ref}` : ""}`;

  return (
    <section
      className="hh-viewer"
      aria-labelledby="viewer-h"
      data-sheet={sheet ? "true" : undefined}
      data-scopes={sheet ? "off" : prefs.pagesColumn ? undefined : "collapsed"}
      data-rail={prefs.feedback ? undefined : "collapsed"}
    >
      <header className="hh-viewer-head">
        <span className="hh-badge" data-tone={STATUS[data.status].tone}>
          {STATUS[data.status].word}
        </span>
        {pending ? <Callsign name={pending.session.callsign} /> : null}
        <h1 className="hh-heading-md hh-viewer-title" id="viewer-h" tabIndex={-1}>
          {data.title} · Rev {n}
        </h1>
        <code className="hh-mono-sm hh-viewer-source" title={source}>
          {source}
        </code>
        {data.revision.context ? (
          <details className="hh-viewer-context">
            <summary className="hh-button" data-size="sm" data-variant="ghost">
              Context
            </summary>
            <Markdown className="hh-body-sm hh-prose hh-viewer-context-body" text={data.revision.context} />
          </details>
        ) : null}
        {sheet ? (
          <>
            <button type="button" className="hh-button" data-size="sm" aria-haspopup="dialog" onClick={() => pagesDialog.current?.showModal()}>
              <Icon name="menu" /> Pages
            </button>
            <span className="hh-body-sm">
              {scopeTitle} · {approvedText}
            </span>
          </>
        ) : null}
      </header>

      {sheet ? (
        <dialog ref={pagesDialog} className="hh-dialog hh-viewer-sheet" aria-label="Pages and states">
          <div className="hh-overlay-head hh-row">
            <h2 className="hh-heading-md">Pages</h2>
            <button type="button" className="hh-button" data-variant="ghost" data-size="sm" onClick={() => pagesDialog.current?.close()}>
              Done
            </button>
          </div>
          <div className="hh-overlay-body">{scopeNav}</div>
        </dialog>
      ) : prefs.pagesColumn ? (
        scopeNav
      ) : (
        <div className="hh-viewer-strip" data-side="scopes">
          <PanelToggle open={false} name="pages" keyName="p" controls="viewer-scopes" onToggle={() => setPrefs((p) => ({ ...p, pagesColumn: true }))} />
        </div>
      )}

      <PreviewContext.Provider value={upstream ? { roundId: data.revision.round_id, upstream } : null}>
      <section className="hh-viewer-stage" aria-label={board ? "Board: every page" : `Design: ${scopeTitle}`}>
        <div className="hh-viewer-toolbar" role="toolbar" aria-label="View">
          <ToggleGroup label="Viewport">
            {VIEWPORTS.filter((v) => imagePreset === null || v === imagePreset).map((v) => (
              <button key={v} type="button" className="hh-chip" aria-pressed={viewport === v} onClick={() => setPrefs((p) => ({ ...p, viewport: v }))}>
                {v}
              </button>
            ))}
          </ToggleGroup>
          {board ? null : (
            <ToggleGroup label="Scale">
              <button type="button" className="hh-chip" aria-pressed={prefs.fit} onClick={() => setPrefs((p) => ({ ...p, fit: true }))}>
                Fit
              </button>
              <button type="button" className="hh-chip" aria-pressed={!prefs.fit} onClick={() => setPrefs((p) => ({ ...p, fit: false }))}>
                100%
              </button>
            </ToggleGroup>
          )}
          {imageMode ? null : (
            <ToggleGroup label="Theme">
              {THEMES.map(([t, label]) => (
                <button key={t} type="button" className="hh-chip" aria-pressed={prefs.theme === t} onClick={() => setPrefs((p) => ({ ...p, theme: t }))}>
                  {label}
                </button>
              ))}
            </ToggleGroup>
          )}
          {!board && scope && scope.frames.length > 1 ? (
            <ToggleGroup label="Variants">
              <button type="button" className="hh-chip" aria-pressed={prefs.variants === "side"} onClick={() => setPrefs((p) => ({ ...p, variants: "side" }))}>
                Side by side
              </button>
              <button type="button" className="hh-chip" aria-pressed={prefs.variants === "one"} onClick={() => setPrefs((p) => ({ ...p, variants: "one" }))}>
                One at a time
              </button>
              {prefs.variants === "one"
                ? scope.frames.map((f) => (
                    <button key={f.variant} type="button" className="hh-chip" aria-pressed={shownVariant === f.variant} onClick={() => setShownVariant(f.variant)}>
                      {variantLabel(f.variant)}
                    </button>
                  ))
                : null}
            </ToggleGroup>
          ) : null}
          <button
            type="button"
            className="hh-button"
            data-size="sm"
            aria-pressed={board}
            aria-keyshortcuts="b"
            onClick={() => setPrefs((p) => ({ ...p, layout: board ? "rail" : "board" }))}
          >
            Board <kbd className="hh-kbd" aria-hidden="true">b</kbd>
          </button>
          <button type="button" className="hh-button" data-size="sm" aria-keyshortcuts="f" onClick={() => fullScreen(framesRef.current)}>
            Full screen <kbd className="hh-kbd" aria-hidden="true">f</kbd>
          </button>
          {pending && !prefs.feedback ? (
            <span className="hh-row hh-viewer-toolbar-end">
              <button type="button" className="hh-button" data-size="sm" data-variant="primary" aria-keyshortcuts="Meta+Enter Control+Enter" aria-disabled={offline || busy || undefined} onClick={send}>
                <Icon name="send" /> Send
              </button>
            </span>
          ) : null}
        </div>
        {warnings.length ? (
          <div className="hh-alert" data-tone="warning" role="note">
            <span className="hh-badge" data-tone="warning">Paths</span>
            <p className="hh-body-sm">
              {plural(warnings.reduce((a, w) => a + w.files.length, 0), "file")} use root-relative URLs and may not load: {warnings.flatMap((w) => w.files).join(", ")}
            </p>
          </div>
        ) : null}
        {board ? (
          <Board
            rootRef={framesRef}
            pages={[...pages].map(([id, p]) => ({
              id,
              label: p.label,
              scope: p.scopes[0]!,
              word: pageWords.get(id)!,
              open: p.scopes.reduce((sum, s) => sum + openCount(keyOf(s)), 0),
            }))}
            currentPage={scope?.page ?? null}
            variantLabel={variantLabel}
            viewportOf={(f) => nearestPreset(f.kind === "image" ? f.width : null) ?? prefs.viewport}
            theme={theme}
            frameTitle={frameTitle}
            onOpen={openTile}
          />
        ) : (
          <div className="hh-viewer-frames" ref={framesRef} data-count={shownFrames.length}>
            {!scope ? (
              <p className="hh-body-sm hh-viewer-empty">
                Rev {n} no longer has this page × state. Its open Comments still go to the Agent with every Send.
              </p>
            ) : (
              shownFrames.map((f) => (
                <figure key={f.variant ?? "only"} className="hh-viewer-cell">
                  {f.variant !== null ? (
                    <figcaption className="hh-row hh-viewer-cell-head">
                      <span className="hh-label">{variantLabel(f.variant)}</span>
                      {data.revision.recommended === f.variant ? (
                        <span className="hh-recommended">
                          <Icon name="check" /> Recommended
                        </span>
                      ) : null}
                      <button type="button" className="hh-button" data-variant="ghost" data-size="sm" onClick={(e) => fullScreen(e.currentTarget.closest("figure"))}>
                        Full screen<span className="hh-visually-hidden">: {variantLabel(f.variant)}</span>
                      </button>
                    </figcaption>
                  ) : null}
                  {f.src ? (
                    <Render frame={f} src={f.src} viewport={viewport} fit={prefs.fit} theme={theme} title={frameTitle(scope, f)} />
                  ) : (
                    <p className="hh-body-sm hh-viewer-empty">This Revision's Contents are no longer served.</p>
                  )}
                </figure>
              ))
            )}
          </div>
        )}
      </section>
      </PreviewContext.Provider>

      {prefs.feedback ? null : (
        <div className="hh-viewer-strip" data-side="rail">
          <PanelToggle open={false} name="feedback" keyName="]" controls="viewer-rail" onToggle={() => setPrefs((p) => ({ ...p, feedback: true }))} />
        </div>
      )}
      <aside className="hh-viewer-rail" id="viewer-rail" aria-label="Feedback" hidden={!prefs.feedback}>
        <div className="hh-viewer-panel-head">
        <div className="hh-tabs" role="tablist" aria-label="Feedback">
          {tabs.map(([t, label], i) => (
            <button
              key={t}
              type="button"
              role="tab"
              className="hh-tab"
              id={`viewer-tab-${t}`}
              aria-selected={tab === t}
              aria-controls={`viewer-panel-${t}`}
              tabIndex={tab === t ? 0 : -1}
              onClick={() => setTab(t)}
              onKeyDown={(e) => {
                if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
                e.preventDefault();
                const next = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length]![0];
                setTab(next);
                document.getElementById(`viewer-tab-${next}`)?.focus();
              }}
            >
              {label}
            </button>
          ))}
        </div>
          <PanelToggle open name="feedback" keyName="]" controls="viewer-rail" onToggle={() => setPrefs((p) => ({ ...p, feedback: false }))} />
        </div>
        <div className="hh-tab-panel hh-viewer-rail-body" role="tabpanel" id={`viewer-panel-${tab}`} aria-labelledby={`viewer-tab-${tab}`}>
          {tab === "scope" ? (
            <ScopeTab
              key={current}
              title={scopeTitle}
              scopeRef={scopeRef}
              scope={scope}
              word={scope ? pageWords.get(scope.page)! : null}
              pageLabel={scope?.page_label ?? scopeRef.page}
              stateCount={scope ? pages.get(scope.page)!.scopes.length : 0}
              pageVerdict={scope ? pageDraft(scope.page) : undefined}
              draft={scopeDraftOf(design, current)}
              pending={pending !== null}
              rubric={variants.length ? undefined : rubric}
              comments={data.comments.filter((c) => keyOf(c) === current)}
              carry={data.revision.carry}
              drafts={drafts}
              variants={variants}
              shownVariant={prefs.variants === "one" ? shownVariant : null}
              viewport={viewport}
              theme={theme}
              stamp={stamp}
              composerRef={composerRef}
              onVerdict={toggleVerdict}
              onScores={(scores) => scope && updateDesign(withScope(design, scope, { scores }))}
              onDrafts={updateDrafts}
            />
          ) : tab === "overall" ? (
            <OverallTab
              data={data}
              design={design}
              pending={pending !== null}
              rubric={rubric}
              variants={variants}
              onDesign={updateDesign}
            />
          ) : (
            <HistoryTab history={data.history} scopes={data.scopes} rubric={rubric} variantLabel={variantLabel} />
          )}
        </div>

        {panel === "dismiss" && pending ? (
          <section className="hh-panel hh-inline-panel hh-stack" id="viewer-dismiss" aria-labelledby="viewer-dismiss-h">
            <h2 className="hh-heading-md" id="viewer-dismiss-h">
              Dismiss Rev {n}
            </h2>
            <p className="hh-body-sm">
              {pending.session.callsign} gets Outcome <strong>dismissed</strong>. Comment Drafts stay for the next Revision; Verdicts, Pick and scores are kept as
              Not sent.
            </p>
            <label className="hh-label" htmlFor="viewer-dismiss-note">
              Note (optional)
            </label>
            <textarea id="viewer-dismiss-note" className="hh-textarea" value={dismissNote} onChange={(e) => setDismissNote(e.target.value)} />
            <div className="hh-row">
              <button
                type="button"
                className="hh-button"
                data-variant="destructive"
                disabled={busy}
                onClick={() => void act(() => dismissRound(pending.id, dismissNote.trim() ? { note: dismissNote } : {}), "Revision dismissed")}
              >
                <Icon name="x" /> Dismiss Revision
              </button>
              <button type="button" className="hh-button" data-variant="ghost" onClick={() => setPanel(null)}>
                Keep reviewing
              </button>
            </div>
          </section>
        ) : null}
        {panel === "redirect" && pending ? (
          <section className="hh-panel hh-inline-panel hh-stack" id="viewer-redirect" aria-labelledby="viewer-redirect-h">
            <h2 className="hh-heading-md" id="viewer-redirect-h">
              Redirect {pending.session.callsign}
            </h2>
            <label className="hh-label" htmlFor="viewer-redirect-msg">
              Do this instead (required)
            </label>
            <textarea
              id="viewer-redirect-msg"
              className="hh-textarea"
              value={message}
              onChange={(e) => {
                setMessage(e.target.value);
                saveRound(design, e.target.value);
              }}
            />
            <div className="hh-row">
              <button
                type="button"
                className="hh-button"
                data-variant="primary"
                disabled={busy}
                onClick={() => {
                  if (!message.trim()) {
                    setError(`Say what ${pending.session.callsign} should do instead.`);
                    document.getElementById("viewer-redirect-msg")?.focus();
                    return;
                  }
                  void act(() => redirectRound(pending.id, { message }), "Revision redirected");
                }}
              >
                <Icon name="arrow-right" /> Send redirect
              </button>
              <button type="button" className="hh-button" data-variant="ghost" onClick={() => setPanel(null)}>
                Keep reviewing
              </button>
            </div>
          </section>
        ) : null}

        {error ? (
          <p className="hh-error" role="alert">
            <span className="hh-badge" data-tone={offline ? "expired" : "destructive"}>
              {offline ? "Offline" : "Error"}
            </span>{" "}
            {error}
          </p>
        ) : null}
        {sent && !pending ? (
          <div className="hh-alert" data-tone="info" role="status">
            <span className="hh-badge" data-tone="success">Sent</span>
            <p className="hh-body-sm">
              {sent}. The Design Review is {STATUS[data.status].word.toLowerCase()}.{" "}
              {nextReview ? (
                <a className="hh-link" href={`/reviews/${nextReview}`} onClick={linkClick(`/reviews/${nextReview}`)}>
                  Next pending Revision
                </a>
              ) : null}
            </p>
          </div>
        ) : null}

        <div className="hh-answer-bar hh-viewer-actions">
          <div className="hh-answer-bar-row">
            <span className="hh-mono-sm">
              {approvedText}
              {pendingDrafts ? ` · ${plural(pendingDrafts, "Draft")}` : ""}
            </span>
            <span className="hh-row">
              {pending ? (
                <>
                  {(
                    [
                      ["redirect", "Redirect"],
                      ["dismiss", "Dismiss"],
                    ] as const
                  ).map(([p, label]) => (
                    <button
                      key={p}
                      type="button"
                      className="hh-button"
                      data-size="sm"
                      aria-expanded={panel === p}
                      aria-controls={`viewer-${p}`}
                      onClick={() => setPanel(panel === p ? null : p)}
                    >
                      {label}
                    </button>
                  ))}
                </>
              ) : null}
              {data.status !== "closed" ? (
                <button type="button" className="hh-button" data-size="sm" data-variant="ghost" onClick={() => closeDialog.current?.showModal()}>
                  Close review
                </button>
              ) : (
                <button type="button" className="hh-button" data-size="sm" data-variant="destructive" disabled={busy} onClick={() => deleteDialog.current?.showModal()}>
                  <Icon name="trash" /> Delete review
                </button>
              )}
              {pending ? (
                <button
                  type="button"
                  className="hh-button"
                  data-variant="primary"
                  aria-keyshortcuts="Meta+Enter Control+Enter"
                  aria-disabled={offline || busy || undefined}
                  onClick={send}
                >
                  <Icon name="send" /> Send{" "}
                  <kbd className="hh-kbd" aria-hidden="true">
                    ⌘↵
                  </kbd>
                  <span className="hh-visually-hidden">Command Enter</span>
                </button>
              ) : null}
            </span>
          </div>
          {pendingDrafts && !pending ? <p className="hh-body-sm">Drafts go out with the next Revision's Send.</p> : null}
        </div>
      </aside>

      <dialog ref={closeDialog} className="hh-dialog" aria-labelledby="close-review-h">
        <div className="hh-overlay-head">
          <h2 className="hh-heading-md" id="close-review-h">
            Close this Design Review?
          </h2>
        </div>
        <div className="hh-overlay-body hh-stack">
          <p className="hh-body">
            {pending
              ? `Rev ${n} is cancelled without feedback and ${data.title} ends Closed.`
              : `${data.title} ends Closed without a Verdict.`}{" "}
            Comment Drafts are kept; a later Revision reopens it.
          </p>
        </div>
        <div className="hh-overlay-foot">
          <button type="button" className="hh-button" onClick={() => closeDialog.current?.close()}>
            Keep open
          </button>
          <button
            type="button"
            className="hh-button"
            data-variant="destructive"
            onClick={() => {
              closeDialog.current?.close();
              void act(() => closeReview(drId), "Design Review closed");
            }}
          >
            Close review
          </button>
        </div>
      </dialog>
      <DeleteReviewDialog dialogRef={deleteDialog} title={data.title} revisions={n} onDelete={() => void remove()} />
    </section>
  );
}

/** Confirms deleting a Closed Design Review: nothing on this Hub keeps it afterwards. */
export function DeleteReviewDialog({
  dialogRef,
  title,
  revisions,
  onDelete,
}: {
  dialogRef: RefObject<HTMLDialogElement | null>;
  title: string;
  revisions: number;
  onDelete: () => void;
}) {
  return (
    <dialog ref={dialogRef} className="hh-dialog" aria-labelledby="delete-review-h">
      <div className="hh-overlay-head">
        <h2 className="hh-heading-md" id="delete-review-h">
          Delete {title}?
        </h2>
      </div>
      <div className="hh-overlay-body hh-stack">
        <p className="hh-body">
          Its {plural(revisions, "Revision")}, Comments, Verdicts and Answered log entries are deleted from this Hub, with any files no other Design Review uses. Backups
          taken before now still hold a copy.
        </p>
      </div>
      <div className="hh-overlay-foot">
        <button type="button" className="hh-button" onClick={() => dialogRef.current?.close()}>
          Keep it
        </button>
        <button
          type="button"
          className="hh-button"
          data-variant="destructive"
          onClick={() => {
            dialogRef.current?.close();
            onDelete();
          }}
        >
          <Icon name="trash" /> Delete review
        </button>
      </div>
    </dialog>
  );
}

/**
 * Folds or unfolds a side panel: inside the open panel it points outward ("Hide pages"); on the strip a
 * folded panel leaves at its edge it points back in ("Show pages").
 */
function PanelToggle({ open, name, keyName, controls, onToggle }: { open: boolean; name: "pages" | "feedback"; keyName: string; controls: string; onToggle: () => void }) {
  const label = `${open ? "Hide" : "Show"} ${name}`;
  const outward = name === "pages" ? "arrow-left" : "arrow-right";
  const inward = name === "pages" ? "arrow-right" : "arrow-left";
  return (
    <button
      type="button"
      className="hh-button hh-viewer-panel-toggle"
      data-size="sm"
      data-variant="ghost"
      aria-expanded={open}
      aria-controls={open ? controls : undefined}
      aria-keyshortcuts={keyName}
      title={`${label} (${keyName})`}
      onClick={onToggle}
    >
      <Icon name={open ? outward : inward} />
      <span className="hh-visually-hidden">{label}</span>
    </button>
  );
}

/** A toolbar group named for assistive tech only: its buttons (1440, Fit, Dark…) say what they set. */
function ToggleGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="hh-row hh-viewer-toggles" role="group" aria-label={label}>
      {children}
    </span>
  );
}

/** The wrap's measured size, for Fit. */
function useBox(viewport: Viewport): [RefObject<HTMLDivElement | null>, { w: number; h: number }] {
  const wrap = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ w: number; h: number }>({ w: viewport, h: 640 });
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [wrap, box];
}

/** One render: a framed page, or a screenshot as a plain image (design-review-viewer spec: Viewer states). */
function Render(props: { frame: ViewerFrame; src: string; viewport: Viewport; fit: boolean; theme: "light" | "dark"; title: string; tile?: boolean }) {
  if (props.frame.kind === "image") return <ImageFrame {...props} />;
  if (props.frame.kind === "preview") return <PreviewFrame {...props} />;
  return <DesignFrame {...props} sandbox={FRAME_SANDBOX} />;
}

/**
 * A dev-server page (revision-contents spec §7): the Hub opens the Preview port and mints a one-time
 * enter URL; while the dev server is down, "Dev server not responding" with Retry takes the frame's place.
 */
function PreviewFrame(props: { src: string; viewport: Viewport; fit: boolean; theme: "light" | "dark"; title: string; tile?: boolean }) {
  const preview = useContext(PreviewContext)!;
  const [frame, setFrame] = useState<{ status: "loading" } | { status: "up"; url: string } | { status: "down"; error: string | null }>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setFrame({ status: "loading" });
    openPreview(preview.roundId, props.src).then(
      (p) => {
        if (!live) return;
        notePreviewGeneration(preview.upstream, p.generation);
        setFrame(p.up ? { status: "up", url: p.enter_url } : { status: "down", error: null });
      },
      (err: unknown) => live && setFrame({ status: "down", error: err instanceof Error ? err.message : String(err) }),
    );
    return () => {
      live = false;
    };
  }, [preview.roundId, preview.upstream, props.src, attempt]);
  if (frame.status === "up") return <DesignFrame {...props} src={frame.url} sandbox={PREVIEW_SANDBOX} />;
  if (frame.status === "loading") return <p className="hh-body-sm hh-viewer-empty">Connecting to the dev server…</p>;
  return (
    <div className="hh-viewer-empty" role="status">
      <p className="hh-body-sm">
        Dev server not responding: <span className="hh-mono-sm">{new URL(props.src, preview.upstream).href}</span>
      </p>
      {frame.error ? <p className="hh-body-sm">{frame.error}</p> : null}
      <button type="button" className="hh-button" data-size="sm" onClick={() => setAttempt((a) => a + 1)}>
        Retry
      </button>
    </div>
  );
}

/**
 * The design at a viewport preset: width only; the frame fills the stage height. Fit scales it to the
 * cell's width; 100% scrolls. `color-scheme` is always explicit on the frame (ADR 0005). A Board tile's
 * frame stays out of the tab order: the tile's own button opens it in Rail.
 */
function DesignFrame({
  src,
  sandbox,
  viewport,
  fit,
  theme,
  title,
  tile,
}: {
  src: string;
  sandbox: string;
  viewport: Viewport;
  fit: boolean;
  theme: "light" | "dark";
  title: string;
  tile?: boolean;
}) {
  const [wrap, box] = useBox(viewport);
  const scale = fit ? Math.min(1, box.w / viewport) : 1;
  return (
    <div ref={wrap} className="hh-viewer-frame-wrap" data-fit={fit ? "true" : "false"}>
      {fit ? <span className="hh-mono-sm hh-viewer-scale">{Math.round(scale * 100)}%</span> : null}
      <iframe
        className="hh-design-frame"
        sandbox={sandbox}
        src={src}
        title={title}
        referrerPolicy="no-referrer"
        tabIndex={tile ? -1 : undefined}
        style={{ width: `${viewport}px`, height: `${box.h / scale}px`, transform: `scale(${scale})`, colorScheme: theme }}
      />
    </div>
  );
}

/** A screenshot shown at its preset's width (Fit scales it down); tall captures scroll. */
function ImageFrame({ src, viewport, fit, title }: { src: string; viewport: Viewport; fit: boolean; title: string }) {
  const [wrap, box] = useBox(viewport);
  const scale = fit ? Math.min(1, box.w / viewport) : 1;
  return (
    <div ref={wrap} className="hh-viewer-frame-wrap" data-fit={fit ? "true" : "false"} data-kind="image">
      {fit ? <span className="hh-mono-sm hh-viewer-scale">{Math.round(scale * 100)}%</span> : null}
      <img className="hh-design-image" src={src} alt={title} style={{ width: `${viewport * scale}px` }} />
    </div>
  );
}

// ── Board ──────────────────────────────────────────────────────────────────────────────────

/**
 * One live tile per page (× variant), showing the page's first state, loaded when it scrolls into view; at
 * most LIVE_TILES at once, the ones nearest the top. The rest show their label and "Scroll to load"
 * (design-review-viewer spec: Layout: Board). A tile opens its page in Rail.
 */
function Board({
  rootRef,
  pages,
  currentPage,
  variantLabel,
  viewportOf,
  theme,
  frameTitle,
  onOpen,
}: {
  rootRef: RefObject<HTMLDivElement | null>;
  pages: { id: string; label: string; scope: ViewerScope; word: VerdictWord; open: number }[];
  currentPage: string | null;
  variantLabel: (v: string | null) => string | null;
  viewportOf: (f: ViewerFrame) => Viewport;
  theme: "light" | "dark";
  frameTitle: (s: ViewerScope, f: ViewerFrame) => string;
  onOpen: (key: string, variant: string | null) => void;
}) {
  const tiles = pages.flatMap((p) => p.scope.frames.map((f) => ({ id: `${p.id}|${f.variant ?? ""}`, page: p, frame: f })));
  const ids = tiles.map((t) => t.id).join("\n");
  const [visible, setVisible] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const seen = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const id = (e.target as HTMLElement).dataset.tile!;
          if (e.isIntersecting) seen.add(id);
          else seen.delete(id);
        }
        setVisible(new Set(seen));
      },
      { root },
    );
    for (const el of root.querySelectorAll<HTMLElement>("[data-tile]")) observer.observe(el);
    return () => observer.disconnect();
  }, [rootRef, ids]);
  // Tiles are in pages[] order, top to bottom: the first visible ones are the nearest the top.
  const live = new Set(tiles.filter((t) => visible.has(t.id)).slice(0, LIVE_TILES).map((t) => t.id));

  return (
    <div className="hh-viewer-board" ref={rootRef}>
      <ul className="hh-viewer-tiles">
        {tiles.map(({ id, page, frame }) => {
          const label = `${page.label}${frame.variant !== null ? ` · ${variantLabel(frame.variant)}` : ""}`;
          return (
            <li key={id} className="hh-viewer-tile" data-tile={id} data-live={live.has(id) ? "true" : "false"} aria-current={page.id === currentPage ? "true" : undefined}>
              <p className="hh-row hh-viewer-tile-head">
                <span className="hh-label">{label}</span>
                <span className="hh-badge" data-tone={page.word.tone}>
                  {page.word.word}
                </span>
                {page.open ? <span className="hh-mono-sm">{plural(page.open, "open Comment")}</span> : null}
              </p>
              {live.has(id) && frame.src ? (
                <Render frame={frame} src={frame.src} viewport={viewportOf(frame)} fit theme={theme} title={frameTitle(page.scope, frame)} tile />
              ) : (
                <p className="hh-body-sm hh-viewer-tile-placeholder">{frame.src ? "Scroll to load" : "No longer served"}</p>
              )}
              <button type="button" className="hh-viewer-tile-open" onClick={() => onOpen(keyOf(page.scope), frame.variant)}>
                <span className="hh-visually-hidden">Open {label} in Rail</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ── History ────────────────────────────────────────────────────────────────────────────────

const CHANGE_WORDS: Record<NonNullable<CommentDoc["change"]>, string> = {
  new: "commented",
  reopened: "reopened",
  resolved: "resolved",
  withdrawn: "withdrew",
};

function overallWord(verdict: "approve" | "reject" | null): string {
  return verdict === "approve" ? "Approved" : verdict === "reject" ? "Rejected" : "No overall verdict (changes requested)";
}

/** Earlier Revisions' feedback, newest first, with no render: older Contents stop serving (design-review-viewer spec: History). */
function HistoryTab({
  history,
  scopes,
  rubric,
  variantLabel,
}: {
  history: HistoryEntry[];
  scopes: ViewerScope[];
  rubric: RubricDoc | undefined;
  variantLabel: (v: string | null) => string | null;
}) {
  if (history.length === 0) return <p className="hh-body-sm">No Revision has ended yet. Each one lands here with what was sent on it.</p>;
  const scopeLabel = (page: string, state: string) => {
    const s = scopes.find((x) => x.page === page && x.state === state);
    return s ? `${s.page_label} · ${s.state_label}` : `${page} · ${state}`;
  };
  const criterion = (id: string) => rubric?.criteria.find((c) => c.id === id)?.label ?? id;
  const scoreText = (list: { criterion: string; value: number; note?: string }[]) =>
    list.map((s) => `${criterion(s.criterion)} ${s.value}${s.note ? ` (${s.note})` : ""}`).join(", ");
  return (
    <ol className="hh-viewer-history">
      {history.map((h) => {
        const a = h.answer;
        const d = a.design;
        const verdicts = d?.scopes.filter((s) => s.verdict !== null && s.verdict_revision === h.n) ?? [];
        const scored = d?.scopes.filter((s) => s.scores.length) ?? [];
        const byVariant = new Map<string, { criterion: string; value: number; note?: string }[]>();
        for (const s of d?.variant_scores ?? []) byVariant.set(s.variant, [...(byVariant.get(s.variant) ?? []), s]);
        const sent = d?.comments.filter((c) => c.change !== null) ?? [];
        const ns = h.not_sent;
        const notSent = ns
          ? [
              ns.overall?.verdict !== undefined ? "overall Verdict" : null,
              ns.scopes?.some((s) => s.verdict !== undefined) ? plural(ns.scopes.filter((s) => s.verdict !== undefined).length, "page × state Verdict") : null,
              ns.pick ? "Pick" : null,
              ns.variant_scores?.length || ns.scopes?.some((s) => s.scores?.length) ? "scores" : null,
            ].filter(Boolean)
          : [];
        return (
          <li key={h.round_id} className="hh-viewer-thread hh-stack">
            <p className="hh-row">
              <strong>Rev {h.n}</strong>
              <span className="hh-badge" data-tone={a.outcome === "answered" ? "answered" : "expired"}>
                {OUTCOME_WORDS[a.outcome]}
              </span>
              <span className="hh-mono-sm">{hhmm(a.decided_at)}</span>
            </p>
            {a.superseded_by ? <p className="hh-body-sm">Replaced by a Superseding Revision.</p> : null}
            {a.cancelled_by ? <p className="hh-body-sm">Cancelled by {a.cancelled_by === "human" ? "you" : "the Agent"}.</p> : null}
            {a.message ? <p className="hh-body-sm">Redirect: {a.message}</p> : null}
            {a.note ? <p className="hh-body-sm">Note: {a.note}</p> : null}
            {d ? (
              <dl className="hh-viewer-history-facts">
                <dt className="hh-label">Overall</dt>
                <dd className="hh-body-sm">
                  {overallWord(d.overall.verdict)}
                  {d.overall.note ? `: ${d.overall.note}` : ""}
                </dd>
                {verdicts.length ? (
                  <>
                    <dt className="hh-label">Verdicts</dt>
                    <dd className="hh-body-sm">{verdicts.map((s) => `${scopeLabel(s.page, s.state)}: ${s.verdict === "approve" ? "Approved" : "Rejected"}`).join("; ")}</dd>
                  </>
                ) : null}
                {d.pick ? (
                  <>
                    <dt className="hh-label">Pick</dt>
                    <dd className="hh-body-sm">
                      {"variant" in d.pick ? variantLabel(d.pick.variant) : `Mix of ${d.pick.mix.map((v) => variantLabel(v)).join(", ")}: ${d.pick.note}`}
                    </dd>
                  </>
                ) : null}
                {byVariant.size || scored.length ? (
                  <>
                    <dt className="hh-label">Scores</dt>
                    <dd className="hh-body-sm">
                      {[...byVariant.entries()].map(([v, list]) => `${variantLabel(v)}: ${scoreText(list)}`).join("; ")}
                      {scored.map((s) => `${scopeLabel(s.page, s.state)}: ${scoreText(s.scores)}`).join("; ")}
                    </dd>
                  </>
                ) : null}
                {sent.length ? (
                  <>
                    <dt className="hh-label">Comments sent</dt>
                    <dd>
                      <ul className="hh-viewer-history-list">
                        {sent.map((c) => {
                          const entry = [...c.thread].reverse().find((e) => e.by === "human" && e.revision === h.n);
                          return (
                            <li key={c.id} className="hh-body-sm">
                              <span className="hh-mono-sm">{c.id}</span> {CHANGE_WORDS[c.change!]} on {scopeLabel(c.page, c.state)}
                              {entry?.text ? `: ${entry.text}` : c.change === "new" ? `: ${c.text}` : ""}
                            </li>
                          );
                        })}
                      </ul>
                    </dd>
                  </>
                ) : null}
              </dl>
            ) : null}
            {h.carry.length ? (
              <ul className="hh-viewer-history-list">
                {h.carry.map((c) => (
                  <li key={c.comment} className="hh-body-sm">
                    <span className="hh-mono-sm">{c.comment}</span> {CARRY_WORDS[c.disposition]}: {c.note}
                    {a.outcome === "answered" ? "" : " (not applied: the Revision ended without Send)"}
                  </li>
                ))}
              </ul>
            ) : null}
            {notSent.length ? (
              <p className="hh-row">
                <span className="hh-badge" data-tone="expired">
                  Not sent
                </span>
                <span className="hh-body-sm">{notSent.join(", ")}</span>
              </p>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

// ── This page/state ────────────────────────────────────────────────────────────────────────

function ScopeTab({
  title,
  scopeRef,
  scope,
  word,
  draft,
  pending,
  rubric,
  comments,
  carry,
  drafts,
  variants,
  shownVariant,
  viewport,
  theme,
  stamp,
  composerRef,
  onVerdict,
  pageLabel,
  stateCount,
  pageVerdict,
  onScores,
  onDrafts,
}: {
  title: string;
  scopeRef: { page: string; state: string };
  scope: ViewerScope | null;
  /** The page's Verdict word: Verdicts are per page. */
  word: VerdictWord | null;
  pageLabel: string;
  stateCount: number;
  /** The page's Round Draft Verdict when all its states hold the same one. */
  pageVerdict: ScopeDraft["verdict"] | undefined;
  draft: ScopeDraft | undefined;
  pending: boolean;
  rubric: RubricDoc | undefined;
  comments: CommentDoc[];
  carry: CarryEntryDoc[];
  drafts: CommentDraftsDoc;
  variants: VariantDoc[];
  shownVariant: string | null;
  viewport: Viewport;
  theme: "light" | "dark";
  /** On a dev server: the HMR generation the Human sees, stamped on each new Comment. */
  stamp: { hmr_generation?: number };
  composerRef: RefObject<HTMLTextAreaElement | null>;
  onVerdict: (v: "approve" | "reject" | null) => void;
  onScores: (scores: Scores) => void;
  onDrafts: (d: CommentDraftsDoc) => void;
}) {
  const [text, setText] = useState("");
  const [variant, setVariant] = useState<string | null>(shownVariant);
  const [composing, setComposing] = useState<number | null>(null);
  const scopeVariants = scope ? scope.frames.map((f) => f.variant).filter((v): v is string => v !== null) : [];
  const variantLabel = (v: string | null) => (v === null ? "Whole design" : (variants.find((x) => x.id === v)?.label ?? v));
  const mine = drafts.new.map((d, i) => ({ d, i })).filter(({ d, i }) => keyOf(d) === keyOf(scopeRef) && i !== composing);

  function compose(nextText: string, nextVariant: string | null) {
    setText(nextText);
    setVariant(nextVariant);
    if (!scope) return;
    if (!nextText.trim()) {
      if (composing !== null) {
        onDrafts({ ...drafts, new: drafts.new.filter((_, i) => i !== composing) });
        setComposing(null);
      }
      return;
    }
    const entry = { page: scope.page, state: scope.state, variant: nextVariant, text: nextText, viewport, theme, ...stamp };
    if (composing === null) {
      onDrafts({ ...drafts, new: [...drafts.new, entry] });
      setComposing(drafts.new.length);
    } else {
      onDrafts({ ...drafts, new: drafts.new.map((d, i) => (i === composing ? entry : d)) });
    }
  }

  function discard(index: number) {
    onDrafts({ ...drafts, new: drafts.new.filter((_, i) => i !== index) });
    if (composing !== null && index < composing) setComposing(composing - 1);
  }

  return (
    <div className="hh-stack">
      <h2 className="hh-heading-md">{title}</h2>
      {scope && word ? (
        <fieldset className="hh-field hh-viewer-verdict" disabled={!pending}>
          <legend className="hh-label">
            Page verdict ·{" "}
            <span className="hh-badge" data-tone={word.tone}>
              {word.word}
            </span>
          </legend>
          {stateCount > 1 ? (
            <p className="hh-body-sm">
              Applies to all {stateCount} states of {pageLabel}.
            </p>
          ) : null}
          {pending ? (
            <div className="hh-row">
              <button type="button" className="hh-button" data-size="sm" aria-pressed={pageVerdict === "approve"} aria-keyshortcuts="a" onClick={() => onVerdict("approve")}>
                <Icon name="check" /> Approve page <kbd className="hh-kbd" aria-hidden="true">a</kbd>
              </button>
              <button type="button" className="hh-button" data-size="sm" aria-pressed={pageVerdict === "reject"} aria-keyshortcuts="r" onClick={() => onVerdict("reject")}>
                <Icon name="x" /> Reject page <kbd className="hh-kbd" aria-hidden="true">r</kbd>
              </button>
              <button type="button" className="hh-button" data-size="sm" data-variant="ghost" aria-pressed={pageVerdict === null} onClick={() => onVerdict(null)}>
                Clear
              </button>
            </div>
          ) : (
            <p className="hh-body-sm">Verdicts are set while a Revision is pending.</p>
          )}
        </fieldset>
      ) : null}

      {scope && rubric ? (
        <section className="hh-stack" aria-labelledby="scope-scores-h">
          <h3 className="hh-label" id="scope-scores-h">
            Scores
          </h3>
          <ScoreRow rubric={rubric} label={title} scores={draft?.scores ?? []} disabled={!pending} onChange={onScores} />
        </section>
      ) : null}

      <section className="hh-stack" aria-labelledby="scope-threads-h">
        <h3 className="hh-label" id="scope-threads-h">
          Comments · {comments.length}
        </h3>
        {comments.length === 0 && mine.length === 0 ? <p className="hh-body-sm">No Comments on this page × state yet.</p> : null}
        {comments.map((c) => (
          <Thread key={c.id} comment={c} carry={pending ? carry.find((x) => x.comment === c.id) : undefined} drafts={drafts} variantLabel={variantLabel} onDrafts={onDrafts} />
        ))}
        {mine.map(({ d, i }) => (
          <div key={i} className="hh-viewer-draft hh-stack">
            <p className="hh-row">
              <span className="hh-badge" data-tone="info">
                Draft
              </span>
              <span className="hh-body-sm">goes out with the next Revision's Send{d.variant ? ` · ${variantLabel(d.variant)}` : ""}</span>
            </p>
            <label className="hh-visually-hidden" htmlFor={`draft-${i}`}>
              Edit Draft Comment
            </label>
            <textarea
              id={`draft-${i}`}
              className="hh-textarea"
              value={d.text}
              onChange={(e) => onDrafts({ ...drafts, new: drafts.new.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)) })}
            />
            <p>
              <button type="button" className="hh-button" data-size="sm" data-variant="ghost" onClick={() => discard(i)}>
                <Icon name="trash" /> Discard
              </button>
            </p>
          </div>
        ))}
      </section>

      {scope ? (
        <section className="hh-stack" aria-labelledby="composer-h">
          <h3 className="hh-label" id="composer-h">
            New Comment
          </h3>
          {scopeVariants.length ? (
            <label className="hh-field">
              <span className="hh-label">On</span>
              <select className="hh-select" value={variant ?? ""} onChange={(e) => compose(text, e.target.value || null)}>
                <option value="">Whole design</option>
                {scopeVariants.map((v) => (
                  <option key={v} value={v}>
                    {variantLabel(v)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="hh-visually-hidden" htmlFor="viewer-composer">
            Comment on {title}
          </label>
          <textarea
            id="viewer-composer"
            ref={composerRef}
            className="hh-textarea"
            placeholder="What should change here? Saved as a Draft as you type."
            value={text}
            onChange={(e) => compose(e.target.value, variant)}
          />
          <p className="hh-row">
            <button
              type="button"
              className="hh-button"
              data-size="sm"
              disabled={!text.trim()}
              onClick={() => {
                setComposing(null);
                setText("");
                composerRef.current?.focus();
              }}
            >
              Add comment
            </button>
            <span className="hh-body-sm">
              Key <kbd className="hh-kbd">c</kbd> comes back here.
            </span>
          </p>
        </section>
      ) : null}
    </div>
  );
}

function Thread({
  comment,
  carry,
  drafts,
  variantLabel,
  onDrafts,
}: {
  comment: CommentDoc;
  carry: CarryEntryDoc | undefined;
  drafts: CommentDraftsDoc;
  variantLabel: (v: string | null) => string;
  onDrafts: (d: CommentDraftsDoc) => void;
}) {
  const [reopening, setReopening] = useState(false);
  const [reason, setReason] = useState("");
  const id = comment.id;
  const status = statusWord(comment);
  const drafted = drafts.resolve.includes(id) ? "Resolve" : drafts.withdraw.includes(id) ? "Withdraw" : drafts.reopen.some((r) => r.comment === id) ? "Reopen" : null;
  const closingCarry = carry && carry.disposition !== "reply";
  const canReopen = comment.status === "resolved" || comment.status === "declined" || (comment.status === "open" && closingCarry);
  const undo = () =>
    onDrafts({ ...drafts, resolve: drafts.resolve.filter((x) => x !== id), withdraw: drafts.withdraw.filter((x) => x !== id), reopen: drafts.reopen.filter((r) => r.comment !== id) });
  return (
    <article className="hh-viewer-thread hh-stack" aria-labelledby={`thread-${id}`}>
      <p className="hh-row" id={`thread-${id}`}>
        <span className="hh-mono">{id}</span>
        <span className="hh-badge" data-tone={status.tone}>
          {status.word}
        </span>
        {comment.variant ? <span className="hh-mono-sm">{variantLabel(comment.variant)}</span> : null}
      </p>
      <ol className="hh-viewer-thread-entries">
        {comment.thread.map((e, i) => (
          <li key={i}>
            <span className="hh-mono-sm">
              {e.by === "human" ? "You" : "Agent"} · Rev {e.revision} · {ACTION_WORDS[e.action]}
            </span>
            {e.text ? <p className="hh-body-sm">{e.text}</p> : null}
          </li>
        ))}
      </ol>
      {carry ? (
        <div className="hh-alert" data-tone={carry.disposition === "reply" ? "info" : "warning"}>
          <span className="hh-badge" data-tone={carry.disposition === "reply" ? "info" : "warning"}>
            Carry
          </span>
          <p className="hh-body-sm">
            <strong>{CARRY_WORDS[carry.disposition]}</strong>: {carry.note}
            {closingCarry && !drafted ? " · applies on Send unless you reopen it" : ""}
          </p>
        </div>
      ) : null}
      {drafted ? (
        <p className="hh-row">
          <span className="hh-badge" data-tone="info">
            Draft · {drafted}
          </span>
          <span className="hh-body-sm">goes out with the next Revision's Send</span>
          <button type="button" className="hh-button" data-size="sm" data-variant="ghost" onClick={undo}>
            Undo
          </button>
        </p>
      ) : reopening ? (
        <div className="hh-stack">
          <label className="hh-label" htmlFor={`reopen-${id}`}>
            Why reopen {id}? (required)
          </label>
          <textarea id={`reopen-${id}`} className="hh-textarea" value={reason} onChange={(e) => setReason(e.target.value)} />
          <p className="hh-row">
            <button
              type="button"
              className="hh-button"
              data-size="sm"
              disabled={!reason.trim()}
              onClick={() => {
                onDrafts({ ...drafts, reopen: [...drafts.reopen, { comment: id, reason }] });
                setReopening(false);
              }}
            >
              Reopen
            </button>
            <button type="button" className="hh-button" data-size="sm" data-variant="ghost" onClick={() => setReopening(false)}>
              Cancel
            </button>
          </p>
        </div>
      ) : (
        <p className="hh-row">
          {comment.status === "open" ? (
            <>
              <button type="button" className="hh-button" data-size="sm" onClick={() => onDrafts({ ...drafts, resolve: [...drafts.resolve, id] })}>
                Resolve
              </button>
              <button type="button" className="hh-button" data-size="sm" data-variant="ghost" onClick={() => onDrafts({ ...drafts, withdraw: [...drafts.withdraw, id] })}>
                Withdraw
              </button>
            </>
          ) : null}
          {canReopen ? (
            <button type="button" className="hh-button" data-size="sm" onClick={() => setReopening(true)}>
              Reopen
            </button>
          ) : null}
        </p>
      )}
    </article>
  );
}

// ── Overall ────────────────────────────────────────────────────────────────────────────────

const OVERALL: ["approve" | "none" | "reject", string, string][] = [
  ["approve", "Approve", "Ends the Design Review as approved."],
  ["none", "No overall verdict", "Changes requested: the Design Review stays open for the next Revision."],
  ["reject", "Reject", "Ends the Design Review as rejected: stop this direction."],
];

function OverallTab({
  data,
  design,
  pending,
  rubric,
  variants,
  onDesign,
}: {
  data: ReviewViewerView;
  design: DesignDraftValue;
  pending: boolean;
  rubric: RubricDoc | undefined;
  variants: VariantDoc[];
  onDesign: (d: DesignDraftValue) => void;
}) {
  const overall = design.overall ?? {};
  const choice = overall.verdict === "approve" ? "approve" : overall.verdict === "reject" ? "reject" : "none";
  const pick = design.pick ?? null;
  const mix = pick && "mix" in pick ? pick : null;
  const pickChoice = pick === null ? "none" : "variant" in pick ? pick.variant : "mix";
  const disabled = !pending;

  return (
    <div className="hh-stack">
      {disabled ? <p className="hh-body-sm">No Revision is pending: the overall Verdict, Pick and scores can be set on the next one. Comments still work.</p> : null}
      <fieldset className="hh-field" disabled={disabled}>
        <legend className="hh-label">Overall verdict</legend>
        {OVERALL.map(([c, label, detail]) => (
          <label key={c} className="hh-radio">
            <input
              type="radio"
              name="viewer-overall"
              value={c}
              checked={choice === c}
              onChange={() => onDesign({ ...design, overall: { ...overall, verdict: c === "none" ? null : c } })}
            />{" "}
            <span>
              {label} <span className="hh-body-sm">· {detail}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="hh-field">
        <label className="hh-label" htmlFor="viewer-overall-note">
          Note (optional)
        </label>
        <textarea
          id="viewer-overall-note"
          className="hh-textarea"
          disabled={disabled}
          value={overall.note ?? ""}
          onChange={(e) => onDesign({ ...design, overall: { ...overall, note: e.target.value } })}
        />
      </div>

      {variants.length ? (
        <fieldset className="hh-field" disabled={disabled}>
          <legend className="hh-label">Pick</legend>
          <label className="hh-radio">
            <input type="radio" name="viewer-pick" checked={pickChoice === "none"} onChange={() => onDesign({ ...design, pick: null })} /> <span>No pick</span>
          </label>
          {variants.map((v) => (
            <label key={v.id} className="hh-radio">
              <input type="radio" name="viewer-pick" checked={pickChoice === v.id} onChange={() => onDesign({ ...design, pick: { variant: v.id } })} />{" "}
              <span>
                {v.label}
                {data.revision.recommended === v.id ? (
                  <>
                    {" "}
                    <span className="hh-recommended">
                      <Icon name="check" /> Recommended
                    </span>
                  </>
                ) : null}
              </span>
            </label>
          ))}
          {variants.length > 1 ? (
            <label className="hh-radio">
              <input type="radio" name="viewer-pick" checked={pickChoice === "mix"} onChange={() => onDesign({ ...design, pick: { mix: [], note: "" } })} /> <span>Mix</span>
            </label>
          ) : null}
          {mix ? (
            <div className="hh-stack hh-viewer-mix">
              <p className="hh-body-sm">Two or more variants, and what to take from each.</p>
              {variants.map((v) => (
                <label key={v.id} className="hh-checkbox">
                  <input
                    type="checkbox"
                    checked={mix.mix.includes(v.id)}
                    onChange={(e) =>
                      onDesign({ ...design, pick: { ...mix, mix: e.target.checked ? [...mix.mix, v.id] : mix.mix.filter((x) => x !== v.id) } })
                    }
                  />{" "}
                  <span>{v.label}</span>
                </label>
              ))}
              <label className="hh-label" htmlFor="viewer-mix-note">
                Mix note (required)
              </label>
              <textarea id="viewer-mix-note" className="hh-textarea" value={mix.note} onChange={(e) => onDesign({ ...design, pick: { ...mix, note: e.target.value } })} />
            </div>
          ) : null}
        </fieldset>
      ) : null}

      {rubric ? (
        <section className="hh-stack" aria-labelledby="score-grid-h">
          <h2 className="hh-label" id="score-grid-h">
            Scores · {rubric.scale.min}–{rubric.scale.max}
          </h2>
          <div className="hh-table-wrap" data-density="compact" role="region" tabIndex={0} aria-label="Score grid">
            <table className="hh-table">
              <caption className="hh-visually-hidden">Rubric scores{variants.length ? " per variant" : " per page × state"}</caption>
              <thead>
                <tr>
                  <th scope="col">{variants.length ? "Variant" : "Page × state"}</th>
                  {rubric.criteria.map((c) => (
                    <th key={c.id} scope="col">
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {variants.length
                  ? variants.map((v) => {
                      const scores = (design.variant_scores ?? []).filter((s) => s.variant === v.id);
                      return (
                        <tr key={v.id}>
                          <th scope="row">{v.label}</th>
                          <ScoreCells
                            rubric={rubric}
                            label={v.label}
                            scores={scores}
                            disabled={disabled}
                            onChange={(next) =>
                              onDesign({
                                ...design,
                                variant_scores: [...(design.variant_scores ?? []).filter((s) => s.variant !== v.id), ...next.map((s) => ({ variant: v.id, ...s }))],
                              })
                            }
                          />
                        </tr>
                      );
                    })
                  : data.scopes.map((s) => {
                      const label = `${s.page_label} · ${s.state_label}`;
                      return (
                        <tr key={keyOf(s)}>
                          <th scope="row">{label}</th>
                          <ScoreCells
                            rubric={rubric}
                            label={label}
                            scores={scopeDraftOf(design, keyOf(s))?.scores ?? []}
                            disabled={disabled}
                            onChange={(scores) => onDesign(withScope(design, s, { scores }))}
                          />
                        </tr>
                      );
                    })}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );
}

function scaleOptions(rubric: RubricDoc): { value: number; label: string }[] {
  const out: { value: number; label: string }[] = [];
  for (let v = rubric.scale.min; v <= rubric.scale.max; v++) {
    const word = rubric.scale.labels?.[String(v)];
    out.push({ value: v, label: word ? `${v} · ${word}` : String(v) });
  }
  return out;
}

function ScoreInput({
  rubric,
  criterion,
  label,
  score,
  disabled,
  onChange,
}: {
  rubric: RubricDoc;
  criterion: RubricDoc["criteria"][number];
  label: string;
  score: { value: number; note?: string } | undefined;
  disabled: boolean;
  onChange: (value: number | undefined, note: string | undefined) => void;
}) {
  return (
    <span className="hh-stack hh-viewer-score">
      <select
        className="hh-select"
        aria-label={`${criterion.label} for ${label}`}
        disabled={disabled}
        value={score?.value ?? ""}
        onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value), score?.note)}
      >
        <option value="">—</option>
        {scaleOptions(rubric).map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {score ? (
        <input
          className="hh-input"
          type="text"
          aria-label={`Note on ${criterion.label} for ${label}`}
          placeholder="Note"
          disabled={disabled}
          value={score.note ?? ""}
          onChange={(e) => onChange(score.value, e.target.value)}
        />
      ) : null}
    </span>
  );
}

function ScoreCells({ rubric, label, scores, disabled, onChange }: { rubric: RubricDoc; label: string; scores: Scores; disabled: boolean; onChange: (s: Scores) => void }) {
  return (
    <>
      {rubric.criteria.map((c) => (
        <td key={c.id}>
          <ScoreInput
            rubric={rubric}
            criterion={c}
            label={label}
            score={scores.find((s) => s.criterion === c.id)}
            disabled={disabled}
            onChange={(value, note) => onChange(setScore(scores, c.id, value, note))}
          />
        </td>
      ))}
    </>
  );
}

/** One page × state's scores on its own tab (Revisions without variants), criteria stacked. */
function ScoreRow({ rubric, label, scores, disabled, onChange }: { rubric: RubricDoc; label: string; scores: Scores; disabled: boolean; onChange: (s: Scores) => void }) {
  return (
    <div className="hh-stack">
      {rubric.criteria.map((c) => (
        <div key={c.id} className="hh-field">
          <span className="hh-label">{c.label}</span>
          <ScoreInput
            rubric={rubric}
            criterion={c}
            label={label}
            score={scores.find((s) => s.criterion === c.id)}
            disabled={disabled}
            onChange={(value, note) => onChange(setScore(scores, c.id, value, note))}
          />
        </div>
      ))}
    </div>
  );
}

/** A latest Revision's `/rounds/<id>` opens its viewer (design-review-viewer spec: Routes). */
export function openViewer(drId: string, replace = false): void {
  navigate(`/reviews/${encodeURIComponent(drId)}`, replace);
}
