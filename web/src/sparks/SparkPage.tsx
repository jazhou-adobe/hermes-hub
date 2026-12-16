import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { SparkView } from "../../../src/hub/engine.ts";
import { deleteSpark, editSpark, projectRoots, setSparkStatus, sparkView } from "../api.ts";
import { dayTime } from "../format.ts";
import { Icon } from "../icons.tsx";
import { Markdown } from "../markdown.tsx";
import { linkClick, navigate } from "../router.ts";
import { announce, useStore } from "../store.ts";
import { HandoffHistory, HandoffMenu } from "./Handoff.tsx";
import { projectFolder, SparkStatusBadge, sparkStatusWord } from "./status.tsx";

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * A Spark's own page at /sparks/<id> (sparks spec, layout A · Pages): the title editable in place, the status
 * actions, the note beside its details, and the delete alert dialog. Every `spark` event for this id refetches
 * it; a note being edited is never overwritten.
 */
export function SparkPage({ id }: { id: string }) {
  // undefined while loading, null when this Hub has no such Spark.
  const [spark, setSpark] = useState<SparkView | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  /** The projects.json roots for the project select; null until loaded. */
  const [roots, setRoots] = useState<string[] | null>(null);
  /** The title being edited in place, or null. */
  const [title, setTitle] = useState<string | null>(null);
  /** The note being edited, and the note it started from (to tell an edit elsewhere). */
  const [note, setNote] = useState<{ draft: string; base: string } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const changed = useStore((s) => (s.sparkChanged?.id === id ? s.sparkChanged : null));
  const dialog = useRef<HTMLDialogElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  /** Set once this tab deletes the Spark: its own `deleted` event then leads nowhere but back to Sparks. */
  const deletedHere = useRef(false);
  /** The control to focus once the next render is on screen (the edit button an editor closed back to). */
  const refocus = useRef<string | null>(null);
  const noteField = useRef<HTMLTextAreaElement>(null);
  const editingNote = note !== null;

  // The note editor opens with the caret after the note, ready to add to it.
  useEffect(() => {
    const field = noteField.current;
    if (!editingNote || !field) return;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  }, [editingNote]);

  useEffect(() => {
    if (refocus.current === null) return;
    document.getElementById(refocus.current)?.focus();
    refocus.current = null;
  });

  useEffect(() => {
    let cancelled = false;
    sparkView(id)
      .then((s) => {
        if (cancelled) return;
        setSpark(s);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(message(err));
      });
    projectRoots()
      .then((r) => {
        if (!cancelled) setRoots(r);
      })
      .catch(() => {
        // The select still offers the Spark's own project and No project.
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  // A change from any tab or device: refetch in place, or Not found once it is deleted.
  useEffect(() => {
    if (!changed) return;
    if (changed.change === "deleted") {
      if (!deletedHere.current) setSpark(null);
      return;
    }
    let cancelled = false;
    sparkView(id)
      .then((s) => {
        if (!cancelled) setSpark(s);
      })
      .catch(() => {
        // Keep what is shown; the next change or visit refetches.
      });
    return () => {
      cancelled = true;
    };
  }, [changed, id]);

  const breadcrumbs = (
    <nav className="hh-breadcrumbs" aria-label="Breadcrumb">
      <ol>
        <li>
          <a className="hh-link" href="/sparks" onClick={linkClick("/sparks")}>
            Sparks
          </a>
        </li>
        <li>
          <span aria-current="page">{spark ? spark.title : id}</span>
        </li>
      </ol>
    </nav>
  );

  if (spark === null) {
    return (
      <section className="hh-page" aria-labelledby="spark-h">
        {breadcrumbs}
        <div className="hh-page-head">
          <h1 className="hh-heading-lg" id="spark-h">
            Not found
          </h1>
        </div>
        <p className="hh-body">No Spark {id} on this Hub.</p>
        <p>
          <a className="hh-link" href="/sparks" onClick={linkClick("/sparks")}>
            Open Sparks
          </a>
        </p>
      </section>
    );
  }

  if (spark === undefined) {
    return (
      <section className="hh-page" aria-labelledby="spark-h">
        {breadcrumbs}
        <div className="hh-page-head">
          <h1 className="hh-heading-lg" id="spark-h">
            Spark
          </h1>
        </div>
        {error ? (
          <p className="hh-error" role="alert">
            <span className="hh-badge" data-tone="destructive">
              Error
            </span>{" "}
            {error}
          </p>
        ) : (
          <div aria-busy="true" className="hh-stack">
            <p className="hh-body-sm">Loading the Spark…</p>
            <span className="hh-skeleton"></span>
          </div>
        )}
      </section>
    );
  }

  const current = spark;
  const dropped = current.status === "dropped";
  /** Set when another tab or device changed the note this tab is editing. */
  const conflict = note !== null && current.note !== note.base;
  const unlisted = current.project !== null && roots !== null && !roots.includes(current.project);

  /** Runs one change against the Hub; the Spark it returns replaces the shown one. Returns whether it worked. */
  async function act(run: () => Promise<SparkView>, done?: string): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    try {
      setSpark(await run());
      setActionError(null);
      if (done) announce(done);
      return true;
    } catch (err) {
      setActionError(`Not saved · ${message(err)}`);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function saveTitle(e: FormEvent) {
    e.preventDefault();
    if (title === null) return;
    if (title.trim() === current.title) {
      setTitle(null);
      return;
    }
    if (await act(() => editSpark(id, { title }), "Title saved")) {
      refocus.current = "spark-title-edit";
      setTitle(null);
    }
  }

  function cancelTitle() {
    refocus.current = "spark-title-edit";
    setTitle(null);
    setActionError(null);
  }

  async function saveNote() {
    if (note === null) return;
    if (await act(() => editSpark(id, { note: note.draft }), "Note saved")) {
      refocus.current = "spark-note-edit";
      setNote(null);
    }
  }

  function cancelNote() {
    refocus.current = "spark-note-edit";
    setNote(null);
    setActionError(null);
  }

  function noteKeys(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void saveNote();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancelNote();
    }
  }

  function move(to: "captured" | "dropped", done: string) {
    void act(() => setSparkStatus(id, to), done).then((ok) => {
      if (ok) document.getElementById("spark-h")?.focus();
    });
  }

  function askDelete() {
    opener.current = document.activeElement as HTMLElement;
    dialog.current?.showModal();
    keep.current?.focus(); // focus starts on the safe action
  }

  function closeDelete() {
    dialog.current?.close();
    opener.current?.focus();
  }

  async function confirmDelete() {
    dialog.current?.close();
    deletedHere.current = true;
    try {
      await deleteSpark(id);
      announce(`Spark deleted: ${current.title}`);
      navigate("/sparks");
    } catch (err) {
      deletedHere.current = false;
      setActionError(`Not deleted · ${message(err)}`);
      opener.current?.focus();
    }
  }

  return (
    <section className="hh-page" aria-labelledby="spark-h">
      {breadcrumbs}
      <div className="hh-page-head">
        {title === null ? (
          <>
            <h1 className="hh-heading-lg" id="spark-h" tabIndex={-1}>
              {current.title}
            </h1>
            {dropped ? null : (
              <button type="button" className="hh-button" data-variant="ghost" data-size="sm" id="spark-title-edit" aria-describedby="spark-h" onClick={() => setTitle(current.title)}>
                Edit title
              </button>
            )}
          </>
        ) : (
          <>
            <h1 className="hh-visually-hidden" id="spark-h" tabIndex={-1}>
              {current.title}
            </h1>
            <form className="hh-row hh-spark-inline-form" aria-label="Edit the title" onSubmit={(e) => void saveTitle(e)}>
              <div className="hh-field hh-spark-inline-field">
                <label className="hh-label" htmlFor="spark-title">
                  Title
                </label>
                <input
                  className="hh-input"
                  id="spark-title"
                  value={title}
                  autoFocus
                  onChange={(e) => setTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== "Escape") return;
                    e.preventDefault();
                    e.stopPropagation();
                    cancelTitle();
                  }}
                />
              </div>
              <button type="submit" className="hh-button" data-variant="primary" disabled={busy}>
                <Icon name="check" /> Save title{" "}
                <kbd className="hh-kbd" aria-hidden="true">
                  ↵
                </kbd>
              </button>
              <button type="button" className="hh-button" data-variant="ghost" aria-keyshortcuts="Escape" onClick={cancelTitle}>
                Cancel{" "}
                <kbd className="hh-kbd" aria-hidden="true">
                  Esc
                </kbd>
              </button>
            </form>
          </>
        )}
        <SparkStatusBadge status={current.status} />
        <span className="hh-mono-sm">
          {projectFolder(current.project)} · captured {dayTime(current.captured_at)}
        </span>
      </div>
      {dropped ? (
        <div className="hh-alert" data-tone="info" role="status">
          <span className="hh-badge" data-tone="info">
            <Icon name="x" /> Dropped
          </span>
          <strong>Set aside {dayTime(current.updated_at)}</strong>
          <div className="hh-body-sm">A Dropped Spark is read-only. Restore returns it to Captured; the note and any Handoff history stay as they are.</div>
        </div>
      ) : null}
      <div className="hh-row" role="group" aria-label="Spark actions">
        {dropped ? (
          <>
            <button type="button" className="hh-button" data-variant="primary" disabled={busy} onClick={() => move("captured", "Spark restored · Captured")}>
              <Icon name="refresh" /> Restore
            </button>
            <button type="button" className="hh-button" aria-haspopup="dialog" disabled={busy} onClick={askDelete}>
              <Icon name="trash" /> Delete…
            </button>
          </>
        ) : (
          <>
            <HandoffMenu spark={current} onSpark={setSpark} />
            {current.status === "handed_off" ? (
              <button type="button" className="hh-button" disabled={busy} onClick={() => move("captured", "Spark set back · Captured")}>
                <Icon name="arrow-left" /> Set back to Captured
              </button>
            ) : null}
            <button type="button" className="hh-button" data-variant="ghost" disabled={busy} onClick={() => move("dropped", "Spark dropped")}>
              <Icon name="x" /> Drop
            </button>
          </>
        )}
      </div>
      {actionError ? (
        <p className="hh-error" role="alert">
          {actionError}
        </p>
      ) : null}
      <div className="hh-spark-detail">
        <section className="hh-card hh-stack" aria-labelledby="spark-note-h">
          <div className="hh-spark-head">
            <h2 className="hh-heading-md" id="spark-note-h">
              Note
            </h2>
            {dropped || note !== null ? null : (
              <button
                type="button"
                className="hh-button"
                data-variant="ghost"
                data-size="sm"
                id="spark-note-edit"
                aria-describedby="spark-note-h"
                onClick={() => setNote({ draft: current.note, base: current.note })}
              >
                <Icon name="markdown" /> {current.note ? "Edit note" : "Add a note"}
              </button>
            )}
          </div>
          {note === null ? (
            current.note ? (
              <Markdown className="hh-body hh-prose hh-measure" text={current.note} />
            ) : (
              <p className="hh-body-sm">No note</p>
            )
          ) : (
            <div className="hh-stack">
              {conflict ? (
                <div className="hh-alert" data-tone="warning" role="status">
                  <span className="hh-badge" data-tone="warning">
                    <Icon name="refresh" /> Changed
                  </span>
                  <strong>Changed on another device</strong>
                  <div className="hh-body-sm">
                    Your edit is kept until you save or reload.{" "}
                    <button type="button" className="hh-button" data-size="sm" onClick={() => setNote({ draft: current.note, base: current.note })}>
                      <Icon name="refresh" /> Reload
                    </button>
                  </div>
                </div>
              ) : null}
              <div className="hh-field">
                <label className="hh-label" htmlFor="spark-note">
                  Note · markdown
                </label>
                <textarea
                  ref={noteField}
                  className="hh-textarea hh-mono"
                  id="spark-note"
                  rows={13}
                  value={note.draft}
                  aria-describedby="spark-note-hint"
                  onChange={(e) => setNote({ draft: e.target.value, base: note.base })}
                  onKeyDown={noteKeys}
                />
                <p className="hh-hint" id="spark-note-hint">
                  ⌘↵ saves · Esc cancels. The note stays editable after a Handoff; Handoffs keep the text they copied.
                </p>
              </div>
              <div className="hh-row">
                <button type="button" className="hh-button" data-variant="primary" aria-keyshortcuts="Meta+Enter Control+Enter" disabled={busy} onClick={() => void saveNote()}>
                  <Icon name="check" /> Save note{" "}
                  <kbd className="hh-kbd" aria-hidden="true">
                    ⌘↵
                  </kbd>
                </button>
                <button type="button" className="hh-button" data-variant="ghost" onClick={cancelNote}>
                  Cancel
                </button>
              </div>
            </div>
          )}
        </section>
        <section className="hh-card hh-stack" aria-labelledby="spark-details-h">
          <h2 className="hh-heading-md" id="spark-details-h">
            Details
          </h2>
          <div className="hh-field">
            <label className="hh-label" htmlFor="spark-project">
              Project
            </label>
            <select
              className="hh-select"
              id="spark-project"
              value={current.project ?? ""}
              disabled={dropped || busy}
              aria-describedby="spark-project-hint"
              onChange={(e) => void act(() => editSpark(id, { project: e.target.value || null }), "Project saved")}
            >
              <option value="">No project</option>
              {current.project !== null && (roots === null || unlisted) ? (
                <option value={current.project}>
                  {projectFolder(current.project)}
                  {unlisted ? " · not in projects.json" : ""}
                </option>
              ) : null}
              {(roots ?? []).map((root) => (
                <option key={root} value={root}>
                  {projectFolder(root)}
                </option>
              ))}
            </select>
            <p className="hh-hint hh-mono-sm hh-spark-root" id="spark-project-hint">
              {current.project ? `${current.project}${unlisted ? " · not in projects.json" : ""}` : "Handoffs carry no project path."}
            </p>
          </div>
          <dl className="hh-dl">
            <dt>Status</dt>
            <dd>{sparkStatusWord(current.status)}</dd>
            <dt>Captured</dt>
            <dd className="hh-mono-sm">
              <time dateTime={current.captured_at}>{dayTime(current.captured_at)}</time>
            </dd>
            <dt>Updated</dt>
            <dd className="hh-mono-sm">
              <time dateTime={current.updated_at}>{dayTime(current.updated_at)}</time>
            </dd>
            <dt>Handoffs</dt>
            <dd className="hh-mono-sm">{current.handoffs.length}</dd>
          </dl>
        </section>
      </div>
      <HandoffHistory spark={current} />
      <dialog
        ref={dialog}
        className="hh-dialog"
        role="alertdialog"
        aria-labelledby="spark-delete-h"
        aria-describedby="spark-delete-d"
        onCancel={(e) => {
          e.preventDefault();
          closeDelete();
        }}
      >
        <div className="hh-overlay-head">
          <h2 className="hh-heading-md" id="spark-delete-h">
            Delete {current.title}?
          </h2>
          <button type="button" className="hh-icon-button" data-variant="ghost" aria-label="Close" onClick={closeDelete}>
            <Icon name="x" />
          </button>
        </div>
        <div className="hh-overlay-body">
          <p className="hh-body" id="spark-delete-d">
            It and its Handoff history are removed from this Hub.
          </p>
        </div>
        <div className="hh-overlay-foot">
          <button ref={keep} type="button" className="hh-button" onClick={closeDelete}>
            Keep Spark
          </button>
          <button type="button" className="hh-button" data-variant="destructive" onClick={() => void confirmDelete()}>
            <Icon name="trash" /> Delete Spark
          </button>
        </div>
      </dialog>
    </section>
  );
}
