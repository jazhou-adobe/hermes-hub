import { useEffect, useState } from "react";
import type { SparkView } from "../../../src/hub/engine.ts";
import { sparkView } from "../api.ts";
import { dayTime } from "../format.ts";
import { Markdown } from "../markdown.tsx";
import { linkClick } from "../router.ts";
import { projectFolder, SparkStatusBadge, sparkStatusWord } from "./status.tsx";

/** A Spark's own page at /sparks/<id> (sparks spec, layout A · Pages): the note beside its details. */
export function SparkPage({ id }: { id: string }) {
  // undefined while loading, null when this Hub has no such Spark.
  const [spark, setSpark] = useState<SparkView | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    sparkView(id)
      .then((s) => {
        if (cancelled) return;
        setSpark(s);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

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

  return (
    <section className="hh-page" aria-labelledby="spark-h">
      {breadcrumbs}
      <div className="hh-page-head">
        <h1 className="hh-heading-lg" id="spark-h">
          {spark.title}
        </h1>
        <SparkStatusBadge status={spark.status} />
        <span className="hh-mono-sm">
          {projectFolder(spark.project)} · captured {dayTime(spark.captured_at)}
        </span>
      </div>
      <div className="hh-spark-detail">
        <section className="hh-card hh-stack" aria-labelledby="spark-note-h">
          <h2 className="hh-heading-md" id="spark-note-h">
            Note
          </h2>
          {spark.note ? <Markdown className="hh-body hh-prose hh-measure" text={spark.note} /> : <p className="hh-body-sm">No note</p>}
        </section>
        <section className="hh-card hh-stack" aria-labelledby="spark-details-h">
          <h2 className="hh-heading-md" id="spark-details-h">
            Details
          </h2>
          <dl className="hh-dl">
            <dt>Project</dt>
            <dd>
              {spark.project ? (
                <>
                  {projectFolder(spark.project)}
                  <br />
                  <span className="hh-mono-sm hh-spark-root">{spark.project}</span>
                </>
              ) : (
                "No project"
              )}
            </dd>
            <dt>Status</dt>
            <dd>{sparkStatusWord(spark.status)}</dd>
            <dt>Captured</dt>
            <dd className="hh-mono-sm">
              <time dateTime={spark.captured_at}>{dayTime(spark.captured_at)}</time>
            </dd>
            <dt>Updated</dt>
            <dd className="hh-mono-sm">
              <time dateTime={spark.updated_at}>{dayTime(spark.updated_at)}</time>
            </dd>
            <dt>Handoffs</dt>
            <dd className="hh-mono-sm">{spark.handoffs.length}</dd>
          </dl>
        </section>
      </div>
    </section>
  );
}
