import { useEffect, useRef, useState, type FormEvent } from "react";
import { captureSpark } from "../api.ts";
import { dayTime, plural } from "../format.ts";
import { Icon } from "../icons.tsx";
import { linkClick } from "../router.ts";
import { announce, refreshSparks, sparkCaptured, useStore } from "../store.ts";
import { handoffFormWord, projectFolder, SparkStatusBadge } from "./status.tsx";

/** The Sparks list at /sparks (sparks spec, layout A · Pages): capture at the top, every Spark newest captured first. */
export function Sparks() {
  const list = useStore((s) => s.sparks);
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const empty = list !== null && list.sparks.length === 0;

  useEffect(() => {
    void refreshSparks();
  }, []);

  // Empty: the capture field takes focus, the one thing to do here.
  useEffect(() => {
    if (empty) field.current?.focus();
  }, [empty]);

  async function capture(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!title.trim()) {
      setError("Write a title first.");
      return;
    }
    setBusy(true);
    try {
      const spark = await captureSpark({ title });
      sparkCaptured(spark);
      setTitle("");
      setError(null);
      announce(`Spark captured: ${spark.title}`);
    } catch (err) {
      setError(`Not captured · ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
      field.current?.focus();
    }
  }

  return (
    <section className="hh-page" aria-labelledby="sparks-h">
      <div className="hh-page-head">
        <h1 className="hh-heading-lg" id="sparks-h">
          Sparks
        </h1>
        <span className="hh-mono" role="status">
          {list === null ? "Loading…" : `${plural(list.sparks.length, "Spark")} · ${list.counts.captured} Captured · newest captured first`}
        </span>
      </div>
      <form className="hh-card hh-stack" aria-label="Capture a Spark" onSubmit={(e) => void capture(e)}>
        <div className="hh-row hh-spark-inline-form">
          <div className="hh-field hh-spark-inline-field">
            <label className="hh-label" htmlFor="cap-title">
              Capture a Spark
            </label>
            <input
              ref={field}
              className="hh-input"
              id="cap-title"
              placeholder="One line: the Spark"
              value={title}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "cap-hint cap-err" : "cap-hint"}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>
          <button type="submit" className="hh-button" data-variant="primary" disabled={busy}>
            <Icon name="check" /> Capture
          </button>
        </div>
        <p className="hh-hint" id="cap-hint">
          Enter captures it as Captured. Or press <kbd className="hh-kbd">i</kbd> on any page.
        </p>
        {error ? (
          <p className="hh-error" id="cap-err" role="alert">
            {error}
          </p>
        ) : null}
      </form>
      {list === null ? (
        <div aria-busy="true" className="hh-stack">
          <span className="hh-skeleton"></span>
          <span className="hh-skeleton"></span>
        </div>
      ) : empty ? (
        <div className="hh-empty-state">
          <h2 className="hh-heading-md">No Sparks yet.</h2>
          <p className="hh-body-sm hh-measure">
            A Spark is a one-line title, an optional markdown note and an optional project. Capture one above; hand it off to Claude Code, Codex or omp when
            you are ready.
          </p>
        </div>
      ) : (
        <div className="hh-table-wrap" data-density="compact" role="region" tabIndex={0} aria-label="Sparks, newest captured first">
          <table className="hh-table">
            <caption className="hh-visually-hidden">Sparks, newest captured first</caption>
            <thead>
              <tr>
                <th scope="col">Spark</th>
                <th scope="col">Project</th>
                <th scope="col">Status</th>
                <th scope="col">Last Handoff</th>
                <th scope="col">Captured</th>
              </tr>
            </thead>
            <tbody>
              {list.sparks.map((s) => {
                const to = `/sparks/${encodeURIComponent(s.id)}`;
                return (
                  <tr key={s.id} data-spark={s.id}>
                    <td>
                      <a className="hh-link" href={to} onClick={linkClick(to)}>
                        {s.title}
                      </a>
                    </td>
                    <td className="hh-mono-sm" title={s.project ?? undefined}>
                      {projectFolder(s.project)}
                    </td>
                    <td>
                      <SparkStatusBadge status={s.status} />
                    </td>
                    <td>
                      {s.last_handoff ? (
                        <span className="hh-mono-sm">
                          {handoffFormWord(s.last_handoff)} ·{" "}
                          <time dateTime={s.last_handoff.at}>{new Date(s.last_handoff.at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</time>
                        </span>
                      ) : (
                        <span className="hh-body-sm">No Handoff yet</span>
                      )}
                    </td>
                    <td className="hh-mono">
                      <time dateTime={s.captured_at}>{dayTime(s.captured_at)}</time>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
