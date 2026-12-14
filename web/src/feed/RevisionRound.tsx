import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { FeedRoundView } from "../../../src/hub/engine.ts";
import { draftCount, pageCounts, pageWord, verdictWord } from "../../../src/schema/review-counts.ts";
import type { Verdict } from "../../../src/schema/types.ts";
import { closeReview, dismissRound, redirectRound, saveDraft, sendRevision } from "../api.ts";
import { plural, projectLabel } from "../format.ts";
import { Icon } from "../icons.tsx";
import { Markdown } from "../markdown.tsx";
import { linkClick } from "../router.ts";
import { announce } from "../store.ts";
import { Callsign, RoundStrip, type Panel, type RoundHandle } from "./Round.tsx";

const DRAFT_DEBOUNCE_MS = 500;

/** The Human's choice before Send: "changes" is no overall Verdict (the Design Review stays open). */
type Choice = "approve" | "changes" | "reject";
const CHOICES: [Choice, string, string][] = [
  ["approve", "Approve", "Ends the Design Review as approved."],
  [
    "changes",
    "Request changes",
    "No overall verdict: the Agent revises and sends the next Revision.",
  ],
  [
    "reject",
    "Reject",
    "Ends the Design Review as rejected: stop this direction.",
  ],
];

function toChoice(v: Verdict | undefined): Choice | null {
  return v === undefined ? null : v === null ? "changes" : v;
}

function toVerdict(c: Choice): Verdict {
  return c === "changes" ? null : c;
}

