import { useEffect, useRef, useState, type FormEvent } from "react";
import { captureSpark, projectRoots } from "../api.ts";
import { Icon } from "../icons.tsx";
import { isTextField } from "../keys.tsx";
import { sparkCaptured, sparkToast, useStore } from "../store.ts";
import { projectFolder } from "./status.tsx";

/**
 * Quick capture (sparks spec: Quick capture): `i` from any page opens "Capture a Spark" outside a text field, without a
 * modifier, while single keys are on and no other dialog is open. Captured, it closes, clears and returns focus.
 */
export function CaptureDialog() {
  const ref = useRef<HTMLDialogElement>(null);
  const titleField = useRef<HTMLInputElement>(null);
  const returnTo = useRef<Element | null>(null);
  const shortcuts = useStore((s) => s.settings.shortcuts);
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [project, setProject] = useState("");
  const [roots, setRoots] = useState<string[]>([]);
  const [error, setError] = useState<{ field: "title" | "form"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "i" || !shortcuts || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || isTextField(e.target as Element)) return;
      if (document.querySelector("dialog[open]")) return;
      e.preventDefault();
      returnTo.current = document.activeElement;
      setError(null);
      ref.current?.showModal();
      titleField.current?.focus();
      projectRoots().then(setRoots, () => {});
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [shortcuts]);

  // Closed by Cancel, Esc, the close button or a capture: focus goes back where it was.
  function onClose() {
    const back = returnTo.current;
    returnTo.current = null;
    if (back instanceof HTMLElement && back.isConnected) back.focus();
  }

  async function capture(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!title.trim()) {
      setError({ field: "title", text: "Write a title first." });
      titleField.current?.focus();
      return;
    }
    setBusy(true);
    try {
      const spark = await captureSpark({ title, note, project: project || null });
      sparkCaptured(spark);
      setTitle("");
      setNote("");
      setProject("");
      setError(null);
      ref.current?.close();
      sparkToast(spark);
    } catch (err) {
      setError({ field: "form", text: `Not captured · ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setBusy(false);
    }
  }

  const listed = project === "" || roots.includes(project);
  return (
    <dialog ref={ref} className="hh-dialog" id="capture" aria-labelledby="capture-h" aria-describedby="capture-d" onClose={onClose}>
      <form onSubmit={(e) => void capture(e)}>
        <div className="hh-overlay-head">
          <h2 className="hh-heading-md" id="capture-h">
            Capture a Spark
          </h2>
          <button type="button" className="hh-icon-button" data-variant="ghost" aria-label="Close" onClick={() => ref.current?.close()}>
            <Icon name="x" />
          </button>
        </div>
        <div className="hh-overlay-body hh-stack">
          <p className="hh-body-sm" id="capture-d">
            It lands in Sparks as Captured. Hand it off later from its Handoff menu.
          </p>
          <div className="hh-field">
            <label className="hh-label" htmlFor="capture-title">
              Title (required)
            </label>
            <input
              ref={titleField}
              className="hh-input"
              id="capture-title"
              autoComplete="off"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              aria-invalid={error?.field === "title" ? true : undefined}
              aria-describedby={error?.field === "title" ? "capture-title-hint capture-err" : "capture-title-hint"}
            />
            <p className="hh-hint" id="capture-title-hint">
              One line. Enter saves.
            </p>
          </div>
          <div className="hh-field">
            <label className="hh-label" htmlFor="capture-note">
              Note (optional, markdown)
            </label>
            <textarea
              className="hh-textarea"
              id="capture-note"
              rows={3}
              placeholder="Why, what shape, open questions"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }}
              aria-describedby="capture-note-hint"
              aria-keyshortcuts="Meta+Enter Control+Enter"
            />
            <p className="hh-hint" id="capture-note-hint">
              ⌘↵ saves from the note. You can edit it at any time.
            </p>
          </div>
          <div className="hh-field">
            <label className="hh-label" htmlFor="capture-project">
              Project (optional)
            </label>
            <select className="hh-select" id="capture-project" value={project} onChange={(e) => setProject(e.target.value)} aria-describedby="capture-project-hint">
              <option value="">No project</option>
              {listed ? null : <option value={project}>{projectFolder(project)}</option>}
              {roots.map((root) => (
                <option key={root} value={root}>
                  {projectFolder(root)}
                </option>
              ))}
            </select>
            <p className="hh-hint hh-mono-sm hh-spark-root" id="capture-project-hint">
              {project || "Handoffs carry no project path."}
            </p>
          </div>
          {error ? (
            <p className="hh-error" id="capture-err" role="alert">
              {error.text}
            </p>
          ) : null}
        </div>
        <div className="hh-overlay-foot">
          <button type="button" className="hh-button" data-variant="ghost" onClick={() => ref.current?.close()}>
            Cancel <kbd className="hh-kbd" aria-hidden="true">Esc</kbd>
          </button>
          <button type="submit" className="hh-button" data-variant="primary" disabled={busy}>
            <Icon name="check" /> Capture Spark <kbd className="hh-kbd" aria-hidden="true">↵</kbd>
          </button>
        </div>
      </form>
    </dialog>
  );
}
