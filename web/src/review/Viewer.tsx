import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { ReviewViewerView, ViewerScope } from "../../../src/hub/engine.ts";
import type { CarryEntryDoc, CommentDoc, Review, RubricDoc, VariantDoc } from "../../../src/schema/types.ts";
import type { CommentDraftsDoc, DesignDraftValue, Draft, ScopeDraft } from "../../../src/schema/validate.ts";
import { closeReview, dismissRound, redirectRound, reviewViewer, saveCommentDrafts, saveDraft, sendRevision } from "../api.ts";
import { plural } from "../format.ts";
import { Icon } from "../icons.tsx";
import { isTextField } from "../keys.tsx";
import { Markdown } from "../markdown.tsx";
import { linkClick, navigate } from "../router.ts";
import { announce, getState, useStore } from "../store.ts";
import { Callsign } from "../feed/Round.tsx";

const DEBOUNCE_MS = 500;
/** The `/r/*` CSP sandbox, duplicated on the frame (design-review-viewer spec: Frames): never `allow-same-origin` or `allow-top-navigation`. */
const FRAME_SANDBOX = "allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox";
const VIEWPORTS = [1440, 834, 390] as const;
type Viewport = (typeof VIEWPORTS)[number];
type ThemeChoice = "light" | "dark" | "system";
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
}
const PREFS_KEY = "hermes-hub.viewer";
const DEFAULT_PREFS: Prefs = { viewport: 1440, fit: true, theme: "system", variants: "side" };