/** A Pending Revision in the Feed: the compact card (command-center spec: Revisions in the Feed). No render. */
export function RevisionRound({
  view,
  offline,
  onDone,
  handle,
  as,
  className,
}: {
  view: FeedRoundView;
  offline: boolean;
  onDone?: (id: string) => void;
  handle?: Ref<RoundHandle>;
  as?: "li" | "div";
  className?: string;
}) {
  const revision = view.revision!;
  const drId = revision.design_review_id;
  const pending = view.status === "pending";
  const draftVerdicts = new Map<string, Verdict>();
  for (const s of view.draft?.design?.scopes ?? []) if (s.verdict !== undefined) draftVerdicts.set(`${s.page}/${s.state}`, s.verdict);
  const counts = pageCounts(revision.scopes, draftVerdicts, pending, revision.n);
  const changed = revision.n > 1 ? revision.scopes.filter((s) => s.changed) : [];
  const drafts = draftCount(revision.comment_drafts);
  const rootRelativeFiles = revision.warnings.filter((w) => w.code === "root_relative_urls").flatMap((w) => w.files);
  const closeDialog = useRef<HTMLDialogElement>(null);
  const overallDraft = view.draft?.design?.overall;
  const [choice, setChoice] = useState<Choice | null>(() =>
    toChoice(overallDraft?.verdict),
  );
  const [note, setNote] = useState(overallDraft?.note ?? "");
  const [redirectMessage, setRedirectMessage] = useState(
    view.draft?.message ?? "",
  );
  const [dismissNote, setDismissNote] = useState("");
  const [panel, setPanel] = useState<Panel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const callsign = view.session.callsign;
  const titleId = `${view.id}-h`;

  useEffect(() => () => clearTimeout(debounceRef.current), []);

  function scheduleDraftSave(
    nextChoice: Choice | null,
    nextNote: string,
    nextMessage: string,
  ) {
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      const overall = {
        ...(nextChoice ? { verdict: toVerdict(nextChoice) } : {}),
        ...(nextNote ? { note: nextNote } : {}),
      };
      // Keep what the viewer drafted on this Round (page × state Verdicts, Pick, scores).
      void saveDraft(view.id, {
        design: { ...view.draft?.design, overall },
        ...(nextMessage ? { message: nextMessage } : {}),
      }).catch(() => {});
    }, DRAFT_DEBOUNCE_MS);
  }

  function choose(next: Choice) {
    setChoice(next);
    setError(null);
    scheduleDraftSave(next, note, redirectMessage);
  }

  async function act(fn: () => Promise<void>, what: string) {
    if (offline) {
      setError(
        "Offline: cannot send until the Hub is reachable. Your verdict stays here.",
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      clearTimeout(debounceRef.current);
      await fn();
      announce(`${what}: ${view.round.title}`);
      onDone?.(view.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  function send() {
    if (!choice) {
      setError("Choose Approve, Request changes or Reject before sending.");
      document
        .getElementById(`${view.id}-verdict`)
        ?.querySelector<HTMLElement>("input")
        ?.focus();
      return;
    }
    const overall = {
      verdict: toVerdict(choice),
      ...(note.trim() ? { note } : {}),
    };
    const { overall: _drafted, ...rest } = view.draft?.design ?? {};
    void act(() => sendRevision(view.id, { ...rest, overall }), "Verdict sent");
  }

  function openPanel(next: Panel) {
    if (next === "advisor") return; // Advisors skip Revisions (design-review spec)
    setPanel(next);
    requestAnimationFrame(() =>
      document
        .getElementById(`${view.id}-${next}`)
        ?.querySelector<HTMLElement>("textarea")
        ?.focus(),
    );
  }

  useImperativeHandle(handle, () => ({
    choose() {},
    decide(decision) {
      choose(decision);
    },
    openNotes() {
      document.getElementById(`${view.id}-verdict-note`)?.focus();
    },
    openPanel,
    send,
  }));

  return (
    <RoundStrip view={view} as={as} className={className}>
      <form
        className="hh-round"
        data-layout="page"
        aria-labelledby={titleId}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) return;
          e.preventDefault();
          send();
        }}
      >
        <div className="hh-round-head">
          <div className="hh-row">
            <span className="hh-badge" data-tone="info">
              Pending · Design Review
            </span>
            <Callsign name={callsign} />
            <span className="hh-mono-sm">
              {projectLabel(view.session.project)}
              {view.session.branch ? ` · ${view.session.branch}` : ""}
            </span>
            {view.round.supersedes ? (
              <span className="hh-badge" data-tone="info">
                <Icon name="refresh" /> Replaces {view.round.supersedes}
              </span>
            ) : null}
          </div>
          <h2 className="hh-strip-header hh-round-title" id={titleId} tabIndex={-1}>
            {view.round.title}
          </h2>
          {view.round.context ? <Markdown className="hh-body hh-prose" text={view.round.context} /> : null}
        </div>
        <div className="hh-round-flow">
          <div className="hh-revision-body">
            {rootRelativeFiles.length ? (
              <div className="hh-alert" data-tone="warning" role="note">
                <span className="hh-badge" data-tone="warning">Paths</span>
                <p className="hh-body-sm">
                  {plural(rootRelativeFiles.length, "file")} use root-relative URLs and may not load: {rootRelativeFiles.join(", ")}
                </p>
              </div>
            ) : null}
            <section className="hh-stack" aria-label={`${revision.title}, Revision ${revision.n}`}>
              <p className="hh-revision-source">
                <span className="hh-label">Source</span> <code className="hh-mono-sm">{revision.source}</code>
              </p>
              <ul className="hh-revision-facts">
                <li>
                  {counts.approved} of {plural(counts.pages, "page")} approved
                </li>
                <li>{plural(revision.open_comments, "open Comment")}</li>
                {revision.n > 1 ? (
                  <li>
                    {changed.length} changed since Rev {revision.n - 1}
                    {changed.length ? `: ${changed.map((s) => `${s.page_label} · ${s.state_label}`).join(", ")}` : ""}
                  </li>
                ) : null}
                <li>{plural(drafts, "Draft")}</li>
              </ul>
              <ul className="hh-revision-chips" aria-label="Pages">
                {[...Map.groupBy(revision.scopes, (s) => s.page).values()].map((states) => {
                  const first = states[0]!;
                  const w = pageWord(states.map((s) => verdictWord(s, draftVerdicts.get(`${s.page}/${s.state}`), pending, revision.n)));
                  const to = `/reviews/${encodeURIComponent(drId)}?at=${encodeURIComponent(first.page)}/${encodeURIComponent(first.state)}`;
                  return (
                    <li key={first.page}>
                      <a className="hh-chip hh-revision-chip" href={to} onClick={linkClick(to)}>
                        <span>{first.page_label}</span>
                        <span className="hh-badge" data-tone={w.tone}>
                          {w.word}
                        </span>
                      </a>
                    </li>
                  );
                })}
              </ul>
              <p className="hh-row">
                <a className="hh-link" href={`/reviews/${encodeURIComponent(drId)}`} onClick={linkClick(`/reviews/${encodeURIComponent(drId)}`)}>
                  Open viewer
                </a>
              </p>
            </section>

            <fieldset className="hh-field" id={`${view.id}-verdict`}>
              <legend className="hh-label">Overall verdict</legend>
              {CHOICES.map(([c, label, detail]) => (
                <label key={c} className="hh-radio">
                  <input
                    type="radio"
                    name={`${view.id}-verdict-pick`}
                    value={c}
                    checked={choice === c}
                    onChange={() => choose(c)}
                  />{" "}
                  <span>
                    {label} <span className="hh-body-sm">· {detail}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            <div className="hh-field">
              <label className="hh-label" htmlFor={`${view.id}-verdict-note`}>
                Note for {callsign} (optional)
              </label>
              <textarea
                id={`${view.id}-verdict-note`}
                className="hh-textarea"
                placeholder="What to change, or why you approve."
                value={note}
                onChange={(e) => {
                  setNote(e.target.value);
                  scheduleDraftSave(choice, e.target.value, redirectMessage);
                }}
              />
            </div>
          </div>

          {panel === "dismiss" ? (
            <section
              className="hh-panel hh-inline-panel hh-stack"
              id={`${view.id}-dismiss`}
              aria-labelledby={`${view.id}-dismiss-h`}
            >
              <h3 className="hh-heading-md" id={`${view.id}-dismiss-h`}>
                Dismiss this Revision
              </h3>
              <p className="hh-body-sm hh-measure">
                {callsign} gets Outcome <strong>dismissed</strong> and no
                feedback. The Design Review stays open for a next Revision.
              </p>
              <div className="hh-field">
                <label className="hh-label" htmlFor={`${view.id}-dismiss-note`}>
                  Note for {callsign} (optional)
                </label>
                <textarea
                  id={`${view.id}-dismiss-note`}
                  className="hh-textarea"
                  value={dismissNote}
                  onChange={(e) => setDismissNote(e.target.value)}
                />
              </div>
              <div className="hh-row">
                <button
                  type="button"
                  className="hh-button"
                  data-variant="destructive"
                  disabled={busy}
                  onClick={() =>
                    void act(
                      () =>
                        dismissRound(
                          view.id,
                          dismissNote.trim() ? { note: dismissNote } : {},
                        ),
                      "Revision dismissed",
                    )
                  }
                >
                  <Icon name="x" /> Dismiss Revision
                </button>
                <button
                  type="button"
                  className="hh-button"
                  data-variant="ghost"
                  onClick={() => setPanel(null)}
                >
                  Keep reviewing
                </button>
              </div>
            </section>
          ) : null}

          {panel === "redirect" ? (
            <section
              className="hh-panel hh-inline-panel hh-stack"
              id={`${view.id}-redirect`}
              aria-labelledby={`${view.id}-redirect-h`}
            >
              <h3 className="hh-heading-md" id={`${view.id}-redirect-h`}>
                Redirect {callsign}
              </h3>
              <p className="hh-body-sm hh-measure">
                Ends this Revision with Outcome <strong>redirected</strong>.{" "}
                {callsign} receives your message instead of a verdict.
              </p>
              <div className="hh-field">
                <label className="hh-label" htmlFor={`${view.id}-redirect-msg`}>
                  Do this instead (required)
                </label>
                <textarea
                  id={`${view.id}-redirect-msg`}
                  className="hh-textarea"
                  value={redirectMessage}
                  onChange={(e) => {
                    setRedirectMessage(e.target.value);
                    scheduleDraftSave(choice, note, e.target.value);
                  }}
                />
              </div>
              <div className="hh-row">
                <button
                  type="button"
                  className="hh-button"
                  data-variant="primary"
                  disabled={busy}
                  onClick={() => {
                    if (!redirectMessage.trim()) {
                      setError(`Say what ${callsign} should do instead.`);
                      document
                        .getElementById(`${view.id}-redirect-msg`)
                        ?.focus();
                      return;
                    }
                    void act(
                      () =>
                        redirectRound(view.id, { message: redirectMessage }),
                      "Revision redirected",
                    );
                  }}
                >
                  <Icon name="arrow-right" /> Send redirect
                </button>
                <button
                  type="button"
                  className="hh-button"
                  data-variant="ghost"
                  onClick={() => setPanel(null)}
                >
                  Keep reviewing
                </button>
              </div>
            </section>
          ) : null}

          {error ? (
            <p className="hh-error hh-round-error" role="alert">
              <span
                className="hh-badge"
                data-tone={offline ? "expired" : "destructive"}
              >
                {offline ? "Offline" : "Error"}
              </span>{" "}
              {error}
            </p>
          ) : null}

          <div className="hh-answer-bar" data-sticky="true">
            <div className="hh-answer-bar-row">
              <span className="hh-answer-progress">
                <span className="hh-mono-sm">
                  {choice
                    ? CHOICES.find(([c]) => c === choice)![1]
                    : "No verdict chosen"}
                </span>
              </span>
              <span className="hh-row">
                {(
                  [
                    ["redirect", "Redirect", "e"],
                    ["dismiss", "Dismiss", "d"],
                  ] as const
                ).map(([p, label, key]) => (
                  <button
                    key={p}
                    type="button"
                    className="hh-button"
                    aria-expanded={panel === p}
                    aria-controls={`${view.id}-${p}`}
                    aria-keyshortcuts={key}
                    onClick={() =>
                      panel === p ? setPanel(null) : openPanel(p)
                    }
                  >
                    {label}{" "}
                    <kbd className="hh-kbd" aria-hidden="true">
                      {key}
                    </kbd>
                  </button>
                ))}
                <button type="button" className="hh-button" data-variant="ghost" onClick={() => closeDialog.current?.showModal()}>
                  Close review
                </button>
                <button
                  type="submit"
                  className="hh-button"
                  data-variant="primary"
                  aria-keyshortcuts="Meta+Enter Control+Enter"
                  aria-disabled={offline || busy || undefined}
                >
                  <Icon name="send" /> Send{" "}
                  <kbd className="hh-kbd" aria-hidden="true">
                    ⌘↵
                  </kbd>
                  <span className="hh-visually-hidden">Command Enter</span>
                </button>
              </span>
            </div>
          </div>
        </div>
      </form>
      <dialog ref={closeDialog} className="hh-dialog" aria-labelledby={`${view.id}-close-h`}>
        <div className="hh-overlay-head">
          <h2 className="hh-heading-md" id={`${view.id}-close-h`}>
            Close this Design Review?
          </h2>
        </div>
        <div className="hh-overlay-body hh-stack">
          <p className="hh-body">
            Rev {revision.n} is cancelled without feedback and {revision.title} ends Closed. Comment Drafts are kept; a later Revision reopens it.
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
    </RoundStrip>
  );
}
