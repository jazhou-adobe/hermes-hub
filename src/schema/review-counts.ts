/**
 * The Verdict words, "N of M pages approved" and the Draft count (design-review-viewer spec: Verdicts,
 * Drafts): one rule for the viewer, the Feed card and the Design Reviews page.
 */
import type { Verdict } from "./types.ts";

/** The Human's unsent Comment Drafts on a Design Review (the shape of `design_reviews.comment_drafts`). */
export interface CommentDraftsShape {
  new: { text: string }[];
  resolve: unknown[];
  reopen: unknown[];
  withdraw: unknown[];
}

/** New Comments with text, plus Resolves, Reopens and Withdrawals. */
export function draftCount(d: CommentDraftsShape): number {
  return d.new.filter((n) => n.text.trim()).length + d.resolve.length + d.reopen.length + d.withdraw.length;
}

export interface ScopeVerdict {
  /** The persisted Verdict, as of the last Send. */
  verdict: Verdict;
  verdict_revision: number | null;
  /** Listed in the latest Revision's `changed[]`. */
  changed: boolean;
}

export interface VerdictWord {
  word: string;
  tone?: "success" | "destructive" | "warning";
  approved: boolean;
}

/**
 * `draft` is the pending Revision's Round Draft Verdict for this page × state (undefined: none set);
 * `pending` whether the latest Revision `n` is Pending. A changed page × state reads "Not reviewed
 * (changed)" until the Human sets a Verdict; a Verdict given on an earlier Revision names it.
 */
export function verdictWord(scope: ScopeVerdict, draft: Verdict | undefined, pending: boolean, n: number): VerdictWord {
  if (pending && draft !== undefined) {
    if (draft === "approve") return { word: "Approved", tone: "success", approved: true };
    if (draft === "reject") return { word: "Rejected", tone: "destructive", approved: false };
    return { word: "Not reviewed", approved: false };
  }
  if (scope.changed && (pending || scope.verdict === null)) return { word: "Not reviewed (changed)", tone: "warning", approved: false };
  if (scope.verdict === null) return { word: "Not reviewed", approved: false };
  const at = scope.verdict_revision !== null && scope.verdict_revision !== n ? ` in Rev ${scope.verdict_revision}` : "";
  return scope.verdict === "approve"
    ? { word: `Approved${at}`, tone: "success", approved: true }
    : { word: `Rejected${at}`, tone: "destructive", approved: false };
}

/**
 * A page's Verdict word from its states' words. The Human approves or rejects a page as a whole once every
 * state is right, and the viewer writes that one Verdict on each state; a state the Agent changed since
 * shows the page as "Not reviewed (changed)" until the Human decides it again.
 */
export function pageWord(states: VerdictWord[]): VerdictWord {
  const first = states[0]!;
  if (states.every((w) => w.word === first.word)) return first;
  if (states.some((w) => w.tone === "destructive")) return { word: "Rejected", tone: "destructive", approved: false };
  if (states.some((w) => w.tone === "warning")) return { word: "Not reviewed (changed)", tone: "warning", approved: false };
  if (states.every((w) => w.approved)) return { word: "Approved", tone: "success", approved: true };
  const approved = states.filter((w) => w.approved).length;
  return { word: approved ? `${approved} of ${states.length} states approved` : "Not reviewed", approved: false };
}

/** "N of M pages approved": `drafts` maps `page/state` to its Round Draft Verdict while the Revision is Pending. */
export function pageCounts(
  scopes: (ScopeVerdict & { page: string; state: string })[],
  drafts: ReadonlyMap<string, Verdict>,
  pending: boolean,
  n: number,
): { approved: number; pages: number } {
  const byPage = new Map<string, VerdictWord[]>();
  for (const s of scopes) byPage.set(s.page, [...(byPage.get(s.page) ?? []), verdictWord(s, drafts.get(`${s.page}/${s.state}`), pending, n)]);
  return { approved: [...byPage.values()].filter((words) => pageWord(words).approved).length, pages: byPage.size };
}
