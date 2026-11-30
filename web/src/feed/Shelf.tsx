import { useEffect, useState } from "react";
import type { ReviewListEntry } from "../../../src/hub/engine.ts";
import { reviewList } from "../api.ts";
import { plural } from "../format.ts";
import { linkClick } from "../router.ts";
import { useStore } from "../store.ts";

const STATUS_WORDS: Record<ReviewListEntry["status"], string> = {
  in_review: "In review",
  open: "Open",
  approved: "Approved",
  rejected: "Rejected",
  closed: "Closed",
};

/**
 * The Feed shelf (design-review-viewer spec: Drafts): Design Reviews holding unsent Comment Drafts and no
 * Pending Revision. Not Rounds: no index entry, no timer, no Send, never notifies, not in Feed counts.
 */
export function Shelf() {
  const touched = useStore((s) => s.touched);
  const rounds = useStore((s) => s.rounds);
  const [entries, setEntries] = useState<ReviewListEntry[]>([]);

  useEffect(() => {
    let live = true;
    reviewList().then(
      (reviews) => live && setEntries(reviews.filter((r) => r.drafts > 0 && r.pending === null)),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [touched, rounds]);

  if (entries.length === 0) return null;
  return (
    <section className="hh-panel hh-feed-shelf hh-stack" aria-labelledby="shelf-h">
      <h2 className="hh-heading-md" id="shelf-h">
        Unsent Drafts
      </h2>
      <p className="hh-body-sm">Drafts go out with the next Revision's Send.</p>
      <ul className="hh-feed-shelf-list">
        {entries.map((r) => {
          const to = `/reviews/${encodeURIComponent(r.design_review_id)}`;
          return (
            <li key={r.design_review_id} className="hh-feed-shelf-item">
              <span className="hh-feed-shelf-title">{r.title}</span>
              <span className="hh-badge">{STATUS_WORDS[r.status]}</span>
              <span className="hh-mono-sm">{plural(r.drafts, "Draft")}</span>
              <a className="hh-button" data-size="sm" href={to} onClick={linkClick(to)} aria-label={`Open ${r.title}`}>
                Open
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
