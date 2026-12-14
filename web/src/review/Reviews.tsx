import { useEffect, useRef, useState } from "react";
import type { ReviewListEntry } from "../../../src/hub/engine.ts";
import { deleteReview, reviewList } from "../api.ts";
import { Callsign } from "../feed/Round.tsx";
import { hhmm, plural } from "../format.ts";
import { Icon } from "../icons.tsx";
import { linkClick } from "../router.ts";
import { announce, useStore } from "../store.ts";
import { DeleteReviewDialog } from "./Viewer.tsx";

const STATUS: Record<ReviewListEntry["status"], { word: string; tone: string }> = {
  in_review: { word: "In review", tone: "pending" },
  open: { word: "Open", tone: "info" },
  approved: { word: "Approved", tone: "success" },
  rejected: { word: "Rejected", tone: "destructive" },
  closed: { word: "Closed", tone: "expired" },
};

/** `14:06` today, else `3 Nov 14:06`. */
function activity(iso: string): string {
  const d = new Date(iso);
  if (d.toDateString() === new Date().toDateString()) return hhmm(iso);
  return `${d.toLocaleDateString(undefined, { day: "numeric", month: "short" })} ${hhmm(iso)}`;
}

/** The Design Reviews page at /reviews (design-review-viewer spec: Routes and entry points). */
export function Reviews() {
  const [reviews, setReviews] = useState<ReviewListEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A new Revision, a Send or a Draft touches a Round; refetch so the list follows without a reload.
  const touched = useStore((s) => s.touched?.n ?? 0);
  const inFeed = useStore((s) => s.rounds.length);
  const [deleted, setDeleted] = useState(0);
  const [doomed, setDoomed] = useState<ReviewListEntry | null>(null);
  const deleteDialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    let cancelled = false;
    reviewList()
      .then((list) => {
        if (cancelled) return;
        setReviews(list);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [touched, inFeed, deleted]);

  async function remove(r: ReviewListEntry) {
    try {
      await deleteReview(r.design_review_id);
      announce(`Design Review deleted: ${r.title}`);
      setDeleted((n) => n + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <section className="hh-page" aria-labelledby="reviews-h">
      <div className="hh-page-head">
        <h1 className="hh-heading-lg" id="reviews-h">
          Design Reviews
        </h1>
        <span className="hh-mono" role="status">
          {reviews === null ? (error ? "" : "Loading…") : `${plural(reviews.length, "Design Review")} · last activity first`}
        </span>
      </div>
      {error ? (
        <p className="hh-error" role="alert">
          <span className="hh-badge" data-tone="destructive">
            Error
          </span>{" "}
          {error}
        </p>
      ) : null}
      {reviews !== null && reviews.length === 0 ? (
        <div className="hh-empty-state">
          <p className="hh-heading-md">No Design Reviews yet.</p>
          <p className="hh-body-sm">
            A Design Review starts when an Agent submits its first Revision, for example with <code className="hh-mono-sm">hermes-hub review submit</code>.
          </p>
        </div>
      ) : reviews !== null ? (
        <div className="hh-table-wrap" data-density="compact" role="region" tabIndex={0} aria-label="Design Reviews">
          <table className="hh-table">
            <caption className="hh-visually-hidden">Design Reviews, last activity first</caption>
            <thead>
              <tr>
                <th scope="col">Design Review</th>
                <th scope="col">Status</th>
                <th scope="col">Revision</th>
                <th scope="col">Approved</th>
                <th scope="col">Open Comments</th>
                <th scope="col">Drafts</th>
                <th scope="col">Last activity</th>
                <th scope="col">
                  <span className="hh-visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {reviews.map((r) => {
                const to = `/reviews/${encodeURIComponent(r.design_review_id)}`;
                return (
                  <tr key={r.design_review_id} data-review={r.design_review_id}>
                    <td>
                      <a className="hh-link" href={to} onClick={linkClick(to)}>
                        {r.title}
                      </a>
                      <br />
                      <span className="hh-mono-sm">{r.design_review_id}</span>
                    </td>
                    <td>
                      <span className="hh-badge" data-tone={STATUS[r.status].tone}>
                        {STATUS[r.status].word}
                      </span>
                      {r.status === "in_review" && r.pending ? (
                        <>
                          <br />
                          <span className="hh-body-sm">
                            <Callsign name={r.pending.callsign} />
                          </span>
                        </>
                      ) : null}
                    </td>
                    <td className="hh-mono">Rev {r.latest_revision}</td>
                    <td className="hh-mono">
                      {r.approved} of {plural(r.pages, "page")} approved
                    </td>
                    <td className="hh-mono">{r.open_comments}</td>
                    <td className="hh-mono">{r.drafts ? plural(r.drafts, "Draft") : "None"}</td>
                    <td className="hh-mono">
                      <time dateTime={r.activity_at}>{activity(r.activity_at)}</time>
                    </td>
                    <td>
                      {r.status === "closed" ? (
                        <button
                          type="button"
                          className="hh-button"
                          data-size="sm"
                          data-variant="ghost"
                          onClick={() => {
                            setDoomed(r);
                            deleteDialog.current?.showModal();
                          }}
                        >
                          <Icon name="trash" /> Delete<span className="hh-visually-hidden"> {r.title}</span>
                        </button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
      <DeleteReviewDialog dialogRef={deleteDialog} title={doomed?.title ?? ""} revisions={doomed?.latest_revision ?? 0} onDelete={() => doomed && void remove(doomed)} />
    </section>
  );
}
