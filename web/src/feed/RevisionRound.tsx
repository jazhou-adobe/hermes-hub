import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";
import type { FeedRoundView } from "../../../src/hub/engine.ts";
import type { Verdict } from "../../../src/schema/types.ts";
import {
  dismissRound,
  redirectRound,
  saveDraft,
  sendRevision,
} from "../api.ts";
import { Icon } from "../icons.tsx";
import { linkClick } from "../router.ts";
import { announce, useNow } from "../store.ts";
import {
  RoundHead,
  RoundStrip,
  type Panel,
  type RoundHandle,
} from "./Round.tsx";

const DRAFT_DEBOUNCE_MS = 500;
/** R1 shows the desktop layout only; the viewport presets 834/390 and the theme toggle come with the viewer (R5). */
const FRAME_WIDTH = 1440;
const FRAME_HEIGHT = 640;
/** The sandbox duplicates the `/r/*` CSP header (revision-contents spec §4): never `allow-same-origin`. */
const FRAME_SANDBOX =
  "allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox";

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

/** The design rendered 1440 px wide in the opaque sandbox, scaled to the card's width. */
function DesignFrame({ src, title }: { src: string; title: string }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const measure = () => setScale(Math.min(1, el.clientWidth / FRAME_WIDTH));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={wrap}
      className="hh-design-frame-wrap"
      style={{ height: `${FRAME_HEIGHT}px` }}
    >
      <iframe
        className="hh-design-frame"
        sandbox={FRAME_SANDBOX}
        src={src}
        title={title}
        referrerPolicy="no-referrer"
        style={{
          width: `${FRAME_WIDTH}px`,
          height: `${FRAME_HEIGHT / scale}px`,
          transform: `scale(${scale})`,
          colorScheme: "light",
        }}
      />
    </div>
  );
}

/** A Pending Revision in the Feed (R1): the design, the overall Verdict, Send, Dismiss and Redirect. */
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
  const now = useNow();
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
        <RoundHead view={view} now={now} />
        <div className="hh-round-flow">
          <div className="hh-revision-body">
            <section
              className="hh-stack"
              aria-label={`Design: ${revision.title}, Revision ${revision.n}`}
            >
              <p className="hh-row">
                <span className="hh-badge" data-tone="info">
                  Design Review · Rev {revision.n}
                </span>
                <a
                  className="hh-link"
                  href={`/reviews/${revision.design_review_id}`}
                  onClick={linkClick(`/reviews/${revision.design_review_id}`)}
                >
                  Open viewer
                </a>
                {revision.frame ? (
                  <a
                    className="hh-link"
                    href={revision.frame}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open full size
                    <span className="hh-visually-hidden">
                      {" "}
                      opens in a new tab
                    </span>
                  </a>
                ) : null}
              </p>
              {revision.frame ? (
                <DesignFrame
                  src={revision.frame}
                  title={`${revision.title}, Revision ${revision.n}, 1440 px wide`}
                />
              ) : (
                <p className="hh-body-sm">
                  This Revision's Contents are no longer served.
                </p>
              )}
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
                <button
                  type="submit"
                  className="hh-button"
                  data-variant="primary"
                  aria-keyshortcuts="Meta+Enter Control+Enter"
                  aria-disabled={offline || busy || undefined}
                >
                  <Icon name="send" /> Send verdict{" "}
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
    </RoundStrip>
  );
}
