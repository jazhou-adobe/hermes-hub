/** TypeScript view of docs/specs/round.schema.json (hermes.round/v1, hermes.answer/v1) and of
 * round.v2.schema.json / answer.v2.schema.json (hermes.round/v2, hermes.answer/v2: Design Reviews). */

export type Markdown = string;

export type Policy =
  | { on_timeout: "wait" }
  | { on_timeout: "apply_recommended" | "cancel"; after_seconds: number };

export interface Link {
  url: string;
  label?: string;
}

export type Attachment =
  | { kind: "markdown"; content: Markdown; title?: string }
  | { kind: "diff"; content: string; path?: string; title?: string }
  | { kind: "code"; content: string; language?: string; path?: string; start_line?: number; title?: string }
  | { kind: "image"; media_type: "image/png" | "image/jpeg" | "image/webp" | "image/gif"; data: string; alt: string; title?: string }
  | { kind: "file"; path: string; content: string; title?: string }
  | { kind: "link"; url: string; title?: string; description?: string };

export interface Option {
  id: string;
  label: string;
  detail?: Markdown;
}

interface QuestionBase {
  id: string;
  prompt: string;
  detail?: Markdown;
  required?: boolean;
  policy?: Policy;
  attachments?: Attachment[];
}

export interface SingleQuestion extends QuestionBase {
  kind: "single";
  options: Option[];
  recommended?: string;
  allow_other?: boolean;
}

export interface MultiQuestion extends QuestionBase {
  kind: "multi";
  options: Option[];
  recommended?: string[];
  allow_other?: boolean;
  min_selected?: number;
  max_selected?: number;
}

export interface TextQuestion extends QuestionBase {
  kind: "text";
  placeholder?: string;
  recommended?: string;
  multiline?: boolean;
  max_length?: number;
}

export interface Proposal {
  format: "text" | "command" | "json";
  value: unknown;
  editable?: boolean;
  json_schema?: object;
}

export interface ApproveQuestion extends QuestionBase {
  kind: "approve";
  proposal?: Proposal;
  approve_label?: string;
  reject_label?: string;
  recommended?: "approve" | "reject";
}

export type Question = SingleQuestion | MultiQuestion | TextQuestion | ApproveQuestion;

export interface Round {
  schema: "hermes.round/v1";
  title: string;
  context?: Markdown;
  idempotency_key?: string;
  supersedes?: string;
  links?: Link[];
  policy?: Policy;
  attachments?: Attachment[];
  questions: Question[];
}

export type Outcome = "answered" | "dismissed" | "redirected" | "expired" | "cancelled";

export type QuestionValue =
  | null
  | { selected: string }
  | { other: string }
  | { selected: string[]; other?: string }
  | { text: string }
  | { decision: "approve" | "reject"; edited: boolean; proposal?: unknown };

export interface QuestionAnswer {
  value: QuestionValue;
  note?: string;
  set_by: "human" | "policy" | "none";
  suggested_by?: string;
}

export interface Answer {
  schema: "hermes.answer/v1";
  round_id: string;
  outcome: Outcome;
  message?: string;
  note?: string;
  questions: Record<string, QuestionAnswer>;
  decided_at: string;
  cancelled_by?: "agent" | "human";
  superseded_by?: string;
}

/** What get/wait returns while a Round is pending. */
export interface PendingStatus {
  status: "pending";
  next_deadline: string | null;
}

// ── Design Reviews (design-review spec) ────────────────────────────────────

export type Verdict = "approve" | "reject" | null;

export interface VariantDoc {
  id: string;
  label: string;
}

export interface StateDoc {
  id: string;
  label?: string;
  target?: string;
  /** Keyed by declared variant id. */
  targets?: Record<string, string>;
}

export interface PageDoc {
  id: string;
  label?: string;
  states: StateDoc[];
}

export interface ScopeRef {
  page: string;
  state: string;
}

export interface CarryEntryDoc {
  comment: string;
  disposition: "resolved" | "declined" | "reply";
  note: string;
}

export interface RubricDoc {
  scale: { min: number; max: number; labels?: Record<string, string> };
  criteria: { id: string; label: string; detail?: Markdown }[];
}

/** A `hermes.round/v2` document: one Revision of a Design Review. */
export interface RevisionDoc {
  schema: "hermes.round/v2";
  source: { path: string } | { url: string };
  design_review_id?: string;
  review_title?: string;
  context?: Markdown;
  variants?: VariantDoc[];
  pages?: PageDoc[];
  changed?: ScopeRef[];
  carry?: CarryEntryDoc[];
  rubric?: RubricDoc;
  source_ref?: string;
  recommended?: string;
  supersedes?: string;
}

export interface RevisionWarning {
  code: "root_relative_urls";
  files: string[];
}

export interface ScopeFeedback {
  page: string;
  state: string;
  verdict: Verdict;
  verdict_revision: number | null;
  changed: boolean;
  hmr_generation?: number;
  scores: { criterion: string; value: number; note?: string }[];
}

export interface ThreadEntryDoc {
  by: "human" | "agent";
  revision: number;
  action: "comment" | "resolved" | "declined" | "reply" | "reopened" | "withdrawn";
  text: string;
}

export interface CommentDoc {
  id: string;
  status: "open" | "resolved" | "declined" | "withdrawn";
  change: "new" | "reopened" | "resolved" | "withdrawn" | null;
  page: string;
  state: string;
  variant: string | null;
  text: string;
  created_revision: number;
  viewport: 1440 | 834 | 390;
  theme: "light" | "dark";
  hmr_generation?: number;
  thread: ThreadEntryDoc[];
}

/** The `design` value of an answered Revision (`hermes.answer/v2`). */
export interface DesignFeedback {
  design_review_id: string;
  revision: number;
  status: "open" | "approved" | "rejected";
  source_ref?: string;
  overall: { verdict: Verdict; note: string | null };
  pick: { variant: string } | { mix: string[]; note: string } | null;
  variant_scores: { variant: string; criterion: string; value: number; note?: string }[];
  scopes: ScopeFeedback[];
  comments: CommentDoc[];
  warnings: RevisionWarning[];
}

export interface RevisionAnswer {
  schema: "hermes.answer/v2";
  round_id: string;
  outcome: Exclude<Outcome, "expired">;
  message?: string;
  note?: string;
  decided_at: string;
  cancelled_by?: "agent" | "human";
  superseded_by?: string;
  design: DesignFeedback | null;
}

/** What every door delivers: a plain Round's Answer or a Revision's; readers branch on `schema`. */
export type AnyAnswer = Answer | RevisionAnswer;

/** `review show` / `review close`, `GET /v1/design-reviews/{id}`, `POST …/close` (design-review spec). */
export interface Review {
  design_review_id: string;
  title: string;
  status: "in_review" | "open" | "approved" | "rejected" | "closed";
  latest_revision: number;
  pending: { round_id: string; revision: number; callsign: string } | null;
  scopes: { page: string; state: string; verdict: Verdict; verdict_revision: number | null }[];
  comments: CommentDoc[];
}