function loadPrefs(): Prefs {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") as Partial<Prefs>;
    return {
      viewport: VIEWPORTS.includes(saved.viewport as Viewport) ? (saved.viewport as Viewport) : DEFAULT_PREFS.viewport,
      fit: typeof saved.fit === "boolean" ? saved.fit : DEFAULT_PREFS.fit,
      theme: THEMES.some(([t]) => t === saved.theme) ? (saved.theme as ThemeChoice) : DEFAULT_PREFS.theme,
      variants: saved.variants === "one" ? "one" : "side",
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

const atKey = (drId: string) => `hermes-hub.viewer.at.${drId}`;
const keyOf = (s: { page: string; state: string }) => `${s.page}/${s.state}`;

/** System resolves to the Command Center's own `prefers-color-scheme`, re-resolved when it changes (ADR 0005). */
function useSystemDark(): boolean {
  const [dark, setDark] = useState(() => matchMedia("(prefers-color-scheme: dark)").matches);
  useEffect(() => {
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const on = () => setDark(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return dark;
}

// ── Verdict words (design-review-viewer spec: Verdicts) ────────────────────────────────────

interface VerdictWord {
  word: string;
  tone?: string;
  approved: boolean;
}

function verdictWord(scope: ViewerScope, draft: ScopeDraft | undefined, pending: boolean, n: number): VerdictWord {
  if (pending && draft?.verdict !== undefined) {
    if (draft.verdict === "approve") return { word: "Approved", tone: "success", approved: true };
    if (draft.verdict === "reject") return { word: "Rejected", tone: "destructive", approved: false };
    return { word: "Not reviewed", approved: false };
  }
  if (scope.changed && (pending || scope.verdict === null)) return { word: "Not reviewed (changed)", tone: "warning", approved: false };
  if (scope.verdict === null) return { word: "Not reviewed", approved: false };
  const at = scope.verdict_revision !== null && scope.verdict_revision !== n ? ` in Rev ${scope.verdict_revision}` : "";
  return scope.verdict === "approve"
    ? { word: `Approved${at}`, tone: "success", approved: true }
    : { word: `Rejected${at}`, tone: "destructive", approved: false };
}

function scopeDraftOf(design: DesignDraftValue, key: string): ScopeDraft | undefined {
  return design.scopes?.find((s) => keyOf(s) === key);
}

/** Merges `patch` into one page × state's Draft; a key set to undefined is removed, and an empty entry is dropped. */
function withScope(design: DesignDraftValue, scope: { page: string; state: string }, patch: Partial<ScopeDraft>): DesignDraftValue {
  const list = design.scopes ?? [];
  const key = keyOf(scope);
  const merged: ScopeDraft = { ...(list.find((s) => keyOf(s) === key) ?? { page: scope.page, state: scope.state }), ...patch };
  if (merged.verdict === undefined) delete merged.verdict;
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

function draftCount(d: CommentDraftsDoc): number {
  return d.new.filter((n) => n.text.trim()).length + d.resolve.length + d.reopen.length + d.withdraw.length;
}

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
  const systemDark = useSystemDark();

  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  useEffect(() => localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)), [prefs]);
  const theme: "light" | "dark" = prefs.theme === "system" ? (systemDark ? "dark" : "light") : prefs.theme;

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

  const [tab, setTab] = useState<"scope" | "overall">("scope");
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
  const framesRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);

  const words = new Map(data.scopes.map((s) => [keyOf(s), verdictWord(s, scopeDraftOf(design, keyOf(s)), pending !== null, n)]));
  const approved = [...words.values()].filter((w) => w.approved).length;
  const openCount = (key: string) => data.comments.filter((c) => c.status === "open" && keyOf(c) === key).length;
  const pendingDrafts = draftCount(drafts);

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
    const now = scopeDraftOf(design, current)?.verdict;
    updateDesign(withScope(design, scope, { verdict: now === verdict ? undefined : verdict }));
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
      requestAnimationFrame(() => composerRef.current?.focus());
    } else if (k === "v") setPrefs((p) => ({ ...p, viewport: VIEWPORTS[(VIEWPORTS.indexOf(p.viewport) + 1) % VIEWPORTS.length]! }));
    else if (k === "t") setPrefs((p) => ({ ...p, theme: THEMES[(THEMES.findIndex(([t]) => t === p.theme) + 1) % THEMES.length]![0] }));
    else if (k === "f") fullScreen(framesRef.current);
    else return;
    e.preventDefault();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keysRef.current(e);
    document.addEventListener("keydown", on);
    return () => document.removeEventListener("keydown", on);
  }, []);

  const pages = new Map<string, { label: string; scopes: ViewerScope[] }>();
  for (const s of data.scopes) {
    const p = pages.get(s.page) ?? { label: s.page_label, scopes: [] };
    p.scopes.push(s);
    pages.set(s.page, p);
  }
  const variantLabel = (v: string | null) => (v === null ? null : (variants.find((x) => x.id === v)?.label ?? v));
  const frames = scope ? (prefs.variants === "one" && scope.frames.length > 1 ? scope.frames.filter((f) => f.variant === shownVariant).slice(0, 1) : scope.frames) : [];
  const shownFrames = frames.length ? frames : (scope?.frames.slice(0, 1) ?? []);
  const scopeTitle = scope ? `${scope.page_label} · ${scope.state_label}` : `${scopeRef.page} · ${scopeRef.state}`;
  const warnings = data.revision.warnings.filter((w) => w.code === "root_relative_urls");

  return (
    <section className="hh-viewer" aria-labelledby="viewer-h">
      <header className="hh-viewer-head">
        <div className="hh-row">
          <span className="hh-badge" data-tone={STATUS[data.status].tone}>
            {STATUS[data.status].word}
          </span>
          {pending ? <Callsign name={pending.session.callsign} /> : null}
          <h1 className="hh-heading-md" id="viewer-h" tabIndex={-1}>
            {data.title} · Rev {n}
          </h1>
        </div>
        <p className="hh-mono-sm hh-viewer-source">
          {data.revision.source}
          {data.revision.source_ref ? ` · ${data.revision.source_ref}` : ""}
        </p>
        {data.revision.context ? <Markdown className="hh-body-sm hh-prose" text={data.revision.context} /> : null}
      </header>

      <nav className="hh-viewer-scopes" aria-label="Pages and states">
        <p className="hh-label hh-viewer-scopes-head">
          {approved} of {data.scopes.length} approved
        </p>
        {[...pages.entries()].map(([pageId, page]) => (
          <section key={pageId} className="hh-viewer-scope-group" aria-label={page.label}>
            <h2 className="hh-label">{page.label}</h2>
            <ul className="hh-viewer-scope-list">
              {page.scopes.map((s) => {
                const key = keyOf(s);
                const w = words.get(key)!;
                const open = openCount(key);
                return (
                  <li key={key}>
                    <button type="button" className="hh-viewer-scope" aria-current={key === current ? "true" : undefined} onClick={() => setAt(key)}>
                      <span className="hh-viewer-scope-name">{s.state_label}</span>
                      <span className="hh-badge" data-tone={w.tone}>
                        {w.word}
                      </span>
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
        ))}
        {data.removed.length ? (
          <section className="hh-viewer-scope-group" aria-label="Page removed">
            <h2 className="hh-label">Page removed</h2>
            <ul className="hh-viewer-scope-list">
              {data.removed.map((s) => {
                const key = keyOf(s);
                return (
                  <li key={key}>
                    <button type="button" className="hh-viewer-scope" aria-current={key === current ? "true" : undefined} onClick={() => setAt(key)}>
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

      <section className="hh-viewer-stage" aria-label={`Design: ${scopeTitle}`}>
        <div className="hh-viewer-toolbar" role="toolbar" aria-label="View">
          <ToggleGroup label="Viewport">
            {VIEWPORTS.map((v) => (
              <button key={v} type="button" className="hh-chip" aria-pressed={prefs.viewport === v} onClick={() => setPrefs((p) => ({ ...p, viewport: v }))}>
                {v}
              </button>
            ))}
          </ToggleGroup>
          <ToggleGroup label="Scale">
            <button type="button" className="hh-chip" aria-pressed={prefs.fit} onClick={() => setPrefs((p) => ({ ...p, fit: true }))}>
              Fit
            </button>
            <button type="button" className="hh-chip" aria-pressed={!prefs.fit} onClick={() => setPrefs((p) => ({ ...p, fit: false }))}>
              100%
            </button>
          </ToggleGroup>
          <ToggleGroup label="Theme">
            {THEMES.map(([t, label]) => (
              <button key={t} type="button" className="hh-chip" aria-pressed={prefs.theme === t} onClick={() => setPrefs((p) => ({ ...p, theme: t }))}>
                {label}
              </button>
            ))}
          </ToggleGroup>
          {scope && scope.frames.length > 1 ? (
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
          <button type="button" className="hh-button" data-size="sm" aria-keyshortcuts="f" onClick={() => fullScreen(framesRef.current)}>
            Full screen <kbd className="hh-kbd" aria-hidden="true">f</kbd>
          </button>
        </div>
        {warnings.length ? (
          <div className="hh-alert" data-tone="warning" role="note">
            <span className="hh-badge" data-tone="warning">Paths</span>
            <p className="hh-body-sm">
              {plural(warnings.reduce((a, w) => a + w.files.length, 0), "file")} use root-relative URLs and may not load: {warnings.flatMap((w) => w.files).join(", ")}
            </p>
          </div>
        ) : null}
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
                  <DesignFrame
                    src={f.src}
                    viewport={prefs.viewport}
                    fit={prefs.fit}
                    theme={theme}
                    title={`${data.title}, ${scopeTitle}${f.variant ? `, ${variantLabel(f.variant)}` : ""}, ${prefs.viewport} px wide, ${theme}`}
                  />
                ) : (
                  <p className="hh-body-sm hh-viewer-empty">This Revision's Contents are no longer served.</p>
                )}
              </figure>
            ))
          )}
        </div>
      </section>

      <aside className="hh-viewer-rail" aria-label="Feedback">
        <div className="hh-tabs" role="tablist" aria-label="Feedback">
          {(
            [
              ["scope", "This page/state"],
              ["overall", "Overall"],
            ] as const
          ).map(([t, label]) => (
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
                const next = t === "scope" ? "overall" : "scope";
                setTab(next);
                document.getElementById(`viewer-tab-${next}`)?.focus();
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="hh-tab-panel hh-viewer-rail-body" role="tabpanel" id={`viewer-panel-${tab}`} aria-labelledby={`viewer-tab-${tab}`}>
          {tab === "scope" ? (
            <ScopeTab
              key={current}
              title={scopeTitle}
              scopeRef={scopeRef}
              scope={scope}
              word={scope ? words.get(current)! : null}
              draft={scopeDraftOf(design, current)}
              pending={pending !== null}
              rubric={variants.length ? undefined : rubric}
              comments={data.comments.filter((c) => keyOf(c) === current)}
              carry={data.revision.carry}
              drafts={drafts}
              variants={variants}
              shownVariant={prefs.variants === "one" ? shownVariant : null}
              viewport={prefs.viewport}
              theme={theme}
              composerRef={composerRef}
              onVerdict={toggleVerdict}
              onScores={(scores) => scope && updateDesign(withScope(design, scope, { scores }))}
              onDrafts={updateDrafts}
            />
          ) : (
            <OverallTab
              data={data}
              design={design}
              pending={pending !== null}
              rubric={rubric}
              variants={variants}
              onDesign={updateDesign}
            />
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
              {approved} of {data.scopes.length} approved{pendingDrafts ? ` · ${plural(pendingDrafts, "Draft")}` : ""}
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
              ) : null}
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
    </section>
  );
}

function ToggleGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="hh-row hh-viewer-toggles" role="group" aria-label={label}>
      <span className="hh-mono-sm" aria-hidden="true">
        {label}
      </span>
      {children}
    </span>
  );
}

/**
 * The design at a viewport preset: width only; the frame fills the stage height. Fit scales it to the
 * cell's width; 100% scrolls. `color-scheme` is always explicit on the frame (ADR 0005).
 */
function DesignFrame({ src, viewport, fit, theme, title }: { src: string; viewport: Viewport; fit: boolean; theme: "light" | "dark"; title: string }) {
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
  const scale = fit ? Math.min(1, box.w / viewport) : 1;
  return (
    <div ref={wrap} className="hh-viewer-frame-wrap" data-fit={fit ? "true" : "false"}>
      {fit ? <span className="hh-mono-sm hh-viewer-scale">{Math.round(scale * 100)}%</span> : null}
      <iframe
        className="hh-design-frame"
        sandbox={FRAME_SANDBOX}
        src={src}
        title={title}
        referrerPolicy="no-referrer"
        style={{ width: `${viewport}px`, height: `${box.h / scale}px`, transform: `scale(${scale})`, colorScheme: theme }}
      />
    </div>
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
  composerRef,
  onVerdict,
  onScores,
  onDrafts,
}: {
  title: string;
  scopeRef: { page: string; state: string };
  scope: ViewerScope | null;
  word: VerdictWord | null;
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
    const entry = { page: scope.page, state: scope.state, variant: nextVariant, text: nextText, viewport, theme };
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
            Verdict ·{" "}
            <span className="hh-badge" data-tone={word.tone}>
              {word.word}
            </span>
          </legend>
          {pending ? (
            <div className="hh-row">
              <button type="button" className="hh-button" data-size="sm" aria-pressed={draft?.verdict === "approve"} aria-keyshortcuts="a" onClick={() => onVerdict("approve")}>
                <Icon name="check" /> Approve <kbd className="hh-kbd" aria-hidden="true">a</kbd>
              </button>
              <button type="button" className="hh-button" data-size="sm" aria-pressed={draft?.verdict === "reject"} aria-keyshortcuts="r" onClick={() => onVerdict("reject")}>
                <Icon name="x" /> Reject <kbd className="hh-kbd" aria-hidden="true">r</kbd>
              </button>
              <button type="button" className="hh-button" data-size="sm" data-variant="ghost" aria-pressed={draft?.verdict === null} onClick={() => onVerdict(null)}>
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
