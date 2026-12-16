import type { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG, type AutoAskRule, type HubConfig } from "../config.ts";
import { HubError } from "../errors.ts";
import { canonicalJson, hubChecks, oversizedAttachment } from "../schema/checks.ts";
import { effectivePolicy } from "../schema/policy.ts";
import { DEFAULT_SETTINGS, mergeSettings, type HubSettings } from "../settings.ts";
import { SPARK_AGENTS, sparkMarkdown, type SparkAgent } from "../spark-handoff.ts";
import type {
  Answer,
  AnyAnswer,
  CarryEntryDoc,
  CommentDoc,
  DesignFeedback,
  Markdown,
  Outcome,
  PendingStatus,
  QuestionValue,
  PageDoc,
  Review,
  RevisionAnswer,
  RevisionDoc,
  RevisionWarning,
  Round,
  RubricDoc,
  ScopeFeedback,
  ScopeRef,
  StateDoc,
  ThreadEntryDoc,
  VariantDoc,
  Verdict,
} from "../schema/types.ts";
import {
  isCommentDrafts,
  isDismissInput,
  isDraft,
  isRedirectInput,
  isRevisionSendInput,
  isSendInput,
  isSessionRequest,
  validateRevision,
  validateRound,
  validationIssues,
  type CommentDraftsDoc,
  type DesignDraftValue,
  type Draft,
  type RevisionSendInput,
  type SessionRequest,
} from "../schema/validate.ts";
import { contentsDir } from "../paths.ts";
import { contentPath, contentsStats, ingest, probeDevServer, sweepOrphans, type StoredFile } from "./contents.ts";
import { draftCount, pageCounts } from "../schema/review-counts.ts";
import { VERSION } from "../version.ts";
import {
  buildPrompt,
  capOutput,
  draftHasValue,
  extractLastJsonObject,
  parseSuggestion,
  type AdvisorRunView,
  type Suggestion,
} from "./advisors.ts";
import { answerQuestions, lockValue, parseHumanValue, type Locks } from "./answers.ts";
import { callsign, project, resolveCallsigns } from "./callsign.ts";
import { RESUME } from "../kinds.ts";
import { noopLogger, type Logger } from "./log.ts";
import type { AgentMesh } from "./omp-mesh.ts";
import { MAX_MESSAGE_CHARS, MESSAGE_PREFIX } from "../agent-message.ts";

export type { AdvisorRunView, Suggestion } from "./advisors.ts";

export interface SessionRow {
  id: string;
  token: string;
  kind: string;
  session_key: string;
  label: string | null;
  cwd: string | null;
}

interface RoundRow {
  id: string;
  session_id: string;
  status: "pending" | Outcome;
  round: string;
  answer: string | null;
  received_at: string;
  decided_at: string | null;
  delivered_at: string | null;
  position: number;
  idempotency_key: string | null;
  body_hash: string | null;
  locks: string;
  draft: string | null;
  feed_removed_at: string | null;
  /** The Round's current valid Suggestion (delegation spec), JSON; cleared when the Round ends. */
  suggestion: string | null;
}

/** A Revision beside its Round (design-review spec, revision-contents spec). */
interface RevisionRow {
  round_id: string;
  design_review_id: string;
  n: number;
  document: string;
  source_kind: string;
  source: string;
  token: string;
  warnings: string;
  total_bytes: number;
  file_count: number;
  got_approve: number;
  pruned_at: string | null;
}

/** The Design Review record beside a chain of Revisions (design-review spec). */
interface DesignReviewRow {
  id: string;
  title: string;
  status: Review["status"];
  created_at: string;
  updated_at: string;
  comment_drafts: string;
}

/** What the Command Center needs to show a Revision on its compact Feed card (command-center spec: Revisions in the Feed). */
export interface RevisionView {
  design_review_id: string;
  /** The Revision number, from 1. */
  n: number;
  /** The Design Review's title (the Round's title adds ` · Rev n`). */
  title: string;
  status: "in_review" | "open" | "approved" | "rejected" | "closed";
  source_kind: string;
  /** The absolute path the Hub read. */
  source: string;
  /** This Revision's page × states with their persisted Verdicts: the card's chips and "N of M approved". */
  scopes: ScopeSummary[];
  /** Open Comments on the Design Review. */
  open_comments: number;
  warnings: RevisionWarning[];
  comment_drafts: CommentDraftsDoc;
  /** Whether this is the Design Review's latest Revision (its `/rounds/<id>` opens the viewer). */
  latest: boolean;
}

/** One page × state of a Revision with its persisted Verdict. */
export interface ScopeSummary {
  page: string;
  page_label: string;
  state: string;
  state_label: string;
  /** The persisted Verdict, as of the last Send. */
  verdict: Verdict;
  verdict_revision: number | null;
  /** Listed in the Revision's `changed[]`. */
  changed: boolean;
}

/** One render of a page × state: a framed page, a screenshot shown as a plain image, or a dev-server page. */
export interface ViewerFrame {
  /** The variant id, or null without variants. */
  variant: string | null;
  /**
   * `/r/<token>/<target>`, or null once Contents no longer serve it. For `preview`, the path on the
   * dev server (`/pricing?billing=annual`): the viewer asks `POST /cc/previews` for its frame URL.
   */
  src: string | null;
  kind: "html" | "image" | "preview";
  /** An image's pixel width when the Hub could read it (the viewer offers the nearest preset). */
  width: number | null;
}

/** One page × state as the viewer shows it (design-review-viewer spec: Layout: Rail). */
export interface ViewerScope extends ScopeSummary {
  /** One render per declared variant (`variant: null` without variants). */
  frames: ViewerFrame[];
}

/** One ended Revision on the viewer's History tab (design-review-viewer spec: History); no render. */
export interface HistoryEntry {
  round_id: string;
  n: number;
  /** The Answer as delivered: Outcome, note or redirect message, and the design feedback when sent. */
  answer: RevisionAnswer;
  /** The Agent's Carries on this Revision: applied when it was answered, dropped otherwise. */
  carry: CarryEntryDoc[];
  /** Verdicts, Pick and scores left in the Round Draft when it ended without Send ("Not sent"). */
  not_sent: DesignDraftValue | null;
}

/** `GET /cc/design-reviews`: one row of the Design Reviews page (design-review-viewer spec: Routes). */
export interface ReviewListEntry {
  design_review_id: string;
  title: string;
  status: Review["status"];
  latest_revision: number;
  /** "N of M pages approved": a page counts once every state is approved, Round Draft Verdicts included. */
  approved: number;
  pages: number;
  open_comments: number;
  /** The Human's unsent Comment Drafts. */
  drafts: number;
  pending: { round_id: string; callsign: string } | null;
  /** The latest of the record's update, a Revision's arrival and a Revision's end. */
  activity_at: string;
}

/** `GET /cc/design-reviews/:id`: everything the viewer at `/reviews/<id>` shows (design-review-viewer spec). */
export interface ReviewViewerView {
  design_review_id: string;
  title: string;
  status: Review["status"];
  /** The latest Revision: the one the viewer always shows. */
  revision: {
    round_id: string;
    n: number;
    source: string;
    source_kind: string;
    source_ref?: string;
    context?: Markdown;
    variants: VariantDoc[];
    recommended?: string;
    rubric?: RubricDoc;
    /** The Agent's proposed Carries, only while the Revision is Pending (applied on Send). */
    carry: CarryEntryDoc[];
    warnings: RevisionWarning[];
  };
  scopes: ViewerScope[];
  /** Page × states the latest Revision no longer has that still hold open Comments ("Page removed"). */
  removed: ScopeRef[];
  /** Every Comment with its thread, open or closed (`change` is null). */
  comments: CommentDoc[];
  comment_drafts: CommentDraftsDoc;
  /** The Pending Revision's Round (its Round Draft holds Verdicts, Pick and scores); null when none. */
  pending: FeedRoundView | null;
  /** Every Revision that has ended, newest first. */
  history: HistoryEntry[];
}

interface AdvisorRunRow {
  id: string;
  round_id: string;
  advisor_name: string;
  trigger: "manual" | "auto";
  brief: string | null;
  started_at: string;
  ended_at: string | null;
  status: AdvisorRunView["status"];
  raw_output: string | null;
  suggestion: string | null;
}

/** A Round as the Command Center sees it: pending, or ended in place (expired, cancelled, superseded). */
export interface FeedRoundView {
  id: string;
  status: "pending" | Outcome;
  position: number;
  received_at: string;
  /** `project` is the session's git root, else its cwd (agent-identity spec); the Feed filters by it. */
  session: { id: string; kind: string; callsign: string; project: string | null; branch: string | null };
  round: Round;
  locks: Locks;
  /** Absolute deadlines of open Questions, by Question id. */
  deadlines: Record<string, string>;
  draft: Draft | null;
  answer: AnyAnswer | null;
  /** Set when this Round is a Revision of a Design Review. */
  revision: RevisionView | null;
  /** Advisor runs for this Round, most recent first (delegation spec: History). */
  advisor_runs: AdvisorRunView[];
  /** The Round's current valid Suggestion, if any (delegation spec). */
  suggestion: Suggestion | null;
}

/** An Agent session on the roster (agent-identity spec). */
export interface AgentView {
  id: string;
  kind: string;
  session_key: string;
  label: string | null;
  cwd: string | null;
  callsign: string;
  liveness: "live" | "idle" | "gone";
  last_seen: string;
  pending_count: number;
  resume: string | null;
  detection: { step: number; source: string; documented: boolean } | null;
  signals: Record<string, unknown> | null;
  project: string | null;
  git: { root?: string; branch?: string; head?: string; remote?: string } | null;
  host: string | null;
  /** The running omp instance holding this session (Running), from omp's agent mesh; null when none does. */
  omp: { pid: number; status: string; title: string | null } | null;
}

/** What a Message got back from omp: `injected` into its turn, or `revived` from parked. */
export interface MessageResult {
  outcome: string;
  pid: number;
}

/** A running omp instance that no session on the roster matches: it has not contacted the Hub, or was Forgotten. */
export interface DetectedOmp {
  pid: number;
  session_id: string;
  cwd: string | null;
  project: string | null;
  title: string | null;
}

/** Detect (agent-identity spec: Messages): the mesh's state, and the running omp instances off the roster. */
export interface OmpDetection {
  state: "connected" | "unavailable" | "unsupported";
  reason: string | null;
  peers: DetectedOmp[];
}

/** One Round at its own URL (`/rounds/<id>`): any status, plus what only the log otherwise shows. */
export interface RoundDetail {
  view: FeedRoundView;
  decided_at: string | null;
  delivered_at: string | null;
  /** Whether the Round is still in the Feed (pending, or ended in place and not removed). */
  in_feed: boolean;
}

/** `config.toml` as loaded, for Settings (read-only there; hub-operations spec). */
export interface ConfigStatus {
  path: string | null;
  /** When the file was last loaded successfully (the Hub's start, or a hot reload). */
  loaded_at: string | null;
  /** The last reload error; the previous config stays active while it is set. */
  error: string | null;
  /** Set when the port changed in the file but the Hub keeps serving on the old one. */
  restart_needed: boolean;
}

export interface StorageInfo {
  /** The database file, in the Hub's data folder; empty for an in-memory database. */
  db_path: string;
  db_bytes: number;
  /** Bytes of Attachment content across every stored Round (their share of the database). */
  attachment_bytes: number;
  /** Settings → Storage (revision-contents spec §8): the unique files in `contents/sha256/`. */
  contents_bytes: number;
  contents_files: number;
  rounds: number;
}

export type HubEvent =
  | { type: "round.created"; view: FeedRoundView }
  | { type: "round.locked"; view: FeedRoundView }
  /** `view` is set when the Round stays in the Feed (ended in place); null when it leaves for the log. */
  | { type: "round.ended"; round_id: string; answer: AnyAnswer; view: FeedRoundView | null }
  /** A new Round took the place of `replaces`. */
  | { type: "round.superseded"; replaces: string; view: FeedRoundView }
  | { type: "round.removed"; round_id: string }
  | { type: "draft.saved"; round_id: string; draft: Draft }
  | { type: "session.forgotten"; session_id: string }
  /** Which Agent sessions are Running (omp's agent mesh) changed; the roster refetches. */
  | { type: "agents.changed" }
  /** An Advisor run started on this Round (delegation spec); `view.advisor_runs[0]` is the new run. */
  | { type: "advisor.started"; view: FeedRoundView }
  /** An Advisor run ended (succeeded, failed, timed out or was cancelled). */
  | { type: "advisor.ended"; view: FeedRoundView }
  /** The Command Center's live settings changed (from any tab). */
  | { type: "settings.changed"; settings: HubSettings }
  /** A dev server's HMR generation moved (revision-contents spec §7); `upstream` is its origin. */
  | { type: "preview.hmr"; upstream: string; generation: number }
  /** A Spark changed (sparks spec: Live updates); every tab refetches what it shows of it. */
  | { type: "spark"; id: string; change: SparkChange };

/** What happened to a Spark, on the `spark` event. */
export type SparkChange = "captured" | "edited" | "status" | "handoff" | "deleted";

/** A Spark's status (sparks spec: Status). */
export type SparkStatus = "captured" | "handed_off" | "dropped";

/** One Handoff: what was copied, and the Spark's values at that moment (sparks spec: Handoffs). */
export interface SparkHandoff {
  at: string;
  form: "markdown" | "agent_command";
  agent: SparkAgent | null;
  title: string;
  note: string;
  project: string | null;
}

interface SparkRow {
  id: string;
  title: string;
  note: string;
  project: string | null;
  status: SparkStatus;
  captured_at: string;
  updated_at: string;
}

/** `GET /cc/sparks/<id>`: one Spark with its Handoffs, oldest first. */
export interface SparkView extends SparkRow {
  handoffs: SparkHandoff[];
}

/** A row of `GET /cc/sparks`: the Spark and its last Handoff, if any. */
export interface SparkListEntry extends SparkRow {
  last_handoff: Pick<SparkHandoff, "at" | "form" | "agent"> | null;
  /** On a search: the title with our own `<mark>` delimiters around the matched words. */
  title_marked?: string;
  /** On a search whose words hit the note: an excerpt of it with `<mark>` delimiters. */
  snippet?: string;
}

/** `GET /cc/sparks?status=&project=&q=` (sparks spec: List). */
export interface SparkFilter {
  /** The statuses shown; omitted = Captured and Handed off (Dropped off by default). */
  status?: SparkStatus[];
  /** A project root, or null for Sparks with no project (`project=none`). */
  project?: string | null;
  /** Free text over titles and notes (`sparks_fts`). */
  q?: string;
}

export const SPARK_STATUSES: readonly SparkStatus[] = ["captured", "handed_off", "dropped"];
export const DEFAULT_SPARK_STATUSES: readonly SparkStatus[] = ["captured", "handed_off"];

/**
 * A search box's text as an FTS5 query that can never be a syntax error: each word becomes a quoted
 * prefix phrase (quotes doubled), all of them required. Null when there are no words.
 */
export function ftsWords(q: string): string | null {
  const words = q.split(/\s+/).filter(Boolean);
  return words.length ? words.map((w) => `"${w.replaceAll('"', '""')}"*`).join(" ") : null;
}

/** `POST /cc/sparks/<id>/handoffs`: the Handoff recorded, the markdown it copies, and the Spark after it. */
export interface SparkHandoffResult {
  handoff: SparkHandoff;
  markdown: string;
  spark: SparkView;
}

/** `GET /cc/sparks`: the matching Sparks newest captured first; counts and projects cover every Spark. */
export interface SparkList {
  sparks: SparkListEntry[];
  counts: Record<SparkStatus, number>;
  /** The projects in use, by root; null last when some Spark has no project. */
  projects: (string | null)[];
}

const SPARK_TITLE_MAX = 200;
const SPARK_NOTE_MAX_BYTES = 64 * 1024;

/** A Spark title as stored: one line, 1–200 characters after trimming. */
function sparkTitle(raw: unknown): string {
  if (typeof raw !== "string") throw new HubError("invalid_spark", "title is required", { field: "title" });
  if (/[\r\n]/.test(raw)) throw new HubError("invalid_spark", "title must be one line", { field: "title" });
  const title = raw.trim();
  const length = [...title].length;
  if (length < 1 || length > SPARK_TITLE_MAX) {
    throw new HubError("invalid_spark", `title must be 1–${SPARK_TITLE_MAX} characters`, { field: "title" });
  }
  return title;
}

/** A Spark note: markdown, at most 64 KiB of UTF-8. */
function sparkNote(raw: unknown): string {
  if (typeof raw !== "string") throw new HubError("invalid_spark", "note must be a string", { field: "note" });
  if (Buffer.byteLength(raw, "utf8") > SPARK_NOTE_MAX_BYTES) {
    throw new HubError("invalid_spark", "note must be at most 64 KiB of UTF-8", { field: "note" });
  }
  return raw;
}

/** A Spark project: a `projects.json` root, or null. */
function sparkProject(raw: unknown, projects: readonly string[]): string | null {
  if (raw !== null && typeof raw !== "string") throw new HubError("invalid_spark", "project must be a path or null", { field: "project" });
  if (raw !== null && !projects.includes(raw)) throw new HubError("unknown_project", `${raw} is not in projects.json`, { project: raw });
  return raw;
}

/** The moves `POST /cc/sparks/<id>/status` makes (sparks spec: Status): Drop, Set back to Captured and Restore. */
const SPARK_MOVES: Record<SparkStatus, readonly SparkStatus[]> = {
  captured: ["dropped"],
  handed_off: ["captured", "dropped"],
  dropped: ["captured"],
};

/** A log entry's kind: a plain Round or a Design Review Revision (answered-log spec: Filters). */
export type LogType = "round" | "revision";
/** Whether the Agent picked the Answer up. */
export type LogDelivery = "delivered" | "not_picked_up";
/** Who set a value: You, Policy, or an Advisor's Suggestion (the setter words the log shows). */
export type LogSetter = "human" | "policy" | "advisor";

/** Filters for the answered log; present fields combine with AND (answered-log spec). */
export interface LogFilter {
  outcome?: Outcome;
  type?: LogType;
  delivery?: LogDelivery;
  /** At least one value was set by this setter; a Revision with feedback counts as `human`. */
  set_by?: LogSetter;
  session_id?: string;
  callsign?: string;
  project?: string;
  /** `decided_at >= from` */
  from?: string;
  /** `decided_at <= to` */
  to?: string;
  /** Free-text query over `log_fts`. */
  q?: string;
  /** Page size; omitted = every matching entry. */
  limit?: number;
  /** Matching entries skipped before the page. */
  offset?: number;
}

export interface LogMeta {
  round_id: string;
  callsign: string;
  project: string | null;
  received_at: string;
  delivered_at: string | null;
  superseded_by?: string;
  /** A Revision's Design Review and number (answered-log spec: Export). */
  design_review_id?: string;
  revision?: number;
}

/** One ended Round as the answered log shows it: `{round, answer, meta}` plus the Draft snapshot
 * and, for a free-text search, the matched snippet with `<mark>` highlights. */
export interface LogEntry {
  round: Round;
  answer: AnyAnswer;
  meta: LogMeta;
  draft: Draft | null;
  /** A Revision's `hermes.round/v2` document as submitted; `round` is its Feed stand-in. */
  revision_doc?: RevisionDoc;
  snippet?: string;
}

/** Round content never reaches the log (logs spec): just ids, event names, callsigns, outcomes. */
function logFieldsFor(e: HubEvent): Record<string, unknown> {
  switch (e.type) {
    case "round.created":
    case "round.locked":
      return { round_id: e.view.id, session_id: e.view.session.id, callsign: e.view.session.callsign };
    case "round.ended":
      return { round_id: e.round_id, outcome: e.answer.outcome };
    case "round.superseded":
      return { round_id: e.view.id, replaces: e.replaces };
    case "round.removed":
      return { round_id: e.round_id };
    case "draft.saved":
      return { round_id: e.round_id };
    case "advisor.started":
    case "advisor.ended":
      return { round_id: e.view.id, callsign: e.view.session.callsign };
    case "session.forgotten":
      return { session_id: e.session_id };
    case "agents.changed":
    case "settings.changed":
      return {};
    case "preview.hmr":
      return { generation: e.generation };
    case "spark":
      return { spark_id: e.id, change: e.change };
  }
}

/** A Message's text from `{body}`, trimmed; refuses empty and oversized ones. */
function messageText(input: unknown): string {
  const text = input && typeof input === "object" && "body" in input ? (input as { body: unknown }).body : undefined;
  if (typeof text !== "string" || !text.trim()) throw new HubError("invalid_message", "the Message needs some text");
  if (text.length > MAX_MESSAGE_CHARS) throw new HubError("invalid_message", `a Message holds at most ${MAX_MESSAGE_CHARS} characters`);
  return text.trim();
}

export interface Clock {
  now(): number;
}

const systemClock: Clock = { now: () => Date.now() };
const SUPPORTED_SCHEMAS = ["hermes.round/v1", "hermes.round/v2"];
/** Each submit route takes one schema (design-review spec: HTTP). */
const ROUND_SCHEMA = "hermes.round/v1";
const REVISION_SCHEMA = "hermes.round/v2";
/** R1–R3: every Revision has exactly this one page × state when `pages[]` is left out. */
const DEFAULT_SCOPES: readonly { page: string; state: string }[] = [{ page: "main", state: "default" }];

/** `changed` (and `targets` keys) may only name a page × state this Revision actually declares. */
function validateChanged(changed: unknown[] | undefined, scopesNow: readonly ScopeRef[]): void {
  if (!changed) return;
  const known = new Set(scopesNow.map((s) => `${s.page}/${s.state}`));
  const bad = (changed as ScopeRef[]).findIndex((c) => !known.has(`${c.page}/${c.state}`));
  if (bad !== -1) {
    throw new HubError("invalid_round", "changed names a page × state this Revision does not declare", {
      errors: [{ pointer: `/changed/${bad}`, message: "unknown page × state" }],
    });
  }
}

/** This Revision's page × state list, in viewer order (design-review spec: Pages, states and targets). */
function revisionScopes(doc: RevisionDoc): ScopeRef[] {
  if (!doc.pages?.length) return DEFAULT_SCOPES.slice();
  return doc.pages.flatMap((p) => p.states.map((s) => ({ page: p.id, state: s.id })));
}

/** `scale.min < scale.max`, and every `labels` key within the scale (design-review spec: Hub checks). */
function validateRubric(rubric: RevisionDoc["rubric"]): { pointer: string; message: string }[] {
  if (!rubric) return [];
  const errors: { pointer: string; message: string }[] = [];
  if (rubric.scale.min >= rubric.scale.max) errors.push({ pointer: "/rubric/scale", message: "min must be less than max" });
  for (const key of Object.keys(rubric.scale.labels ?? {})) {
    const n = Number(key);
    if (n < rubric.scale.min || n > rubric.scale.max) errors.push({ pointer: `/rubric/scale/labels/${key}`, message: "outside the scale" });
  }
  return errors;
}

/** A target, stripped of its `?query`/`#hash`, resolved against what `ingest` actually stored. */
function targetPath(target: string): string {
  return target.split(/[?#]/)[0]!;
}

/** A dev-server target's path on its origin (`/pricing?billing=annual`), resolved against the source URL. */
function devServerPath(source: string, target: string | null): string {
  const url = new URL(target ?? "", source);
  return url.pathname + url.search + url.hash;
}

/**
 * Every `target`/`targets` entry resolves to a stored file (`files` is null for a dev server, which
 * stores nothing), `targets` keys name a declared variant, and `recommended` names a declared variant
 * too (design-review spec: Hub checks beyond the schema).
 */
function validatePagesTargets(rev: RevisionDoc, files: StoredFile[] | null): { pointer: string; message: string }[] {
  const errors: { pointer: string; message: string }[] = [];
  const known = files && new Set(files.map((f) => f.path));
  const missing = (target: string) => known !== null && !known.has(targetPath(target));
  const variantIds = new Set((rev.variants ?? []).map((v) => v.id));
  for (const [pi, page] of (rev.pages ?? []).entries()) {
    for (const [si, state] of page.states.entries()) {
      const pointer = `/pages/${pi}/states/${si}`;
      if (state.target !== undefined && missing(state.target)) {
        errors.push({ pointer: `${pointer}/target`, message: `names a missing file: ${targetPath(state.target)}` });
      }
      for (const [variantId, target] of Object.entries(state.targets ?? {})) {
        if (!variantIds.has(variantId)) errors.push({ pointer: `${pointer}/targets/${variantId}`, message: "names an undeclared variant" });
        if (missing(target)) errors.push({ pointer: `${pointer}/targets/${variantId}`, message: `names a missing file: ${targetPath(target)}` });
      }
    }
  }
  if (rev.recommended !== undefined && !variantIds.has(rev.recommended)) {
    errors.push({ pointer: "/recommended", message: "names an undeclared variant" });
  }
  return errors;
}

/**
 * The Send's Pick, Rubric scores and per-scope Verdicts against this Revision's own document: Pick
 * and scores only make sense for what the Revision actually declared (design-review spec: Pick,
 * Rubric and scores).
 */
function validateSendAgainstDoc(doc: RevisionDoc, input: RevisionSendInput): { pointer: string; message: string }[] {
  const errors: { pointer: string; message: string }[] = [];
  const variantIds = new Set((doc.variants ?? []).map((v) => v.id));
  if (input.pick) {
    if (variantIds.size === 0) errors.push({ pointer: "/pick", message: "only valid on a Revision with variants" });
    else for (const id of "variant" in input.pick ? [input.pick.variant] : input.pick.mix) {
      if (!variantIds.has(id)) errors.push({ pointer: "/pick", message: `unknown variant: ${id}` });
    }
  }
  (input.variant_scores ?? []).forEach((vs, i) => {
    if (variantIds.size === 0) errors.push({ pointer: `/variant_scores/${i}`, message: "only valid on a Revision with variants" });
    else if (!variantIds.has(vs.variant)) errors.push({ pointer: `/variant_scores/${i}/variant`, message: "unknown variant" });
    validateScoreAgainstRubric(doc.rubric, vs, `/variant_scores/${i}`, errors);
  });
  const known = new Set(revisionScopes(doc).map((s) => `${s.page}/${s.state}`));
  (input.scopes ?? []).forEach((sd, i) => {
    if (!known.has(`${sd.page}/${sd.state}`)) errors.push({ pointer: `/scopes/${i}`, message: "unknown page × state" });
    (sd.scores ?? []).forEach((sc, j) => validateScoreAgainstRubric(doc.rubric, sc, `/scopes/${i}/scores/${j}`, errors));
  });
  return errors;
}

function validateScoreAgainstRubric(rubric: RevisionDoc["rubric"], score: { criterion: string; value: number }, pointer: string, errors: { pointer: string; message: string }[]): void {
  if (!rubric) {
    errors.push({ pointer, message: "this Revision has no rubric" });
    return;
  }
  if (!rubric.criteria.some((c) => c.id === score.criterion)) errors.push({ pointer: `${pointer}/criterion`, message: "unknown criterion" });
  else if (score.value < rubric.scale.min || score.value > rubric.scale.max) {
    errors.push({ pointer: `${pointer}/value`, message: `outside the scale ${rubric.scale.min}..${rubric.scale.max}` });
  }
}
const LOCAL_DEV_URL = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):/;
const ID_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
/** Re-check deadlines at least this often, so a far-off timer never overflows. */
const MAX_TIMER_MS = 60 * 60_000;
/** Outcomes the Human chose: the Round leaves the Feed at once. The others end in place. */
const LEAVES_FEED: Record<Outcome, boolean> = {
  answered: true,
  dismissed: true,
  redirected: true,
  expired: false,
  cancelled: false,
};
export type Liveness = "live" | "idle" | "gone";
/** Grace period between SIGTERM and SIGKILL, for both a timeout and a Cancel (delegation spec). */
const SIGKILL_GRACE_MS = 5000;

const BASE36 = "0123456789abcdefghijklmnopqrstuvwxyz";

/** `sp_` plus 12 lowercase base-36 characters (sparks spec), drawn without modulo bias. */
function newSparkId(): string {
  let id = "sp_";
  while (id.length < 15) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) {
      if (b < 252 && id.length < 15) id += BASE36[b % 36];
    }
  }
  return id;
}

function newId(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  let id = prefix;
  for (const b of bytes) id += ID_ALPHABET[b & 31];
  return id;
}

/** 128 random bits, base64url: a Revision's `/r/<token>/` (revision-contents spec §4). */
function newToken(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url");
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Each submit route takes one schema; another known version gets `unsupported_schema` naming the route's own. */
function routeSchema(doc: unknown, own: string): void {
  const schema = isObject(doc) ? doc.schema : undefined;
  if (typeof schema === "string" && /^hermes\.round\/v\d+$/.test(schema) && schema !== own) {
    const hint = own === REVISION_SCHEMA ? "plain Rounds go to POST /v1/rounds (hermes-hub ask)" : "Revisions go to POST /v1/revisions (hermes-hub review submit)";
    throw new HubError("unsupported_schema", `this route takes ${own}, not ${schema}; ${hint}`, { supported: [own] });
  }
}

/** A tracked, still-running Advisor process; at most one per Round (delegation spec). */
interface RunningAdvisor {
  run_id: string;
  proc: Bun.Subprocess<"pipe", "pipe", "pipe">;
  /** Set when Cancel or the Round ending asked this run to stop. */
  cancelled: boolean;
  /** Set when its own `timeout_seconds` fired first. */
  timedOut: boolean;
  timeoutTimer: ReturnType<typeof setTimeout>;
  killTimer?: ReturnType<typeof setTimeout>;
}

/** The Round engine: every door (HTTP, MCP, CLI) maps onto these operations. */
export class Engine {
  private readonly listeners = new Set<(e: HubEvent) => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Sessions with an open `wait`: always Live (agent-identity spec, rule 9). */
  private readonly waiting = new Map<string, number>();
  /** The one running Advisor process per Round, if any (delegation spec). */
  private readonly runningAdvisors = new Map<string, RunningAdvisor>();
  private configStatus: ConfigStatus = { path: null, loaded_at: null, error: null, restart_needed: false };
  private mesh: AgentMesh | null = null;
  private offMesh: (() => void) | undefined;

  constructor(
    private readonly db: Database,
    private readonly baseUrl: string,
    private readonly clock: Clock = systemClock,
    private config: HubConfig = DEFAULT_CONFIG,
    private readonly logger: Logger = noopLogger,
    /** Where Revision Contents live (revision-contents spec §3). */
    private readonly contents: string = contentsDir(),
  ) {}

  /** omp's agent mesh, for Running and Messages (agent-identity spec: Messages); without one, neither is offered. */
  setMesh(mesh: AgentMesh | null): void {
    this.offMesh?.();
    this.mesh = mesh;
    this.offMesh = mesh?.onChange(() => this.emit([{ type: "agents.changed" }]));
  }

  /** Records where `config.toml` was loaded from at start (shown read-only in Settings). */
  setConfigSource(path: string): void {
    this.configStatus = { path, loaded_at: this.now(), error: null, restart_needed: false };
  }

  /** Applies a hot-reloaded `config.toml` (the caller, `src/hub/run.ts`, keeps the bound port). */
  setConfig(config: HubConfig, restartNeeded = false): void {
    this.config = config;
    this.configStatus = {
      ...this.configStatus,
      loaded_at: this.now(),
      error: null,
      restart_needed: this.configStatus.restart_needed || restartNeeded,
    };
  }

  /** A reload failed: the previous config stays active and Settings shows the error. */
  configFailed(message: string): void {
    this.configStatus = { ...this.configStatus, error: message };
  }

  /** The loaded config and its status, for Settings → config.toml (read-only). */
  configInfo(): { status: ConfigStatus; config: HubConfig } {
    return { status: this.configStatus, config: this.config };
  }

  private get limits() {
    return this.config.limits;
  }

  private now(): string {
    return new Date(this.clock.now()).toISOString();
  }

  subscribe(listener: (e: HubEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(events: HubEvent[]): void {
    for (const event of events) {
      this.logger.log("info", event.type, logFieldsFor(event));
      for (const listener of this.listeners) listener(event);
    }
  }

  /** Fires overdue policies (after a restart, in deadline order), then keeps a timer on the next deadline. */
  start(): void {
    this.fireDue();
  }

  stop(): void {
    this.offMesh?.();
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  hubInfo() {
    const row = this.db.query<{ value: string }, []>("SELECT value FROM meta WHERE key = 'hub_id'").get();
    return { hub_id: row!.value, version: VERSION, schemas: SUPPORTED_SCHEMAS, limits: this.limits };
  }

  // ── Sessions ────────────────────────────────────────────────────────────

  /** `POST /v1/sessions`: idempotent on (kind, session key); latest label, cwd and git win. */
  upsertSession(body: unknown): { session_id: string; token: string; callsign: string } {
    if (!isSessionRequest(body)) {
      throw new HubError("invalid_round", "invalid session request", { errors: validationIssues(isSessionRequest.errors) });
    }
    const req: SessionRequest = body;
    const t = this.now();
    const json = (v: unknown) => (v == null ? null : JSON.stringify(v));
    const row = this.db
      .query<SessionRow, Record<string, string | null>>(
        `INSERT INTO sessions (id, token, kind, session_key, label, cwd, git, host, client_version, detection, signals, created_at, last_seen)
         VALUES ($id, $token, $kind, $session_key, $label, $cwd, $git, $host, $client_version, $detection, $signals, $t, $t)
         ON CONFLICT (kind, session_key) DO UPDATE SET
           label = excluded.label, cwd = excluded.cwd, git = excluded.git, host = excluded.host,
           client_version = excluded.client_version, detection = excluded.detection, signals = excluded.signals,
           last_seen = excluded.last_seen, forgotten_at = NULL
         RETURNING id, token, kind, session_key, label, cwd`,
      )
      .get({
        id: newId("s_"),
        token: `hhs_${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url")}`,
        kind: req.kind,
        session_key: req.session_key,
        label: req.label ?? null,
        cwd: req.cwd ?? null,
        git: json(req.git),
        host: req.host ?? null,
        client_version: req.client_version ?? null,
        detection: json(req.detection),
        signals: json(req.signals),
        t,
      })!;
    return { session_id: row.id, token: row.token, callsign: callsign(row) };
  }

  /** Resolves the `Hermes-Session` token and marks the session seen. */
  sessionFor(token: string | null): SessionRow {
    const row = token
      ? this.db
          .query<SessionRow, [string, string]>(
            "UPDATE sessions SET last_seen = ? WHERE token = ? RETURNING id, token, kind, session_key, label, cwd",
          )
          .get(this.now(), token)
      : null;
    if (!row) throw new HubError("unknown_session", "missing or unknown Hermes-Session token; call POST /v1/sessions");
    return row;
  }

  // ── Agent operations ────────────────────────────────────────────────────

  /**
   * submit: validate, apply idempotency and `supersedes`, check the flood cap, persist.
   * `bodyBytes` is the size of the submitted document as received.
   */
  submit(
    session: SessionRow,
    doc: unknown,
    bodyBytes: number,
  ): { round_id: string; url: string; status: "pending" | Outcome; replay: boolean } {
    if (bodyBytes > this.limits.round_bytes) {
      throw new HubError("too_large", `the Round is over ${this.limits.round_bytes} bytes`, { limit: this.limits.round_bytes, pointer: "" });
    }
    routeSchema(doc, ROUND_SCHEMA);
    const schemaErrors = validateRound(doc);
    if (schemaErrors.length) throw new HubError("invalid_round", "the Round does not match hermes.round/v1", { errors: schemaErrors });
    const round = doc as Round; // validated against the schema above
    const errors = hubChecks(round);
    if (errors.length) throw new HubError("invalid_round", "the Round failed the Hub's checks", { errors });
    const oversized = oversizedAttachment(round, this.limits);
    if (oversized !== undefined) {
      throw new HubError("too_large", `attachment ${oversized} is over ${this.limits.attachment_bytes} bytes`, {
        limit: this.limits.attachment_bytes,
        pointer: oversized,
      });
    }

    const bodyHash = new Bun.CryptoHasher("sha256").update(canonicalJson(round)).digest("hex");
    if (round.idempotency_key !== undefined) {
      const existing = this.db
        .query<RoundRow, [string, string]>("SELECT * FROM rounds WHERE session_id = ? AND idempotency_key = ?")
        .get(session.id, round.idempotency_key);
      if (existing) {
        if (existing.body_hash !== bodyHash) {
          throw new HubError("idempotency_conflict", "this idempotency_key was used with a different Round", {
            round_id: existing.id,
          });
        }
        return { round_id: existing.id, url: this.roundUrl(existing.id), status: existing.status, replay: true };
      }
    }

    const id = newId("r_");
    const events: HubEvent[] = [];
    this.db.transaction(() => {
      let position = this.clock.now();
      let draft: Draft | null = null;
      if (round.supersedes !== undefined) {
        const old = this.ownRound(session, round.supersedes);
        if (this.revisionRow(old.id)) {
          throw new HubError("invalid_round", "a plain Round cannot supersede a Revision", {
            errors: [{ pointer: "/supersedes", message: "names a Revision; change it with review submit --supersedes" }],
          });
        }
        if (old.status !== "pending") {
          throw new HubError("round_ended", `Round ${old.id} has already ended; collect its Answer`, {
            round_id: old.id,
            outcome: old.status,
          });
        }
        position = old.position;
        draft = carryDraft(JSON.parse(old.round), parseDraft(old.draft), round);
        events.push(this.end(old, "cancelled", { cancelled_by: "agent", superseded_by: id }));
      }
      this.checkFloodCap(session);
      const received_at = this.now();
      this.db
        .query(
          `INSERT INTO rounds (id, session_id, status, round, received_at, position, idempotency_key, body_hash, draft)
           VALUES (?, ?, 'pending', ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, session.id, JSON.stringify(round), received_at, position, round.idempotency_key ?? null, bodyHash, draft && JSON.stringify(draft));
      const insertDeadline = this.db.query("INSERT INTO question_deadlines (round_id, question_id, deadline) VALUES (?, ?, ?)");
      for (const q of round.questions) {
        const policy = effectivePolicy(round, q);
        if (policy.on_timeout === "wait") continue;
        insertDeadline.run(id, q.id, new Date(Date.parse(received_at) + policy.after_seconds * 1000).toISOString());
      }
      const view = this.view(id)!;
      events.push(round.supersedes === undefined ? { type: "round.created", view } : { type: "round.superseded", replaces: round.supersedes, view });
    })();
    this.emit(events);
    this.schedule();
    const rule = this.matchAutoAsk(session);
    if (rule) {
      try {
        this.askAdvisor(id, rule.advisor, rule.brief, "auto");
      } catch (err) {
        console.error(`hermes-hub hub: auto-ask rule for Advisor "${rule.advisor}" failed to start on Round ${id}:`, err);
      }
    }
    return { round_id: id, url: this.roundUrl(id), status: "pending", replay: false };
  }

  /**
   * submitRevision (`POST /v1/revisions`, design-review spec): validates a `hermes.round/v2`
   * document, copies its source into Contents, and stores the Revision as a Round whose design data
   * lives in `revisions`, beside a Design Review record. Revisions have no idempotency key.
   *
   * Three shapes, told apart by `rev.supersedes` / `rev.design_review_id`:
   *   - neither: starts a new Design Review (Revision 1);
   *   - `design_review_id`: Revision `n+1` of that Design Review, reopening it (`in_review`);
   *   - `supersedes`: replaces the sender's own pending Revision, keeping its Revision number.
   */
  async submitRevision(
    session: SessionRow,
    doc: unknown,
    bodyBytes: number,
  ): Promise<{ round_id: string; url: string; status: "pending"; design_review_id: string; revision: number; warnings: RevisionWarning[] }> {
    if (bodyBytes > this.limits.round_bytes) {
      throw new HubError("too_large", `the Revision is over ${this.limits.round_bytes} bytes`, { limit: this.limits.round_bytes, pointer: "" });
    }
    routeSchema(doc, REVISION_SCHEMA);
    // The schema only admits loopback http URLs; a remote or https one gets its own code (Hub check).
    const url = isObject(doc) && isObject(doc.source) ? doc.source.url : undefined;
    if (typeof url === "string" && !LOCAL_DEV_URL.test(url)) {
      const reason = url.startsWith("https:") ? "https" : "remote_url";
      throw new HubError("unsupported_source", `only local http dev servers are supported, not ${url}`, { pointer: "/source/url", reason });
    }
    const schemaErrors = validateRevision(doc);
    if (schemaErrors.length) throw new HubError("invalid_round", "the Revision does not match hermes.round/v2", { errors: schemaErrors });
    const rev = doc as RevisionDoc;
    const pagesErrors = validateRubric(rev.rubric);
    if (pagesErrors.length) throw new HubError("invalid_round", "the Revision failed the Hub's checks", { errors: pagesErrors });

    // A Dev-server source is never copied, only probed (revision-contents spec §1).
    const stored = "url" in rev.source ? await probeDevServer(rev.source.url) : ingest(rev.source, this.limits, this.contents);
    if (!rev.pages?.length) {
      // pages[] left out: the default page needs one definite render (design-review spec: "pages left out").
      if (stored.kind === "bundle" && !stored.files.some((f) => f.path === "index.html")) {
        throw new HubError("invalid_round", "the Revision failed the Hub's checks", { errors: [{ pointer: "/pages", message: "a bundle without index.html needs pages[]" }] });
      }
      if (stored.kind === "screenshots" && stored.files.length > 1) {
        throw new HubError("invalid_round", "the Revision failed the Hub's checks", { errors: [{ pointer: "/pages", message: "more than one screenshot needs pages[]" }] });
      }
    }
    const targetErrors = validatePagesTargets(rev, stored.kind === "dev_server" ? null : stored.files);
    if (targetErrors.length) throw new HubError("invalid_round", "the Revision failed the Hub's checks", { errors: targetErrors });
    const id = newId("r_");
    const { supersedes: _supersedes, ...docToStore } = rev; // the stored document never carries supersedes
    const warnings: RevisionWarning[] = stored.warnings;
    const events: HubEvent[] = [];
    let design_review_id!: string;
    let revisionN!: number;
    this.db.transaction(() => {
      const received_at = this.now();
      let title: string;
      let position = this.clock.now();
      let draft: Draft | null = null;

      if (rev.supersedes !== undefined) {
        const old = this.ownRound(session, rev.supersedes);
        const oldRev = this.revisionRow(old.id);
        if (!oldRev) {
          throw new HubError("invalid_round", "supersedes names a plain Round, not a Revision", {
            errors: [{ pointer: "/supersedes", message: "names a plain Round; a Revision can only supersede a Revision" }],
          });
        }
        if (old.status !== "pending") {
          throw new HubError("round_ended", `Round ${old.id} has already ended; collect its Answer`, { round_id: old.id, outcome: old.status });
        }
        if (rev.design_review_id !== undefined && rev.design_review_id !== oldRev.design_review_id) {
          throw new HubError("invalid_round", "design_review_id does not match the superseded Revision's Design Review", {
            errors: [{ pointer: "/design_review_id", message: "does not match the superseded Revision" }],
          });
        }
        const dr = this.designReviewRow(oldRev.design_review_id);
        design_review_id = dr.id;
        revisionN = oldRev.n;
        title = rev.review_title ?? dr.title;
        position = old.position;
        draft = parseDraft(old.draft); // the Round Draft carries over verbatim (design-review spec: Supersede)
        this.db.query("UPDATE design_reviews SET title = ?, updated_at = ? WHERE id = ?").run(title, received_at, dr.id);
        events.push(this.end(old, "cancelled", { cancelled_by: "agent", superseded_by: id }));
        this.checkFloodCap(session); // old ends first, so this supersede never costs a flood-cap slot
      } else if (rev.design_review_id !== undefined) {
        const dr = this.designReviewRow(rev.design_review_id);
        const pending = this.pendingRevisionOf(dr.id);
        if (pending) {
          throw new HubError("revision_pending", `a Revision of ${dr.id} is pending`, {
            round_id: pending.round_id,
            callsign: this.callsigns().get(pending.session_id) ?? pending.session_id,
          });
        }
        this.checkFloodCap(session);
        design_review_id = dr.id;
        revisionN = this.nextRevisionNumber(dr.id);
        title = rev.review_title ?? dr.title;
        this.db.query("UPDATE design_reviews SET status = 'in_review', title = ?, updated_at = ? WHERE id = ?").run(title, received_at, dr.id);
      } else {
        this.checkFloodCap(session);
        design_review_id = newId("dr_");
        revisionN = 1;
        title = rev.review_title!; // required on a first Revision by the schema
        this.db
          .query("INSERT INTO design_reviews (id, title, status, created_at, updated_at) VALUES (?, ?, 'in_review', ?, ?)")
          .run(design_review_id, title, received_at, received_at);
      }
      const carryErrors = this.validateCarry(design_review_id, rev.carry);
      if (carryErrors.length) throw new HubError("invalid_round", "the Revision failed the Hub's checks", { errors: carryErrors });
      const scopesNow = revisionScopes(rev);
      if (revisionN >= 2 && rev.changed === undefined) {
        throw new HubError("invalid_round", "changed is required from Revision 2 on", { errors: [{ pointer: "/changed", message: "required" }] });
      }
      validateChanged(rev.changed, scopesNow);

      const round: Round = { schema: ROUND_SCHEMA, title: `${title} · Rev ${revisionN}`, ...(rev.context ? { context: rev.context } : {}), questions: [] };
      this.db
        .query(`INSERT INTO rounds (id, session_id, status, round, received_at, position, draft) VALUES (?, ?, 'pending', ?, ?, ?, ?)`)
        .run(id, session.id, JSON.stringify(round), received_at, position, draft && JSON.stringify(draft));
      this.db
        .query(
          `INSERT INTO revisions (round_id, design_review_id, n, document, source_kind, source, token, warnings, total_bytes, file_count)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, design_review_id, revisionN, JSON.stringify(docToStore), stored.kind, stored.source, newToken(), JSON.stringify(warnings), stored.total_bytes, stored.files.length);
      const insertFile = this.db.query("INSERT INTO revision_files (round_id, path, sha256, bytes, content_type, width) VALUES (?, ?, ?, ?, ?, ?)");
      for (const f of stored.files) insertFile.run(id, f.path, f.sha256, f.bytes, f.content_type, f.width);
      events.push(
        rev.supersedes !== undefined
          ? { type: "round.superseded", replaces: rev.supersedes, view: this.view(id)! }
          : { type: "round.created", view: this.view(id)! },
      );
    })();
    this.logger.log("info", "revision.ingested", { round_id: id, source_kind: stored.kind, files: stored.files.length, bytes: stored.total_bytes });
    this.emit(events);
    return { round_id: id, url: this.roundUrl(id), status: "pending", design_review_id, revision: revisionN, warnings };
  }

  /**
   * A stored file of the Revision whose token is `token` (revision-contents spec §4), or null: an
   * unknown token or path, pruned Contents, or a Revision that is no longer its Design Review's latest
   * (a later Revision number, or a same-numbered one that superseded it).
   */
  revisionFile(token: string, path: string): { file: string; content_type: string; width: number | null } | null {
    const rev = this.db.query<RevisionRow & { rowid: number }, [string]>("SELECT *, rowid FROM revisions WHERE token = ?").get(token);
    if (!rev || rev.pruned_at !== null) return null;
    const newer = this.db
      .query<{ rowid: number }, [string, number]>("SELECT rowid FROM revisions WHERE design_review_id = ? AND rowid > ? LIMIT 1")
      .get(rev.design_review_id, rev.rowid);
    if (newer) return null;
    const lookup = path === "" || path.endsWith("/") ? `${path}index.html` : path;
    const file = this.db
      .query<{ sha256: string; content_type: string; width: number | null }, [string, string]>(
        "SELECT sha256, content_type, width FROM revision_files WHERE round_id = ? AND path = ?",
      )
      .get(rev.round_id, lookup);
    return file ? { file: contentPath(this.contents, file.sha256), content_type: file.content_type, width: file.width } : null;
  }

  /** `review show` / `GET /v1/design-reviews/:id` (design-review spec: the REVIEW document). */
  reviewOf(drId: string): Review {
    const dr = this.designReviewRow(drId);
    const latest = this.db.query<{ n: number }, [string]>("SELECT max(n) AS n FROM revisions WHERE design_review_id = ?").get(drId)!.n!;
    const pending = this.pendingRevisionOf(drId);
    const scopesNow = revisionScopes(this.latestRevisionDoc(drId));
    return {
      design_review_id: dr.id,
      title: dr.title,
      status: dr.status,
      latest_revision: latest,
      pending: pending
        ? { round_id: pending.round_id, revision: pending.n, callsign: this.callsigns().get(pending.session_id) ?? pending.session_id }
        : null,
      scopes: scopesNow.map((s) => {
        const row = this.scopeRow(drId, s.page, s.state);
        return { page: s.page, state: s.state, verdict: row?.verdict ?? null, verdict_revision: row?.verdict_revision ?? null };
      }),
      comments: this.commentDocs(drId, true),
    };
  }

  /**
   * `review close` / `POST /v1/design-reviews/:id/close` by an Agent on any door, or the viewer's
   * Close review by the Human (`POST /cc/design-reviews/:id/close`) (design-review spec: Close).
   */
  closeDesignReview(drId: string, by: "agent" | "human" = "agent"): Review {
    const dr = this.designReviewRow(drId);
    if (dr.status === "in_review") {
      const pending = this.pendingRevisionOf(drId)!; // invariant: in_review always has exactly one pending Revision
      this.humanEnd(this.pendingRow(pending.round_id), "cancelled", { cancelled_by: by }, undefined, false, undefined, true);
    } else if (dr.status === "open") {
      this.db.query("UPDATE design_reviews SET status = 'closed', updated_at = ? WHERE id = ?").run(this.now(), drId);
    } // approved, rejected, closed: no-op
    return this.reviewOf(drId);
  }

  /**
   * The Human's Delete on a Closed Design Review (`POST /cc/design-reviews/:id/delete`): its Revisions'
   * Rounds (Answered log entries included), Comments, threads, Verdicts and Drafts go, and Contents no
   * other Revision refers to are unlinked. Only Closed ones: an Agent may still be working on any other.
   */
  deleteDesignReview(drId: string): { deleted: string; bytes_unlinked: number } {
    const dr = this.designReviewRow(drId);
    if (dr.status !== "closed") throw new HubError("review_not_closed", "Close the Design Review before deleting it", { status: dr.status });
    const roundIds = this.db
      .query<{ round_id: string }, [string]>("SELECT round_id FROM revisions WHERE design_review_id = ?")
      .all(drId)
      .map((r) => r.round_id);
    this.db.transaction(() => {
      for (const table of ["comment_thread", "comments", "scopes"]) this.db.query(`DELETE FROM ${table} WHERE design_review_id = ?`).run(drId);
      for (const id of roundIds) {
        for (const table of ["revision_files", "question_deadlines", "advisor_runs", "log_fts"]) this.db.query(`DELETE FROM ${table} WHERE round_id = ?`).run(id);
      }
      this.db.query("DELETE FROM revisions WHERE design_review_id = ?").run(drId);
      for (const id of roundIds) this.db.query("DELETE FROM rounds WHERE id = ?").run(id);
      this.db.query("DELETE FROM design_reviews WHERE id = ?").run(drId);
    })();
    const bytes_unlinked = this.sweepContents();
    this.logger.log("info", "design_review.deleted", { design_review_id: drId, rounds: roundIds.length, bytes_unlinked });
    this.emit(roundIds.map((round_id) => ({ type: "round.removed", round_id })));
    return { deleted: drId, bytes_unlinked };
  }

  /** The viewer's one read (`GET /cc/design-reviews/:id`): the latest Revision, its renders, every thread, the Drafts and History. */
  reviewViewer(drId: string): ReviewViewerView {
    const dr = this.designReviewRow(drId);
    const rev = this.latestRevisionRow(drId);
    const doc: RevisionDoc = JSON.parse(rev.document);
    const pending = this.pendingRevisionOf(drId);
    const variants = doc.variants ?? [];
    const scopes: ViewerScope[] = this.scopeSummaries(drId, doc).map(({ declared, ...summary }) => ({
      ...summary,
      frames: !declared
        ? [this.defaultFrame(rev)]
        : declared.targets
          ? variants.filter((v) => declared.targets![v.id] !== undefined).map((v) => this.frame(rev, declared.targets![v.id]!, v.id))
          : [declared.target === undefined ? { variant: null, src: null, kind: "html", width: null } : this.frame(rev, declared.target, null)],
    }));
    const comments = this.commentDocs(drId, false);
    const known = new Set(scopes.map((s) => `${s.page}/${s.state}`));
    const removed = new Map<string, ScopeRef>();
    for (const c of comments) {
      const key = `${c.page}/${c.state}`;
      if (c.status === "open" && !known.has(key)) removed.set(key, { page: c.page, state: c.state });
    }
    return {
      design_review_id: dr.id,
      title: dr.title,
      status: dr.status,
      revision: {
        round_id: rev.round_id,
        n: rev.n,
        source: rev.source,
        source_kind: rev.source_kind,
        ...(doc.source_ref !== undefined ? { source_ref: doc.source_ref } : {}),
        ...(doc.context !== undefined ? { context: doc.context } : {}),
        variants,
        ...(doc.recommended !== undefined ? { recommended: doc.recommended } : {}),
        ...(doc.rubric !== undefined ? { rubric: doc.rubric } : {}),
        carry: pending ? (doc.carry ?? []) : [],
        warnings: JSON.parse(rev.warnings),
      },
      scopes,
      removed: [...removed.values()],
      comments,
      comment_drafts: JSON.parse(dr.comment_drafts),
      pending: pending ? this.view(pending.round_id) : null,
      history: this.reviewHistory(drId),
    };
  }

  /** `GET /cc/design-reviews`: every Design Review, most recent activity first (design-review-viewer spec: Routes). */
  reviewList(): ReviewListEntry[] {
    const callsigns = this.callsigns();
    const rows = this.db
      .query<DesignReviewRow & { activity_at: string }, []>(
        `SELECT dr.*, max(dr.updated_at, coalesce(max(r.received_at), ''), coalesce(max(r.decided_at), '')) AS activity_at
         FROM design_reviews dr JOIN revisions rv ON rv.design_review_id = dr.id JOIN rounds r ON r.id = rv.round_id
         GROUP BY dr.id ORDER BY activity_at DESC, dr.rowid DESC`,
      )
      .all();
    return rows.map((dr) => {
      const rev = this.latestRevisionRow(dr.id);
      const scopes = this.scopeSummaries(dr.id, JSON.parse(rev.document));
      const pending = this.pendingRevisionOf(dr.id);
      const drafts = new Map<string, Verdict>();
      if (pending) {
        for (const s of parseDraft(this.row(pending.round_id)!.draft)?.design?.scopes ?? []) {
          if (s.verdict !== undefined) drafts.set(`${s.page}/${s.state}`, s.verdict);
        }
      }
      return {
        design_review_id: dr.id,
        title: dr.title,
        status: dr.status,
        latest_revision: rev.n,
        ...pageCounts(scopes, drafts, pending !== null, rev.n),
        open_comments: this.openCommentCount(dr.id),
        drafts: draftCount(JSON.parse(dr.comment_drafts)),
        pending: pending ? { round_id: pending.round_id, callsign: callsigns.get(pending.session_id) ?? pending.session_id } : null,
        activity_at: dr.activity_at,
      };
    });
  }

  /** Every ended Revision, newest first: its Answer, its Carries and any Round Draft left unsent. */
  private reviewHistory(drId: string): HistoryEntry[] {
    return this.db
      .query<{ round_id: string; n: number; document: string; answer: string; draft: string | null }, [string]>(
        `SELECT rv.round_id, rv.n, rv.document, r.answer, r.draft FROM revisions rv JOIN rounds r ON r.id = rv.round_id
         WHERE rv.design_review_id = ? AND r.status != 'pending' AND r.answer IS NOT NULL ORDER BY rv.rowid DESC`,
      )
      .all(drId)
      .map((r) => {
        const answer: RevisionAnswer = JSON.parse(r.answer);
        const doc: RevisionDoc = JSON.parse(r.document);
        return {
          round_id: r.round_id,
          n: r.n,
          answer,
          carry: doc.carry ?? [],
          not_sent: answer.outcome === "answered" ? null : (parseDraft(r.draft)?.design ?? null),
        };
      });
  }

  /** A Revision's page × states with their persisted Verdicts, in `pages[]` order; `declared` is null without `pages[]`. */
  private scopeSummaries(drId: string, doc: RevisionDoc): (ScopeSummary & { declared: StateDoc | null })[] {
    const changed = new Set((doc.changed ?? []).map((c) => `${c.page}/${c.state}`));
    const pages: { id: string; label: string; states: { declared: StateDoc | null; id: string; label: string }[] }[] = doc.pages?.length
      ? doc.pages.map((p: PageDoc) => ({ id: p.id, label: p.label ?? p.id, states: p.states.map((s) => ({ declared: s, id: s.id, label: s.label ?? s.id })) }))
      : [{ id: DEFAULT_SCOPES[0]!.page, label: "Design", states: [{ declared: null, id: DEFAULT_SCOPES[0]!.state, label: "Default" }] }];
    return pages.flatMap((page) =>
      page.states.map((state) => {
        const row = this.scopeRow(drId, page.id, state.id);
        return {
          page: page.id,
          page_label: page.label,
          state: state.id,
          state_label: state.label,
          verdict: row?.verdict ?? null,
          verdict_revision: row?.verdict_revision ?? null,
          changed: changed.has(`${page.id}/${state.id}`),
          declared: state.declared,
        };
      }),
    );
  }

  /**
   * One target's render: its `/r/<token>/` URL (query and hash kept) while it serves, and whether it
   * is an image; on a dev server, its path there (the Preview proxy frames it).
   */
  private frame(rev: RevisionRow, target: string, variant: string | null): ViewerFrame {
    if (rev.source_kind === "dev_server") return { variant, src: devServerPath(rev.source, target), kind: "preview", width: null };
    const path = targetPath(target);
    const file = this.revisionFile(rev.token, path);
    return {
      variant,
      src: file ? `/r/${rev.token}/${path.split("/").map(encodeURIComponent).join("/")}${target.slice(path.length)}` : null,
      kind: file?.content_type.startsWith("image/") && !file.content_type.startsWith("image/svg") ? "image" : "html",
      width: file?.width ?? null,
    };
  }

  /** With `pages[]` left out: the dev server's URL, the one stored file, or a bundle's `index.html`. */
  private defaultFrame(rev: RevisionRow): ViewerFrame {
    if (rev.source_kind === "dev_server") return { variant: null, src: devServerPath(rev.source, null), kind: "preview", width: null };
    const entry = this.db
      .query<{ path: string }, [string]>("SELECT path FROM revision_files WHERE round_id = ? ORDER BY (path = 'index.html') DESC, rowid LIMIT 1")
      .get(rev.round_id);
    return entry ? this.frame(rev, entry.path, null) : { variant: null, src: null, kind: "html", width: null };
  }

  /**
   * Capture (`POST /cc/sparks`, sparks spec): a new Captured Spark. `projects` are the `projects.json`
   * roots a project must be one of; the caller reads the file fresh on each capture.
   */
  captureSpark(input: unknown, projects: readonly string[]): SparkView {
    if (!isObject(input)) throw new HubError("invalid_spark", "the body must be an object with a title", { field: "title" });
    const title = sparkTitle(input.title);
    const note = sparkNote(input.note === undefined ? "" : input.note);
    const project = sparkProject(input.project === undefined ? null : input.project, projects);

    const now = this.now();
    const row: SparkRow = { id: newSparkId(), title, note, project, status: "captured", captured_at: now, updated_at: now };
    this.db.transaction(() => {
      this.db
        .query("INSERT INTO sparks (id, title, note, project, status, captured_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(row.id, row.title, row.note, row.project, row.status, row.captured_at, row.updated_at);
      this.db.query("INSERT INTO sparks_fts (spark_id, title, note) VALUES (?, ?, ?)").run(row.id, row.title, row.note);
    })();
    this.emit([{ type: "spark", id: row.id, change: "captured" }]);
    return { ...row, handoffs: [] };
  }

  /**
   * Edit (`PATCH /cc/sparks/<id>`, sparks spec): any of title, note and project; the status stays.
   * Refused while Dropped. `projects` are the `projects.json` roots, checked only when the project changes,
   * so a root that left the file stays on the Spark.
   */
  editSpark(id: string, input: unknown, projects: readonly string[]): SparkView {
    const before = this.sparkRow(id);
    if (before.status === "dropped") throw new HubError("spark_dropped", "Restore the Spark before editing it", { id });
    if (!isObject(input)) throw new HubError("invalid_spark", "the body must be an object of title, note and project", { field: "title" });
    const title = "title" in input ? sparkTitle(input.title) : before.title;
    const note = "note" in input ? sparkNote(input.note) : before.note;
    const project = "project" in input && input.project !== before.project ? sparkProject(input.project, projects) : before.project;
    if (title === before.title && note === before.note && project === before.project) return this.spark(id);

    const now = this.now();
    this.db.transaction(() => {
      this.db.query("UPDATE sparks SET title = ?, note = ?, project = ?, updated_at = ? WHERE id = ?").run(title, note, project, now, id);
      this.db.query("UPDATE sparks_fts SET title = ?, note = ? WHERE spark_id = ?").run(title, note, id);
    })();
    this.emit([{ type: "spark", id, change: "edited" }]);
    return this.spark(id);
  }

  /**
   * `POST /cc/sparks/<id>/status` `{to}`: Drop (Captured or Handed off → Dropped), Set back to Captured
   * (Handed off → Captured) and Restore (Dropped → Captured). Every other move is `invalid_transition`;
   * a Handoff is the only way to Handed off. The Handoff history stays.
   */
  setSparkStatus(id: string, input: unknown): SparkView {
    const to = isObject(input) ? input.to : undefined;
    if (to !== "captured" && to !== "handed_off" && to !== "dropped") {
      throw new HubError("invalid_spark", "to must be captured or dropped", { field: "to" });
    }
    const { status } = this.sparkRow(id);
    if (!SPARK_MOVES[status].includes(to)) throw new HubError("invalid_transition", `a ${status} Spark can't move to ${to}`, { from: status, to });
    this.db.query("UPDATE sparks SET status = ?, updated_at = ? WHERE id = ?").run(to, this.now(), id);
    this.emit([{ type: "spark", id, change: "status" }]);
    return this.spark(id);
  }

  /**
   * `POST /cc/sparks/<id>/handoffs` `{form, agent?}` (sparks spec: Handoffs): records a Handoff with a snapshot of
   * the stored title, note and project; a Captured Spark becomes Handed off. Refused while Dropped (`spark_dropped`,
   * before the body is looked at, as an edit is).
   */
  handOffSpark(id: string, input: unknown): SparkHandoffResult {
    const row = this.sparkRow(id);
    if (row.status === "dropped") throw new HubError("spark_dropped", "Restore the Spark before handing it off", { id });
    const form = isObject(input) ? input.form : undefined;
    if (form !== "markdown" && form !== "agent_command") throw new HubError("invalid_spark", "form must be markdown or agent_command", { field: "form" });
    const agent = isObject(input) ? (input.agent ?? null) : null;
    if (form === "agent_command" ? !SPARK_AGENTS.includes(agent as SparkAgent) : agent !== null) {
      throw new HubError("invalid_spark", form === "agent_command" ? "agent must be claude, codex or omp" : "a markdown Handoff has no agent", { field: "agent" });
    }
    const handoff: SparkHandoff = { at: this.now(), form, agent: agent as SparkAgent | null, title: row.title, note: row.note, project: row.project };
    this.db.transaction(() => {
      this.db
        .query("INSERT INTO spark_handoffs (spark_id, at, form, agent, title, note, project) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(id, handoff.at, handoff.form, handoff.agent, handoff.title, handoff.note, handoff.project);
      if (row.status === "captured") this.db.query("UPDATE sparks SET status = 'handed_off', updated_at = ? WHERE id = ?").run(handoff.at, id);
    })();
    this.emit([{ type: "spark", id, change: "handoff" }]);
    return { handoff, markdown: sparkMarkdown(row), spark: this.spark(id) };
  }

  /** `POST /cc/sparks/<id>/delete`: only while Dropped; removes the Spark, its Handoff history and its search entry. */
  deleteSpark(id: string): { deleted: string } {
    if (this.sparkRow(id).status !== "dropped") throw new HubError("spark_not_dropped", "Drop the Spark before deleting it", { id });
    this.db.transaction(() => {
      this.db.query("DELETE FROM spark_handoffs WHERE spark_id = ?").run(id);
      this.db.query("DELETE FROM sparks_fts WHERE spark_id = ?").run(id);
      this.db.query("DELETE FROM sparks WHERE id = ?").run(id);
    })();
    this.emit([{ type: "spark", id, change: "deleted" }]);
    return { deleted: id };
  }

  private sparkRow(id: string): SparkRow {
    const row = this.db.query<SparkRow, [string]>("SELECT * FROM sparks WHERE id = ?").get(id);
    if (!row) throw new HubError("spark_not_found", `no Spark ${id} on this Hub`, { id });
    return row;
  }

  /**
   * `GET /cc/sparks`: the Sparks matching every filter, newest captured first, each with its last Handoff
   * (and its marked title and note excerpt on a search); the counts per status and the projects in use cover all Sparks.
   */
  sparkList(filter: SparkFilter = {}): SparkList {
    const statuses = filter.status ?? DEFAULT_SPARK_STATUSES;
    const clauses = [`s.status IN (${statuses.map(() => "?").join(", ") || "NULL"})`];
    const params: string[] = [...statuses];
    if (filter.project === null) clauses.push("s.project IS NULL");
    else if (filter.project !== undefined) {
      clauses.push("s.project = ?");
      params.push(filter.project);
    }
    const match = filter.q === undefined ? null : ftsWords(filter.q);
    if (match !== null) {
      clauses.push("sparks_fts MATCH ?");
      params.push(match);
    }
    type Row = SparkRow & { h_at: string | null; h_form: SparkHandoff["form"] | null; h_agent: SparkHandoff["agent"]; title_marked: string | null; snippet: string | null };
    const rows = this.db
      .query<Row, string[]>(
        `SELECT s.*, h.at AS h_at, h.form AS h_form, h.agent AS h_agent,
                ${match !== null ? "highlight(sparks_fts, 1, '<mark>', '</mark>') AS title_marked, snippet(sparks_fts, 2, '<mark>', '</mark>', '…', 16) AS snippet" : "NULL AS title_marked, NULL AS snippet"}
         FROM sparks s
         ${match !== null ? "JOIN sparks_fts ON sparks_fts.spark_id = s.id" : ""}
         LEFT JOIN spark_handoffs h ON h.id = (SELECT max(id) FROM spark_handoffs WHERE spark_id = s.id)
         WHERE ${clauses.join(" AND ")}
         ORDER BY s.captured_at DESC, s.rowid DESC`,
      )
      .all(...params);
    const sparks = rows.map(({ h_at, h_form, h_agent, title_marked, snippet, ...spark }) => {
      const entry: SparkListEntry = { ...spark, last_handoff: h_at !== null && h_form !== null ? { at: h_at, form: h_form, agent: h_agent } : null };
      if (title_marked !== null) entry.title_marked = title_marked;
      if (snippet !== null && snippet.includes("<mark>")) entry.snippet = snippet;
      return entry;
    });
    const counts: Record<SparkStatus, number> = { captured: 0, handed_off: 0, dropped: 0 };
    for (const { status, n } of this.db.query<{ status: SparkStatus; n: number }, []>("SELECT status, count(*) AS n FROM sparks GROUP BY status").all()) counts[status] = n;
    const projects = this.db
      .query<{ project: string | null }, []>("SELECT DISTINCT project FROM sparks ORDER BY project IS NULL, project")
      .all()
      .map((r) => r.project);
    return { sparks, counts, projects };
  }

  /** `GET /cc/sparks/<id>`: the Spark with its Handoffs, oldest first. */
  spark(id: string): SparkView {
    const row = this.sparkRow(id);
    const handoffs = this.db
      .query<SparkHandoff, [string]>("SELECT at, form, agent, title, note, project FROM spark_handoffs WHERE spark_id = ? ORDER BY id")
      .all(id);
    return { ...row, handoffs };
  }

  /**
   * `POST /cc/previews` (revision-contents spec §7): the dev server behind a Revision and the page to
   * open there. Only a Design Review's latest Revision renders, and only at a path its frames name.
   */
  previewTarget(roundId: string, to?: string): { upstream: string; to: string } {
    const rev = this.revisionRow(roundId);
    if (!rev || rev.source_kind !== "dev_server") throw new HubError("not_found", `${roundId} is not a dev-server Revision`);
    if (this.latestRevisionRow(rev.design_review_id).round_id !== rev.round_id) {
      throw new HubError("not_found", `${roundId} is not its Design Review's latest Revision; only that one renders`);
    }
    const doc: RevisionDoc = JSON.parse(rev.document);
    const paths = this.scopeSummaries(rev.design_review_id, doc).flatMap(({ declared }) =>
      !declared ? [this.defaultFrame(rev)] : declared.targets ? Object.values(declared.targets).map((t) => this.frame(rev, t, null)) : declared.target !== undefined ? [this.frame(rev, declared.target, null)] : [],
    );
    const path = to ?? paths[0]?.src ?? devServerPath(rev.source, null);
    if (!paths.some((p) => p.src === path)) throw new HubError("not_found", `the Revision has no page at ${path}`);
    return { upstream: new URL(rev.source).origin, to: path };
  }

  /** The dev-server origins some Design Review's latest Revision uses: the Preview ports to keep open. */
  previewOrigins(): Set<string> {
    const rows = this.db
      .query<{ source: string }, []>(
        `SELECT source FROM revisions rv WHERE source_kind = 'dev_server'
         AND rowid = (SELECT max(rowid) FROM revisions WHERE design_review_id = rv.design_review_id)`,
      )
      .all();
    return new Set(rows.map((r) => new URL(r.source).origin));
  }

  /** The Preview proxy saw a dev server's HMR generation move; the Command Center stamps feedback with it. */
  previewChanged(upstream: string, generation: number): void {
    this.emit([{ type: "preview.hmr", upstream, generation }]);
  }

  private latestRevisionRow(drId: string): RevisionRow {
    return this.db.query<RevisionRow, [string]>("SELECT * FROM revisions WHERE design_review_id = ? ORDER BY rowid DESC LIMIT 1").get(drId)!;
  }

  private openCommentCount(drId: string): number {
    return this.db.query<{ n: number }, [string]>("SELECT count(*) AS n FROM comments WHERE design_review_id = ? AND status = 'open'").get(drId)!.n;
  }

  private designReviewRow(id: string): DesignReviewRow {
    const row = this.db.query<DesignReviewRow, [string]>("SELECT * FROM design_reviews WHERE id = ?").get(id);
    if (!row) throw new HubError("not_found", `no Design Review ${id}`);
    return row;
  }

  /** The Design Review's one pending Revision, if any (design-review spec: "one pending Revision"). */
  private pendingRevisionOf(drId: string): { round_id: string; n: number; session_id: string } | null {
    return this.db
      .query<{ round_id: string; n: number; session_id: string }, [string]>(
        `SELECT rv.round_id, rv.n, r.session_id FROM revisions rv JOIN rounds r ON r.id = rv.round_id WHERE rv.design_review_id = ? AND r.status = 'pending'`,
      )
      .get(drId);
  }

  private nextRevisionNumber(drId: string): number {
    return (this.db.query<{ m: number | null }, [string]>("SELECT max(n) AS m FROM revisions WHERE design_review_id = ?").get(drId)!.m ?? 0) + 1;
  }

  /** The latest Revision's own document (design-review spec: `review show`'s `scopes` are the latest Revision's). */
  private latestRevisionDoc(drId: string): RevisionDoc {
    return JSON.parse(this.db.query<{ document: string }, [string]>("SELECT document FROM revisions WHERE design_review_id = ? ORDER BY rowid DESC LIMIT 1").get(drId)!.document);
  }

  /** An unknown id, an id already closed, or the same id twice (design-review spec: Hub checks beyond the schema). */
  private validateCarry(drId: string, carry: { comment: string }[] | undefined): { pointer: string; message: string }[] {
    if (!carry?.length) return [];
    const errors: { pointer: string; message: string }[] = [];
    const seen = new Set<string>();
    carry.forEach((c, i) => {
      if (seen.has(c.comment)) {
        errors.push({ pointer: `/carry/${i}/comment`, message: "the same Comment twice" });
        return;
      }
      seen.add(c.comment);
      const row = this.db.query<{ status: string }, [string, string]>("SELECT status FROM comments WHERE design_review_id = ? AND id = ?").get(drId, c.comment);
      if (!row) errors.push({ pointer: `/carry/${i}/comment`, message: "unknown Comment" });
      else if (row.status !== "open") errors.push({ pointer: `/carry/${i}/comment`, message: "already closed" });
    });
    return errors;
  }

  private scopeRow(drId: string, page: string, state: string): { verdict: Verdict; verdict_revision: number | null } | null {
    return this.db
      .query<{ verdict: Verdict; verdict_revision: number | null }, [string, string, string]>(
        "SELECT verdict, verdict_revision FROM scopes WHERE design_review_id = ? AND page = ? AND state = ?",
      )
      .get(drId, page, state);
  }

  private upsertScope(drId: string, page: string, state: string, verdict: Verdict, verdict_revision: number | null): void {
    this.db
      .query(
        `INSERT INTO scopes (design_review_id, page, state, verdict, verdict_revision) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (design_review_id, page, state) DO UPDATE SET verdict = excluded.verdict, verdict_revision = excluded.verdict_revision`,
      )
      .run(drId, page, state, verdict, verdict_revision);
  }

  private nextCommentId(drId: string): string {
    const n = this.db.query<{ n: number }, [string]>("SELECT count(*) AS n FROM comments WHERE design_review_id = ?").get(drId)!.n;
    return `c${n + 1}`;
  }

  private commentThread(drId: string, id: string): ThreadEntryDoc[] {
    return this.db
      .query<ThreadEntryDoc, [string, string]>("SELECT by, revision, action, text FROM comment_thread WHERE design_review_id = ? AND comment_id = ? ORDER BY rowid")
      .all(drId, id);
  }

  private appendThread(drId: string, id: string, entry: ThreadEntryDoc): void {
    this.db
      .query("INSERT INTO comment_thread (design_review_id, comment_id, by, revision, action, text) VALUES (?, ?, ?, ?, ?, ?)")
      .run(drId, id, entry.by, entry.revision, entry.action, entry.text);
  }

  private toCommentDoc(
    row: { id: string; page: string; state: string; variant: string | null; status: CommentDoc["status"]; created_revision: number; viewport: CommentDoc["viewport"]; theme: CommentDoc["theme"]; hmr_generation: number | null },
    change: CommentDoc["change"],
    thread: ThreadEntryDoc[],
  ): CommentDoc {
    return {
      id: row.id,
      status: row.status,
      change,
      page: row.page,
      state: row.state,
      variant: row.variant,
      text: thread[0]!.text,
      created_revision: row.created_revision,
      viewport: row.viewport,
      theme: row.theme,
      ...(row.hmr_generation !== null ? { hmr_generation: row.hmr_generation } : {}),
      thread,
    };
  }

  /** Comments in the Answer/REVIEW shape, `change: null`: only open ones (`review show`, "design"), or all with their threads (the viewer). */
  private commentDocs(drId: string, openOnly: boolean): CommentDoc[] {
    const rows = this.db
      .query<
        { id: string; page: string; state: string; variant: string | null; status: CommentDoc["status"]; created_revision: number; viewport: CommentDoc["viewport"]; theme: CommentDoc["theme"]; hmr_generation: number | null },
        [string]
      >(`SELECT id, page, state, variant, status, created_revision, viewport, theme, hmr_generation FROM comments WHERE design_review_id = ?${openOnly ? " AND status = 'open'" : ""} ORDER BY rowid`)
      .all(drId);
    return rows.map((r) => this.toCommentDoc(r, null, this.commentThread(drId, r.id)));
  }

  /**
   * Applies the Agent's `carry[]` (this Revision's document) and then the Human's drafted new
   * Comments, resolves, reopens and withdrawals, in that order: a Human Reopen in the Draft wins
   * over a Carry proposed this same Send (design-review spec: Carry). Call inside the Send
   * transaction; clears the Design Review's `comment_drafts`.
   */
  private applyCommentsOnSend(drId: string, revisionN: number, doc: RevisionDoc): void {
    for (const c of doc.carry ?? []) {
      if (c.disposition === "reply") {
        this.appendThread(drId, c.comment, { by: "agent", revision: revisionN, action: "reply", text: c.note });
        continue;
      }
      this.db.query("UPDATE comments SET status = ? WHERE design_review_id = ? AND id = ?").run(c.disposition, drId, c.comment);
      this.appendThread(drId, c.comment, { by: "agent", revision: revisionN, action: c.disposition, text: c.note });
    }

    const dr = this.designReviewRow(drId);
    const drafts: CommentDraftsDoc = JSON.parse(dr.comment_drafts);
    for (const id of drafts.resolve) {
      this.db.query("UPDATE comments SET status = 'resolved' WHERE design_review_id = ? AND id = ? AND status = 'open'").run(drId, id);
      this.appendThread(drId, id, { by: "human", revision: revisionN, action: "resolved", text: "" });
    }
    for (const { comment, reason } of drafts.reopen) {
      this.db.query("UPDATE comments SET status = 'open' WHERE design_review_id = ? AND id = ?").run(drId, comment);
      this.appendThread(drId, comment, { by: "human", revision: revisionN, action: "reopened", text: reason });
    }
    for (const id of drafts.withdraw) {
      this.db.query("UPDATE comments SET status = 'withdrawn' WHERE design_review_id = ? AND id = ?").run(drId, id);
      this.appendThread(drId, id, { by: "human", revision: revisionN, action: "withdrawn", text: "" });
    }
    for (const n of drafts.new) {
      const id = this.nextCommentId(drId);
      this.db
        .query(
          `INSERT INTO comments (id, design_review_id, page, state, variant, text, status, created_revision, viewport, theme, hmr_generation)
           VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`,
        )
        .run(id, drId, n.page, n.state, n.variant ?? null, n.text, revisionN, n.viewport, n.theme, n.hmr_generation ?? null);
      this.appendThread(drId, id, { by: "human", revision: revisionN, action: "comment", text: n.text });
    }
    this.db
      .query("UPDATE design_reviews SET comment_drafts = ? WHERE id = ?")
      .run(JSON.stringify({ new: [], resolve: [], reopen: [], withdraw: [] }), drId);
  }

  /**
   * This Send's `design.comments` (design-review spec, "The design value"): every open Comment, plus
   * every Comment the Human changed this Send (new, reopened, resolved, withdrawn). Comments the
   * Agent closed and the Human did not reopen are left out.
   */
  private answerComments(drId: string, revisionN: number): CommentDoc[] {
    const rows = this.db
      .query<
        { id: string; page: string; state: string; variant: string | null; status: CommentDoc["status"]; created_revision: number; viewport: CommentDoc["viewport"]; theme: CommentDoc["theme"]; hmr_generation: number | null },
        [string]
      >("SELECT id, page, state, variant, status, created_revision, viewport, theme, hmr_generation FROM comments WHERE design_review_id = ? ORDER BY rowid")
      .all(drId);
    const out: CommentDoc[] = [];
    for (const r of rows) {
      const thread = this.commentThread(drId, r.id);
      const last = thread.at(-1)!;
      const changedThisSend = last.by === "human" && last.revision === revisionN && (last.action === "reopened" || last.action === "resolved" || last.action === "withdrawn");
      const change: CommentDoc["change"] = r.created_revision === revisionN ? "new" : changedThisSend ? (last.action as CommentDoc["change"]) : null;
      if (r.status !== "open" && change === null) continue; // the Agent already knows about a closed Comment it didn't just reopen
      out.push(this.toCommentDoc(r, change, thread));
    }
    return out;
  }

  /** At most `pending_per_session` pending Rounds (Revisions included) per session (round-lifecycle spec, rule 11). */
  private checkFloodCap(session: SessionRow): void {
    const pending = this.db
      .query<{ n: number; oldest: string | null }, [string]>(
        `SELECT count(*) AS n, (SELECT id FROM rounds WHERE session_id = ?1 AND status = 'pending' ORDER BY received_at, rowid LIMIT 1) AS oldest
         FROM rounds WHERE session_id = ?1 AND status = 'pending'`,
      )
      .get(session.id)!;
    if (pending.n >= this.limits.pending_per_session) {
      throw new HubError("flood_cap", `this session already has ${pending.n} pending Rounds`, {
        limit: this.limits.pending_per_session,
        oldest_round_id: pending.oldest,
      });
    }
  }

  /** get: pending status with the next deadline, or the Answer once ended. The first Answer returned marks delivery. */
  get(session: SessionRow, id: string): AnyAnswer | PendingStatus {
    const row = this.ownRound(session, id);
    if (row.status === "pending") return { status: "pending", next_deadline: this.nextDeadline(id) };
    return this.deliver(row);
  }

  /** wait: like get, but holds until the Round ends or `seconds` pass. */
  wait(session: SessionRow, id: string, seconds: number, signal?: AbortSignal): Promise<AnyAnswer | PendingStatus> {
    const first = this.get(session, id);
    if (!("status" in first)) return Promise.resolve(first);
    this.waiting.set(session.id, (this.waiting.get(session.id) ?? 0) + 1);
    const { promise, resolve } = Promise.withResolvers<AnyAnswer | PendingStatus>();
    const finish = () => {
      clearTimeout(timer);
      off();
      signal?.removeEventListener("abort", finish);
      const left = (this.waiting.get(session.id) ?? 1) - 1;
      if (left <= 0) this.waiting.delete(session.id);
      else this.waiting.set(session.id, left);
      resolve(this.get(session, id));
    };
    const timer = setTimeout(finish, seconds * 1000);
    const off = this.subscribe((e) => {
      if (e.type === "round.ended" && e.round_id === id) finish();
    });
    signal?.addEventListener("abort", finish);
    return promise;
  }

  /** cancel: the Agent cancels its own pending Round. */
  cancel(session: SessionRow, id: string): AnyAnswer {
    const row = this.ownRound(session, id);
    if (row.status !== "pending") {
      throw new HubError("round_ended", `Round ${id} has already ended`, { round_id: id, outcome: row.status });
    }
    const event = this.db.transaction(() => this.end(row, "cancelled", { cancelled_by: "agent" }))();
    this.emit([event]);
    this.schedule();
    return this.deliver(this.row(id)!);
  }

  /** inbox: the session's ended, undelivered Answers, oldest first. Returning them marks delivery. */
  inbox(session: SessionRow, limit: number): AnyAnswer[] {
    return this.db
      .query<RoundRow, [string, number]>(
        `SELECT * FROM rounds WHERE session_id = ? AND status <> 'pending' AND delivered_at IS NULL
         ORDER BY decided_at, rowid LIMIT ?`,
      )
      .all(session.id, limit)
      .map((row) => this.deliver(row));
  }

  /**
   * events: the caller's Round endings after `cursor`, oldest first, marking delivery the same way
   * `inbox` does. `cursor` is a Round's SQLite `rowid`, which is already monotonic in insertion order
   * and never reused, so no dedicated sequence column is needed. `null` means "nothing yet": a fresh
   * connection listens for new endings only, rather than replaying the session's whole history.
   */
  eventsSince(session: SessionRow, cursor: number | null): { id: number; answer: AnyAnswer }[] {
    if (cursor === null) return [];
    return this.db
      .query<RoundRow & { rowid: number }, [string, number]>(
        `SELECT rowid, * FROM rounds WHERE session_id = ? AND status <> 'pending' AND rowid > ?
         ORDER BY rowid`,
      )
      .all(session.id, cursor)
      .map((row) => ({ id: row.rowid, answer: this.deliver(row) }));
  }

  /** The event cursor (SQLite `rowid`) of an ended Round, for the events stream's live `id:` line. */
  eventCursor(id: string): number {
    return this.db.query<{ rowid: number }, [string]>("SELECT rowid FROM rounds WHERE id = ?").get(id)!.rowid;
  }

  // ── Command Center (the Human) ──────────────────────────────────────────

  /** The Feed: Pending Rounds and Rounds ended in place, in queue order. */
  feed(): FeedRoundView[] {
    const callsigns = this.callsigns();
    return this.db
      .query<{ id: string }, []>(
        "SELECT id FROM rounds WHERE status = 'pending' OR feed_removed_at IS NULL ORDER BY position, rowid",
      )
      .all()
      .map((r) => this.view(r.id, callsigns)!);
  }

  /** One Round at `/rounds/<id>`, whatever its status (command-center spec: Round detail). */
  roundDetail(id: string): RoundDetail {
    const row = this.row(id);
    if (!row) throw new HubError("not_found", `no Round ${id}`);
    return {
      view: this.view(id)!,
      decided_at: row.decided_at,
      delivered_at: row.delivered_at,
      in_feed: row.status === "pending" || row.feed_removed_at === null,
    };
  }

  // ── Live settings (hub-operations spec: stored in the database) ─────────

  settings(): HubSettings {
    const row = this.db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get("command_center");
    if (!row) return DEFAULT_SETTINGS;
    // Fill in defaults for settings added after this row was written.
    const merged = mergeSettings(DEFAULT_SETTINGS, JSON.parse(row.value));
    return typeof merged === "string" ? DEFAULT_SETTINGS : merged;
  }

  updateSettings(patch: unknown): HubSettings {
    const next = mergeSettings(this.settings(), patch);
    if (typeof next === "string") throw new HubError("invalid_settings", next);
    this.db
      .query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
      .run("command_center", JSON.stringify(next));
    this.emit([{ type: "settings.changed", settings: next }]);
    return next;
  }

  /** The Agent roster: every session that has contacted the Hub and not been Forgotten. */
  roster(): AgentView[] {
    const rows = this.db
      .query<
        SessionRow & { last_seen: string; detection: string | null; signals: string | null; git: string | null; host: string | null },
        []
      >("SELECT * FROM sessions WHERE forgotten_at IS NULL ORDER BY last_seen DESC")
      .all();
    const pending = new Map(
      this.db
        .query<{ session_id: string; n: number }, []>(
          "SELECT session_id, count(*) AS n FROM rounds WHERE status = 'pending' GROUP BY session_id",
        )
        .all()
        .map((p) => [p.session_id, p.n]),
    );
    const nowMs = this.clock.now();
    const withLiveness = rows.map((r) => ({ ...r, liveness: this.liveness(r.last_seen, r.id, nowMs) }));
    const callsigns = resolveCallsigns(withLiveness);
    return withLiveness.map((r) => ({
      id: r.id,
      kind: r.kind,
      session_key: r.session_key,
      label: r.label,
      cwd: r.cwd,
      callsign: callsigns.get(r.id)!,
      liveness: r.liveness,
      last_seen: r.last_seen,
      pending_count: pending.get(r.id) ?? 0,
      resume: RESUME[r.kind]?.(r.session_key) ?? null,
      detection: r.detection && JSON.parse(r.detection),
      signals: r.signals && JSON.parse(r.signals),
      project: project(r),
      git: r.git && JSON.parse(r.git),
      host: r.host,
      omp: this.running(r.session_key),
    }));
  }

  private running(sessionKey: string): AgentView["omp"] {
    const peer = this.mesh?.peerFor(sessionKey);
    return peer ? { pid: peer.pid, status: peer.status, title: peer.title } : null;
  }

  private rosterSession(sessionId: string): { session_key: string; kind: string } {
    const row = this.db
      .query<{ session_key: string; kind: string }, [string]>("SELECT session_key, kind FROM sessions WHERE id = ? AND forgotten_at IS NULL")
      .get(sessionId);
    if (!row) throw new HubError("not_found", `no session ${sessionId}`);
    return row;
  }

  private async meshFor(): Promise<AgentMesh> {
    if (!this.mesh) throw new HubError("mesh_unavailable", "omp's agent mesh is not available to this Hub");
    const state = await this.mesh.connect();
    if (state.state !== "connected") throw new HubError("mesh_unavailable", `omp's agent mesh is not available: ${state.reason}`);
    return this.mesh;
  }

  private notRunning(row: { session_key: string; kind: string }): HubError {
    const resume = RESUME[row.kind]?.(row.session_key) ?? null;
    return new HubError("agent_not_running", resume ? `no running omp holds this session; resume it with ${resume}` : "no running omp holds this session", {
      resume,
    });
  }

  /** Connect (agent-identity spec: Messages): checks now whether a running omp holds the session. */
  async connectAgent(sessionId: string): Promise<NonNullable<AgentView["omp"]>> {
    const row = this.rosterSession(sessionId);
    await this.meshFor();
    const running = this.running(row.session_key);
    if (!running) throw this.notRunning(row);
    return running;
  }

  /** Sends the Human's Message into the running omp session's conversation; it is not a Round and is not kept. */
  async messageAgent(sessionId: string, input: unknown): Promise<MessageResult> {
    const text = messageText(input);
    const row = this.rosterSession(sessionId);
    const mesh = await this.meshFor();
    const peer = mesh.peerFor(row.session_key);
    if (!peer) throw this.notRunning(row);
    return this.sendMessage(mesh, peer.pid, text, { session_id: sessionId });
  }

  /** Detect: the running omp instances whose session is not on the roster, connecting to the mesh now if needed. */
  async detectOmp(): Promise<OmpDetection> {
    if (!this.mesh) return { state: "unavailable", reason: "omp's agent mesh is not available to this Hub", peers: [] };
    const state = await this.mesh.connect();
    if (state.state !== "connected") return { state: state.state, reason: state.reason, peers: [] };
    const onRoster = new Set(
      this.db
        .query<{ session_key: string }, []>("SELECT session_key FROM sessions WHERE forgotten_at IS NULL")
        .all()
        .map((r) => r.session_key),
    );
    const peers = this.mesh
      .list()
      .filter((p) => !onRoster.has(p.sessionId))
      .sort((a, b) => (a.project ?? a.cwd ?? "").localeCompare(b.project ?? b.cwd ?? "") || a.pid - b.pid)
      .map((p) => ({ pid: p.pid, session_id: p.sessionId, cwd: p.cwd, project: p.project, title: p.title }));
    return { state: "connected", reason: null, peers };
  }

  /** A Message to a Detected omp, by its pid. */
  async messageOmp(pid: number, input: unknown): Promise<MessageResult> {
    const text = messageText(input);
    const mesh = await this.meshFor();
    if (!mesh.list().some((p) => p.pid === pid)) throw new HubError("agent_not_running", `no running omp has pid ${pid}`, { resume: null });
    return this.sendMessage(mesh, pid, text, {});
  }

  private async sendMessage(mesh: AgentMesh, pid: number, text: string, fields: { session_id?: string }): Promise<MessageResult> {
    const receipt = await mesh.send(pid, `${MESSAGE_PREFIX}\n\n${text}`);
    this.logger.log("info", "agent.message", { ...fields, pid, outcome: receipt.outcome });
    if (receipt.outcome === "failed") throw new HubError("message_not_delivered", receipt.error ?? "omp did not take the Message");
    return { outcome: receipt.outcome, pid };
  }

  /** Forget: cancels the Agent's pending Rounds and hides it from the roster until it next contacts the Hub. */
  forget(sessionId: string): void {
    const events: HubEvent[] = [];
    this.db.transaction(() => {
      const pending = this.db
        .query<RoundRow, [string]>("SELECT * FROM rounds WHERE session_id = ? AND status = 'pending'")
        .all(sessionId);
      for (const row of pending) events.push(this.end(row, "cancelled", { cancelled_by: "human" }));
      const found = this.db.query("UPDATE sessions SET forgotten_at = ? WHERE id = ?").run(this.now(), sessionId);
      if (found.changes === 0) throw new HubError("not_found", `no session ${sessionId}`);
    })();
    this.emit([...events, { type: "session.forgotten", session_id: sessionId }]);
    this.schedule();
  }

  saveDraft(id: string, draft: unknown): void {
    if (!isDraft(draft)) throw new HubError("invalid_answer", "malformed Draft", { errors: validationIssues(isDraft.errors) });
    this.pendingRow(id);
    this.db.query("UPDATE rounds SET draft = ? WHERE id = ?").run(JSON.stringify(draft), id);
    this.emit([{ type: "draft.saved", round_id: id, draft }]);
  }

  /** The Human's unsent new Comments, Reopens and Withdrawals, on the Design Review (design-review spec: Drafts). */
  saveCommentDrafts(drId: string, draft: unknown): void {
    if (!isCommentDrafts(draft)) throw new HubError("invalid_answer", "malformed comment Drafts", { errors: validationIssues(isCommentDrafts.errors) });
    this.designReviewRow(drId); // throws not_found
    this.db.query("UPDATE design_reviews SET comment_drafts = ? WHERE id = ?").run(JSON.stringify(draft), drId);
  }

  /** Whether this Round is a Revision of a Design Review (the Command Center's Send differs). */
  isRevision(id: string): boolean {
    return this.revisionRow(id) !== null;
  }

  /** Send: every required open Question needs a value; Locked values stay. Immediate and immutable. */
  send(id: string, input: unknown): Answer {
    if (this.revisionRow(id)) throw new HubError("invalid_answer", `Round ${id} is a Revision: send its Verdict instead`);
    if (!isSendInput(input)) {
      throw new HubError("invalid_answer", "malformed send request", { errors: validationIssues(isSendInput.errors) });
    }
    const row = this.pendingRow(id);
    const round: Round = JSON.parse(row.round);
    const locks: Locks = JSON.parse(row.locks);
    const suggestion: Suggestion | null = row.suggestion ? JSON.parse(row.suggestion) : null;
    const known = new Set(round.questions.map((q) => q.id));
    const errors = Object.keys(input.questions)
      .filter((qid) => !known.has(qid))
      .map((qid) => ({ pointer: `/questions/${qid}`, message: "unknown Question" }));
    const human: Record<string, { value: QuestionValue; note?: string; suggested_by?: string }> = {};
    for (const q of round.questions) {
      if (locks[q.id]) continue;
      const given = input.questions[q.id];
      const value = parseHumanValue(q, given?.value);
      if (typeof value === "string") {
        errors.push({ pointer: `/questions/${q.id}/value`, message: value });
        continue;
      }
      if (value === null && q.required !== false) errors.push({ pointer: `/questions/${q.id}`, message: "required" });
      // suggested_by (delegation spec): the Human sent this Advisor's Suggestion unchanged; set_by stays human.
      const suggested = suggestion?.questions[q.id];
      const suggested_by =
        value !== null && suggested !== undefined && canonicalJson(value) === canonicalJson(suggested.value) ? suggestion!.advisor : undefined;
      human[q.id] = { value, ...(given?.note ? { note: given.note } : {}), ...(suggested_by ? { suggested_by } : {}) };
    }
    if (errors.length) throw new HubError("invalid_answer", "the Answer is incomplete or invalid", { errors });
    return this.humanEnd(row, "answered", { ...(input.note ? { note: input.note } : {}) }, human, true) as Answer; // a plain Round always ends with v1
  }

  /** Send on a Revision (design-review spec): the overall Verdict, page × state Verdicts, Pick, Rubric scores. */
  sendRevision(id: string, input: unknown): RevisionAnswer {
    const rev = this.revisionRow(id);
    if (!rev) throw new HubError("not_found", `no Revision ${id}`);
    if (!isRevisionSendInput(input)) {
      throw new HubError("invalid_answer", "malformed send request", { errors: validationIssues(isRevisionSendInput.errors) });
    }
    const errors = validateSendAgainstDoc(JSON.parse(rev.document), input);
    if (errors.length) throw new HubError("invalid_answer", "the Send does not match this Revision", { errors });
    const row = this.pendingRow(id);
    return this.humanEnd(row, "answered", input.note ? { note: input.note } : {}, undefined, true, input) as RevisionAnswer;
  }

  dismiss(id: string, input: unknown): AnyAnswer {
    if (!isDismissInput(input)) throw new HubError("invalid_answer", "malformed dismiss request");
    return this.humanEnd(this.pendingRow(id), "dismissed", input.note ? { note: input.note } : {});
  }

  redirect(id: string, input: unknown): AnyAnswer {
    if (!isRedirectInput(input)) throw new HubError("invalid_answer", "Redirect needs a message");
    return this.humanEnd(this.pendingRow(id), "redirected", { message: input.message, ...(input.note ? { note: input.note } : {}) });
  }

  /** Remove an ended-in-place Round from the Feed (it stays in the log). */
  removeFromFeed(id: string): void {
    const row = this.row(id);
    if (!row) throw new HubError("not_found", `no Round ${id}`);
    if (row.status === "pending") throw new HubError("round_pending", `Round ${id} is still pending`);
    this.db.query("UPDATE rounds SET feed_removed_at = coalesce(feed_removed_at, ?) WHERE id = ?").run(this.now(), id);
    this.emit([{ type: "round.removed", round_id: id }]);
  }

  // ── Delegation (Advisors) ────────────────────────────────────────────────

  /**
   * Starts an Advisor run on `roundId` (delegation spec): cancels any run already active on this
   * Round, spawns the Advisor's command with the prompt on stdin, and applies its timeout. Returns the
   * new run at once; it finishes in the background and is reported via `advisor.ended`.
   */
  askAdvisor(roundId: string, advisorName: string, brief: string | undefined, trigger: "manual" | "auto"): AdvisorRunView {
    const row = this.pendingRow(roundId);
    if (this.revisionRow(roundId)) throw new HubError("invalid_answer", "Advisors don't review designs: Revisions have no Ask advisor");
    const advisor = this.config.advisors.find((a) => a.name === advisorName);
    if (!advisor) throw new HubError("advisor_not_found", `no Advisor "${advisorName}" in config.toml`);
    this.killRunning(roundId); // one run per Round at a time; a new request cancels the running one

    const round: Round = JSON.parse(row.round);
    const session = this.db.query<{ cwd: string | null }, [string]>("SELECT cwd FROM sessions WHERE id = ?").get(row.session_id);
    const cwd = session?.cwd && existsSync(session.cwd) ? session.cwd : mkdtempSync(join(tmpdir(), "hermes-advisor-"));

    const runId = newId("adv_");
    const started_at = this.now();
    this.db
      .query(
        `INSERT INTO advisor_runs (id, round_id, advisor_name, trigger, brief, started_at, status)
         VALUES (?, ?, ?, ?, ?, ?, 'running')`,
      )
      .run(runId, roundId, advisorName, trigger, brief ?? null, started_at);

    const proc = Bun.spawn(advisor.command, {
      cwd,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, HERMES_ADVISOR: runId },
    });
    proc.stdin.write(buildPrompt(round, brief));
    void proc.stdin.end();

    const running: RunningAdvisor = { run_id: runId, proc, cancelled: false, timedOut: false, timeoutTimer: undefined as never };
    running.timeoutTimer = setTimeout(() => {
      running.timedOut = true;
      proc.kill("SIGTERM");
      running.killTimer = setTimeout(() => proc.kill("SIGKILL"), SIGKILL_GRACE_MS);
    }, advisor.timeout_seconds * 1000);
    this.runningAdvisors.set(roundId, running);

    void this.finishAdvisorRun(roundId, runId, advisorName, round, running);

    this.emit([{ type: "advisor.started", view: this.view(roundId)! }]);
    return this.advisorRunView(runId)!;
  }

  /** Cancel: SIGTERM, then SIGKILL after 5s, the Advisor process running on this Round, if any. */
  cancelAdvisor(roundId: string): void {
    if (!this.row(roundId)) throw new HubError("not_found", `no Round ${roundId}`);
    this.killRunning(roundId);
  }

  /** Signals the running Advisor (if any) to stop; its own completion handler records the final status. */
  private killRunning(roundId: string): void {
    const running = this.runningAdvisors.get(roundId);
    if (!running) return;
    running.cancelled = true;
    running.proc.kill("SIGTERM");
    running.killTimer ??= setTimeout(() => running.proc.kill("SIGKILL"), SIGKILL_GRACE_MS);
  }

  /** Auto-ask (delegation spec): matches on kind + project (git root, or cwd), label optionally narrows it. */
  private matchAutoAsk(session: SessionRow): AutoAskRule | undefined {
    if (this.config.autoAsk.length === 0) return undefined;
    const project = this.projectFor(session.id);
    return this.config.autoAsk.find(
      (r) => r.kind === session.kind && r.project === project && (r.label === undefined || r.label === session.label),
    );
  }

  private projectFor(sessionId: string): string | null {
    const row = this.db.query<{ cwd: string | null; git: string | null }, [string]>("SELECT cwd, git FROM sessions WHERE id = ?").get(sessionId);
    if (!row) return null;
    const git = row.git ? (JSON.parse(row.git) as { root?: string } | null) : null;
    return git?.root ?? row.cwd ?? null;
  }

  /** Awaits the spawned process, records its outcome, and merges a valid Suggestion into the Draft. */
  private async finishAdvisorRun(
    roundId: string,
    runId: string,
    advisorName: string,
    round: Round,
    running: RunningAdvisor,
  ): Promise<void> {
    const [stdout, exitCode] = await Promise.all([
      new Response(running.proc.stdout).text(),
      new Response(running.proc.stderr).text().catch(() => ""),
      running.proc.exited,
    ]).then(([out, , code]) => [out, code] as const);
    clearTimeout(running.timeoutTimer);
    clearTimeout(running.killTimer);
    if (this.runningAdvisors.get(roundId) === running) this.runningAdvisors.delete(roundId);

    let status: AdvisorRunView["status"];
    let suggestion: Suggestion | null = null;
    if (running.timedOut) {
      status = "timed_out";
    } else if (running.cancelled) {
      status = "cancelled";
    } else if (exitCode === 0) {
      const parsed = parseSuggestion(round, extractLastJsonObject(stdout));
      if (parsed) {
        status = "succeeded";
        suggestion = {
          advisor: advisorName,
          run_id: runId,
          ...(parsed.summary ? { summary: parsed.summary } : {}),
          questions: parsed.questions,
          ...(parsed.skipped.length ? { skipped: parsed.skipped } : {}),
        };
      } else {
        status = "failed";
      }
    } else {
      status = "failed";
    }

    const ended_at = this.now();
    const rawOutput = capOutput(stdout);
    this.db
      .query("UPDATE advisor_runs SET ended_at = ?, status = ?, raw_output = ?, suggestion = ? WHERE id = ?")
      .run(ended_at, status, rawOutput, suggestion ? JSON.stringify(suggestion) : null, runId);

    const row = this.row(roundId);
    if (row && row.status === "pending" && suggestion) this.mergeSuggestion(roundId, row, suggestion);
    if (row) this.emit([{ type: "advisor.ended", view: this.view(roundId)! }]);
  }

  /** Fills empty, open Questions in the Draft with the Suggestion's values; Locked and already-set ones are untouched. */
  private mergeSuggestion(roundId: string, row: RoundRow, suggestion: Suggestion): void {
    const locks: Locks = JSON.parse(row.locks);
    const draft = parseDraft(row.draft) ?? {};
    const draftQuestions = { ...(draft.questions ?? {}) };
    let changed = false;
    for (const [qid, s] of Object.entries(suggestion.questions)) {
      if (locks[qid]) continue; // a firing policy ignores the Suggestion
      if (draftHasValue(draftQuestions[qid]?.value)) continue; // the Human already set it; offered inline instead
      draftQuestions[qid] = { value: s.value };
      changed = true;
    }
    if (changed) {
      const nextDraft: Draft = { ...draft, questions: draftQuestions };
      this.db.query("UPDATE rounds SET suggestion = ?, draft = ? WHERE id = ?").run(JSON.stringify(suggestion), JSON.stringify(nextDraft), roundId);
    } else {
      this.db.query("UPDATE rounds SET suggestion = ? WHERE id = ?").run(JSON.stringify(suggestion), roundId);
    }
  }

  private advisorRunView(id: string): AdvisorRunView | null {
    const row = this.db.query<AdvisorRunRow, [string]>("SELECT * FROM advisor_runs WHERE id = ?").get(id);
    return row ? toAdvisorRunView(row) : null;
  }

  // ── Answered log (Command Center) ────────────────────────────────────────

  /** The FROM and WHERE every log query shares: ended Rounds with the filters combined by AND (pagination aside). */
  private logSql(filter: LogFilter): { from: string; where: string; params: string[]; search: boolean } {
    const clauses: string[] = ["r.status <> 'pending'"];
    const params: string[] = [];
    if (filter.outcome !== undefined) {
      clauses.push("r.status = ?");
      params.push(filter.outcome);
    }
    if (filter.type !== undefined) clauses.push(filter.type === "revision" ? "v.design_review_id IS NOT NULL" : "v.design_review_id IS NULL");
    if (filter.delivery !== undefined) clauses.push(filter.delivery === "delivered" ? "r.delivered_at IS NOT NULL" : "r.delivered_at IS NULL");
    if (filter.set_by !== undefined) clauses.push(SETTER_SQL[filter.set_by]);
    if (filter.callsign !== undefined) {
      // A callsign is derived from the session row, so the matching sessions are found here and narrowed in SQL.
      const ids = this.db
        .query<Pick<SessionRow, "id" | "kind" | "label" | "cwd" | "session_key">, []>("SELECT id, kind, label, cwd, session_key FROM sessions")
        .all()
        .filter((s) => callsign(s) === filter.callsign)
        .map((s) => s.id);
      clauses.push(`r.session_id IN (${ids.map(() => "?").join(", ")})`);
      params.push(...ids);
    }
    if (filter.session_id !== undefined) {
      clauses.push("r.session_id = ?");
      params.push(filter.session_id);
    }
    if (filter.project !== undefined) {
      clauses.push("coalesce(json_extract(s.git, '$.root'), s.cwd) = ?");
      params.push(filter.project);
    }
    if (filter.from !== undefined) {
      clauses.push("r.decided_at >= ?");
      params.push(filter.from);
    }
    if (filter.to !== undefined) {
      clauses.push("r.decided_at <= ?");
      params.push(filter.to);
    }
    let from = "rounds r JOIN sessions s ON s.id = r.session_id LEFT JOIN revisions v ON v.round_id = r.id";
    const match = filter.q === undefined ? null : ftsWords(filter.q);
    if (match !== null) {
      from += " JOIN log_fts ON log_fts.round_id = r.id";
      clauses.push("log_fts MATCH ?");
      params.push(match);
    }
    return { from, where: clauses.join(" AND "), params, search: match !== null };
  }

  /**
   * The answered log: ended Rounds with the filters combined by AND, newest first (a search ranks by
   * relevance), one page of `limit` entries after `offset` when given.
   */
  log(filter: LogFilter = {}): LogEntry[] {
    const { from, where, params, search } = this.logSql(filter);
    type LogRow = LogRowBase & { snippet: string | null };
    const rows = this.db
      .query<LogRow, (string | number)[]>(
        `SELECT r.*, s.kind, s.session_key, s.label, s.cwd, s.git, v.design_review_id AS rev_dr, v.n AS rev_n, v.document AS rev_doc,
                ${search ? "snippet(log_fts, 1, '<mark>', '</mark>', '…', 16)" : "NULL"} AS snippet
         FROM ${from} WHERE ${where}
         ORDER BY ${search ? "bm25(log_fts), " : ""}r.decided_at DESC, r.rowid DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, filter.limit ?? -1, filter.offset ?? 0);
    return rows.map((r) => this.toLogEntry(r));
  }

  /** How many entries match the filter, all pages together. */
  logTotal(filter: LogFilter = {}): number {
    const { from, where, params } = this.logSql(filter);
    return this.db.query<{ n: number }, string[]>(`SELECT count(*) AS n FROM ${from} WHERE ${where}`).get(...params)!.n;
  }

  /**
   * Matching entries per local day (`YYYY-MM-DD` in the IANA `timeZone`), for the log's calendar.
   * Days are cut by the zone's own rules, so they match the List's day groups across a DST change.
   */
  logDays(filter: LogFilter = {}, timeZone = "UTC"): Record<string, number> {
    const { from, where, params } = this.logSql(filter);
    const rows = this.db.query<{ decided_at: string }, string[]>(`SELECT r.decided_at FROM ${from} WHERE ${where}`).all(...params);
    const fmt = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    const days: Record<string, number> = {};
    for (const { decided_at } of rows) {
      let y = "";
      let m = "";
      let d = "";
      for (const part of fmt.formatToParts(new Date(decided_at))) {
        if (part.type === "year") y = part.value;
        else if (part.type === "month") m = part.value;
        else if (part.type === "day") d = part.value;
      }
      const day = `${y}-${m}-${d}`;
      days[day] = (days[day] ?? 0) + 1;
    }
    return days;
  }

  /** The log's chip options: every callsign and project with at least one ended Round. */
  logFacets(): { callsigns: string[]; projects: string[] } {
    const sessions = this.db
      .query<Pick<SessionRow, "kind" | "label" | "cwd" | "session_key"> & { git: string | null }, []>(
        `SELECT s.kind, s.label, s.cwd, s.session_key, s.git FROM sessions s
         WHERE EXISTS (SELECT 1 FROM rounds r WHERE r.session_id = s.id AND r.status <> 'pending')`,
      )
      .all();
    const callsigns = new Set<string>();
    const projects = new Set<string>();
    for (const s of sessions) {
      callsigns.add(callsign(s));
      const p = project(s);
      if (p !== null) projects.add(p);
    }
    return { callsigns: [...callsigns].sort(), projects: [...projects].sort() };
  }

  /** The whole filtered log (pagination ignored) as `{round, answer, meta}` documents, for Export JSON. */
  exportLog(filter: LogFilter = {}): { round: Round | RevisionDoc; answer: AnyAnswer; meta: LogMeta }[] {
    const { limit: _limit, offset: _offset, ...whole } = filter;
    return this.log(whole).map(({ round, answer, meta, revision_doc }) => ({ round: revision_doc ?? round, answer, meta }));
  }

  /** The database file's size on disk, for Settings → Storage. 0 for an in-memory database. */
  dbSizeBytes(): number {
    try {
      return statSync(this.db.filename).size;
    } catch {
      return 0;
    }
  }

  /** Settings → Storage: the database size and the share of it that is Attachment content. */
  storage(): StorageInfo {
    const rows = this.db.query<{ round: string }, []>("SELECT round FROM rounds").all();
    let attachment_bytes = 0;
    for (const { round } of rows) {
      const r: Round = JSON.parse(round);
      for (const a of [...(r.attachments ?? []), ...r.questions.flatMap((q) => q.attachments ?? [])]) {
        attachment_bytes += Buffer.byteLength(a.kind === "image" ? a.data : a.kind === "link" ? a.url : a.content);
      }
    }
    const db_path = this.db.filename === ":memory:" ? "" : this.db.filename;
    const stats = contentsStats(this.contents);
    return { db_path, db_bytes: this.dbSizeBytes(), attachment_bytes, contents_bytes: stats.bytes, contents_files: stats.files, rounds: rows.length };
  }

  /**
   * Pruning (revision-contents spec §5): called once after each day's backup is taken. Marks a
   * Revision `pruned_at` once a later one exists for the same Design Review (by number or by
   * Supersede) and `contents_days` have passed since that later one arrived — never the latest, and
   * never one that received an Approve — then sweeps `contents/sha256/` down to what an unpruned
   * manifest still refers to.
   */
  prune(): { revisions_pruned: number; bytes_unlinked: number } {
    const days = this.config.retention.contents_days;
    let revisions_pruned = 0;
    if (days > 0) {
      const cutoffMs = this.clock.now() - days * 86_400_000;
      const candidates = this.db
        .query<{ round_id: string; design_review_id: string; rowid: number }, []>(
          "SELECT round_id, design_review_id, rowid FROM revisions WHERE pruned_at IS NULL AND got_approve = 0",
        )
        .all();
      const toPrune: string[] = [];
      for (const c of candidates) {
        const newer = this.db
          .query<{ received_at: string }, [string, number]>(
            `SELECT r.received_at FROM revisions rv JOIN rounds r ON r.id = rv.round_id
             WHERE rv.design_review_id = ? AND rv.rowid > ? ORDER BY rv.rowid LIMIT 1`,
          )
          .get(c.design_review_id, c.rowid);
        if (newer && Date.parse(newer.received_at) <= cutoffMs) toPrune.push(c.round_id);
      }
      if (toPrune.length) {
        const now = this.now();
        const mark = this.db.query("UPDATE revisions SET pruned_at = ? WHERE round_id = ?");
        this.db.transaction(() => {
          for (const id of toPrune) mark.run(now, id);
        })();
      }
      revisions_pruned = toPrune.length;
    }
    const bytes_unlinked = this.sweepContents();
    this.logger.log("info", "contents.pruned", { revisions: revisions_pruned, bytes_unlinked });
    return { revisions_pruned, bytes_unlinked };
  }

  /** Unlinks `contents/sha256/` files no unpruned Revision's manifest refers to; returns the bytes freed. */
  private sweepContents(): number {
    const live = new Set(
      this.db
        .query<{ sha256: string }, []>(
          "SELECT DISTINCT rf.sha256 FROM revision_files rf JOIN revisions rv ON rv.round_id = rf.round_id WHERE rv.pruned_at IS NULL",
        )
        .all()
        .map((r) => r.sha256),
    );
    return sweepOrphans(this.contents, live);
  }

  // ── Policies ────────────────────────────────────────────────────────────

  /**
   * Locks every Question whose deadline has passed, in deadline order, and expires Rounds left with
   * no open Question. Strict: a policy never waits for, nor sends, the Human's Draft.
   */
  fireDue(): void {
    const events: HubEvent[] = [];
    this.db.transaction(() => {
      const due = this.db
        .query<{ round_id: string; question_id: string }, [string]>(
          `SELECT d.round_id, d.question_id FROM question_deadlines d JOIN rounds r ON r.id = d.round_id
           WHERE r.status = 'pending' AND d.deadline <= ? ORDER BY d.deadline, d.rowid`,
        )
        .all(this.now());
      for (const { round_id, question_id } of due) {
        const row = this.row(round_id)!;
        if (row.status !== "pending") continue; // expired earlier in this batch
        const round: Round = JSON.parse(row.round);
        const locks: Locks = JSON.parse(row.locks);
        const q = round.questions.find((x) => x.id === question_id)!;
        locks[q.id] = { value: lockValue(q, effectivePolicy(round, q)), locked_at: this.now() };
        this.db.query("UPDATE rounds SET locks = ? WHERE id = ?").run(JSON.stringify(locks), round_id);
        this.db.query("DELETE FROM question_deadlines WHERE round_id = ? AND question_id = ?").run(round_id, question_id);
        const open = round.questions.some((x) => !locks[x.id]);
        events.push(open ? { type: "round.locked", view: this.view(round_id)! } : this.end(this.row(round_id)!, "expired", {}));
      }
    })();
    this.emit(events);
    this.schedule();
  }

  private schedule(): void {
    clearTimeout(this.timer);
    const next = this.db
      .query<{ deadline: string }, []>(
        `SELECT min(d.deadline) AS deadline FROM question_deadlines d JOIN rounds r ON r.id = d.round_id WHERE r.status = 'pending'`,
      )
      .get()?.deadline;
    if (!next) return;
    const delay = Math.min(Math.max(0, Date.parse(next) - this.clock.now()), MAX_TIMER_MS);
    this.timer = setTimeout(() => this.fireDue(), delay);
  }

  // ── Internals ───────────────────────────────────────────────────────────

  private roundUrl(id: string): string {
    return `${this.baseUrl}/rounds/${id}`;
  }

  private row(id: string): RoundRow | null {
    return this.db.query<RoundRow, [string]>("SELECT * FROM rounds WHERE id = ?").get(id);
  }

  private ownRound(session: SessionRow, id: string): RoundRow {
    const row = this.row(id);
    if (!row || row.session_id !== session.id) throw new HubError("not_found", `no Round ${id} for this session`);
    return row;
  }

  private pendingRow(id: string): RoundRow {
    const row = this.row(id);
    if (!row) throw new HubError("not_found", `no Round ${id}`);
    if (row.status !== "pending") {
      throw new HubError("round_ended", `Round ${id} has already ended`, { round_id: id, outcome: row.status });
    }
    return row;
  }

  private liveness(lastSeen: string, sessionId: string, nowMs: number): Liveness {
    if (this.waiting.has(sessionId)) return "live";
    const age = nowMs - Date.parse(lastSeen);
    if (age <= this.config.limits.live_ms) return "live";
    if (age <= this.config.limits.idle_ms) return "idle";
    return "gone";
  }

  /** Clash-aware callsigns for every active session (agent-identity spec: shared by the Feed and the roster). */
  private callsigns(): Map<string, string> {
    const rows = this.db
      .query<SessionRow & { last_seen: string }, []>(
        "SELECT id, token, kind, session_key, label, cwd, last_seen FROM sessions WHERE forgotten_at IS NULL",
      )
      .all();
    const nowMs = this.clock.now();
    return resolveCallsigns(rows.map((r) => ({ ...r, liveness: this.liveness(r.last_seen, r.id, nowMs) })));
  }

  private nextDeadline(id: string): string | null {
    return (
      this.db.query<{ d: string | null }, [string]>("SELECT min(deadline) AS d FROM question_deadlines WHERE round_id = ?").get(id)?.d ??
      null
    );
  }

  private deliver(row: RoundRow): AnyAnswer {
    if (!row.delivered_at) this.db.query("UPDATE rounds SET delivered_at = ? WHERE id = ?").run(this.now(), row.id);
    return JSON.parse(row.answer!);
  }

  private revisionRow(roundId: string): RevisionRow | null {
    return this.db.query<RevisionRow, [string]>("SELECT * FROM revisions WHERE round_id = ?").get(roundId);
  }

  private humanEnd(
    row: RoundRow,
    outcome: "answered" | "dismissed" | "redirected" | "cancelled",
    extras: Partial<Answer>,
    human?: Record<string, { value: QuestionValue; note?: string; suggested_by?: string }>,
    clearDraft = false,
    /** The Human's Send on a Revision: overall Verdict, page × state Verdicts, Pick, Rubric scores. */
    design?: RevisionSendInput,
    /** Close (design-review spec): the pending Revision's Design Review ends `closed`, not `open`. */
    closing = false,
  ): AnyAnswer {
    const event = this.db.transaction(() => {
      if (clearDraft) this.db.query("UPDATE rounds SET draft = NULL WHERE id = ?").run(row.id);
      return this.end(row, outcome, extras, human, design, closing);
    })();
    this.emit([event]);
    this.schedule();
    return event.answer;
  }

  /** Ends a pending Round with exactly one Outcome. Call inside a transaction; emit the event after it commits. */
  private end(
    row: RoundRow,
    outcome: Outcome,
    extras: Partial<Answer>,
    human?: Record<string, { value: QuestionValue; note?: string; suggested_by?: string }>,
    design?: RevisionSendInput,
    closing = false,
  ): Extract<HubEvent, { type: "round.ended" }> {
    this.killRunning(row.id); // a run never outlives the Round (delegation spec)
    const round: Round = JSON.parse(row.round);
    const decided_at = this.now();
    const rev = this.revisionRow(row.id);
    const answer: AnyAnswer = rev
      ? this.endRevision(rev, outcome, extras, decided_at, design, closing)
      : {
          schema: "hermes.answer/v1",
          round_id: row.id,
          outcome,
          ...extras,
          questions: answerQuestions(round, JSON.parse(row.locks), human),
          decided_at,
        };
    const removed = LEAVES_FEED[outcome] ? decided_at : null;
    this.db
      .query("UPDATE rounds SET status = ?, answer = ?, decided_at = ?, feed_removed_at = ?, suggestion = NULL WHERE id = ? AND status = 'pending'")
      .run(outcome, JSON.stringify(answer), decided_at, removed, row.id);
    this.db.query("DELETE FROM question_deadlines WHERE round_id = ?").run(row.id);
    this.db.query("INSERT INTO log_fts (round_id, text) VALUES (?, ?)").run(row.id, logSearchText(round, answer, rev ? JSON.parse(rev.document) : undefined));
    return { type: "round.ended", round_id: row.id, answer, view: removed ? null : this.view(row.id) };
  }

  /**
   * A Revision's `hermes.answer/v2` and the Design Review's new status (design-review spec: Outcomes
   * per Revision). `design` is filled only when the Human sent: per-scope Verdicts carry forward or
   * reset on `changed`, Carry and the Human's Comment Drafts apply, and Pick/scores pass through.
   */
  private endRevision(
    rev: RevisionRow,
    outcome: Outcome,
    extras: Partial<Answer>,
    decided_at: string,
    design?: RevisionSendInput,
    closing = false,
  ): RevisionAnswer {
    if (outcome === "expired") throw new Error("a Revision only waits; it never expires");
    const verdict = design?.overall.verdict ?? null;
    const doc: RevisionDoc = JSON.parse(rev.document);
    let got_approve = verdict === "approve";
    let designFeedback: DesignFeedback | null = null;
    if (outcome === "answered") {
      const changedSet = new Set((doc.changed ?? []).map((c) => `${c.page}/${c.state}`));
      const drafted = new Map((design!.scopes ?? []).map((s) => [`${s.page}/${s.state}`, s]));
      const scopes: ScopeFeedback[] = revisionScopes(doc).map((scope) => {
        const key = `${scope.page}/${scope.state}`;
        const existing = this.scopeRow(rev.design_review_id, scope.page, scope.state);
        let v: Verdict = existing?.verdict ?? null;
        let verdict_revision = existing?.verdict_revision ?? null;
        if (changedSet.has(key)) {
          v = null;
          verdict_revision = null;
        }
        const draft = drafted.get(key);
        if (draft?.verdict !== undefined) {
          v = draft.verdict;
          verdict_revision = v === null ? null : rev.n;
          if (v === "approve") got_approve = true;
        }
        this.upsertScope(rev.design_review_id, scope.page, scope.state, v, verdict_revision);
        // A Verdict given on this Revision of a dev server carries the HMR generation the Human saw.
        const hmr = rev.source_kind === "dev_server" && draft?.verdict !== undefined && draft.hmr_generation !== undefined ? { hmr_generation: draft.hmr_generation } : {};
        return { page: scope.page, state: scope.state, verdict: v, verdict_revision, changed: changedSet.has(key), ...hmr, scores: draft?.scores ?? [] };
      });
      this.applyCommentsOnSend(rev.design_review_id, rev.n, doc);
      designFeedback = {
        design_review_id: rev.design_review_id,
        revision: rev.n,
        status: "open", // set below, once the Design Review's status itself is known
        ...(doc.source_ref !== undefined ? { source_ref: doc.source_ref } : {}),
        overall: { verdict, note: design!.overall.note?.trim() ? design!.overall.note : null },
        pick: design!.pick ?? null,
        variant_scores: design!.variant_scores ?? [],
        scopes,
        comments: this.answerComments(rev.design_review_id, rev.n),
        warnings: JSON.parse(rev.warnings),
      };
    }
    const status = outcome === "answered" ? (verdict === "approve" ? "approved" : verdict === "reject" ? "rejected" : "open") : closing ? "closed" : extras.superseded_by ? "in_review" : "open";
    this.db.query("UPDATE design_reviews SET status = ?, updated_at = ? WHERE id = ?").run(status, decided_at, rev.design_review_id);
    if (got_approve) this.db.query("UPDATE revisions SET got_approve = 1 WHERE round_id = ?").run(rev.round_id);
    if (designFeedback) designFeedback.status = status as DesignFeedback["status"];
    const { message, note, cancelled_by, superseded_by } = extras;
    return {
      schema: "hermes.answer/v2",
      round_id: rev.round_id,
      outcome,
      ...(message !== undefined ? { message } : {}),
      ...(note !== undefined ? { note } : {}),
      ...(cancelled_by !== undefined ? { cancelled_by } : {}),
      ...(superseded_by !== undefined ? { superseded_by } : {}),
      decided_at,
      design: designFeedback,
    };
  }

  private view(id: string, callsigns?: Map<string, string>): FeedRoundView | null {
    const r = this.db
      .query<RoundRow & { kind: string; session_key: string; label: string | null; cwd: string | null; git: string | null }, [string]>(
        "SELECT r.*, s.kind, s.session_key, s.label, s.cwd, s.git FROM rounds r JOIN sessions s ON s.id = r.session_id WHERE r.id = ?",
      )
      .get(id);
    if (!r) return null;
    const deadlines = this.db
      .query<{ question_id: string; deadline: string }, [string]>("SELECT question_id, deadline FROM question_deadlines WHERE round_id = ?")
      .all(id);
    const advisorRuns = this.db
      .query<AdvisorRunRow, [string]>("SELECT * FROM advisor_runs WHERE round_id = ? ORDER BY started_at DESC, rowid DESC")
      .all(id)
      .map(toAdvisorRunView);
    return {
      id: r.id,
      status: r.status,
      position: r.position,
      received_at: r.received_at,
      session: {
        id: r.session_id,
        kind: r.kind,
        callsign: callsigns?.get(r.session_id) ?? this.callsigns().get(r.session_id) ?? callsign(r),
        project: project(r),
        branch: gitBranch(r.git),
      },
      round: JSON.parse(r.round),
      locks: JSON.parse(r.locks),
      deadlines: Object.fromEntries(deadlines.map((d) => [d.question_id, d.deadline])),
      draft: parseDraft(r.draft),
      answer: r.answer ? JSON.parse(r.answer) : null,
      revision: this.revisionView(id),
      advisor_runs: advisorRuns,
      suggestion: r.suggestion ? JSON.parse(r.suggestion) : null,
    };
  }

  private revisionView(roundId: string): RevisionView | null {
    const rev = this.revisionRow(roundId);
    if (!rev) return null;
    const dr = this.designReviewRow(rev.design_review_id);
    const newer = this.db
      .query<{ n: number }, [string, string]>(
        "SELECT count(*) AS n FROM revisions WHERE design_review_id = ? AND rowid > (SELECT rowid FROM revisions WHERE round_id = ?)",
      )
      .get(rev.design_review_id, roundId)!.n;
    return {
      design_review_id: rev.design_review_id,
      n: rev.n,
      title: dr.title,
      status: dr.status,
      source_kind: rev.source_kind,
      source: rev.source,
      scopes: this.scopeSummaries(rev.design_review_id, JSON.parse(rev.document)).map(({ declared: _declared, ...s }) => s),
      open_comments: this.openCommentCount(rev.design_review_id),
      warnings: JSON.parse(rev.warnings),
      comment_drafts: JSON.parse(dr.comment_drafts),
      latest: newer === 0,
    };
  }

  private toLogEntry(r: LogRowBase & { snippet: string | null }): LogEntry {
    const answer: AnyAnswer = JSON.parse(r.answer!);
    return {
      round: JSON.parse(r.round),
      answer,
      draft: parseDraft(r.draft),
      meta: {
        round_id: r.id,
        callsign: callsign(r),
        project: project(r),
        received_at: r.received_at,
        delivered_at: r.delivered_at,
        ...(answer.superseded_by !== undefined ? { superseded_by: answer.superseded_by } : {}),
        ...(r.rev_dr !== null ? { design_review_id: r.rev_dr, revision: r.rev_n! } : {}),
      },
      ...(r.rev_doc !== null ? { revision_doc: JSON.parse(r.rev_doc) } : {}),
      ...(r.snippet !== null ? { snippet: r.snippet } : {}),
    };
  }
}

/**
 * `set_by` filters: at least one Question value with that setter, the same reading as the log's setter
 * words (`formatSetter`: Policy for `policy`, "Suggested by X" for a human value with `suggested_by`,
 * else You). A Revision has no Policy or Advisor; its feedback (`design`) is the Human's, so a Revision
 * with feedback counts as `human`.
 */
const SETTER_SQL: Record<LogSetter, string> = {
  human: `(json_extract(r.answer, '$.design') IS NOT NULL OR EXISTS (SELECT 1 FROM json_each(r.answer, '$.questions') qa
           WHERE json_extract(qa.value, '$.set_by') = 'human' AND json_extract(qa.value, '$.suggested_by') IS NULL))`,
  advisor: `EXISTS (SELECT 1 FROM json_each(r.answer, '$.questions') qa
            WHERE json_extract(qa.value, '$.set_by') = 'human' AND json_extract(qa.value, '$.suggested_by') IS NOT NULL)`,
  policy: `EXISTS (SELECT 1 FROM json_each(r.answer, '$.questions') qa WHERE json_extract(qa.value, '$.set_by') = 'policy')`,
};

/** A log query's row: the Round, its session, and its Revision when it is one. */
type LogRowBase = RoundRow & {
  kind: string;
  session_key: string;
  label: string | null;
  cwd: string | null;
  git: string | null;
  rev_dr: string | null;
  rev_n: number | null;
  rev_doc: string | null;
};

function parseDraft(text: string | null): Draft | null {
  return text ? JSON.parse(text) : null;
}

function gitBranch(git: string | null): string | null {
  if (!git) return null;
  try {
    const parsed: { branch?: unknown } | null = JSON.parse(git);
    return typeof parsed?.branch === "string" && parsed.branch ? parsed.branch : null;
  } catch {
    return null;
  }
}

/** On Supersede, the Draft carries over for Questions whose id and kind match. */
function carryDraft(oldRound: Round, draft: Draft | null, next: Round): Draft | null {
  if (!draft?.questions) return null;
  const oldKinds = new Map(oldRound.questions.map((q) => [q.id, q.kind]));
  const questions = Object.fromEntries(
    next.questions.filter((q) => oldKinds.get(q.id) === q.kind && draft.questions![q.id]).map((q) => [q.id, draft.questions![q.id]!]),
  );
  return Object.keys(questions).length ? { questions } : null;
}

function toAdvisorRunView(row: AdvisorRunRow): AdvisorRunView {
  return {
    id: row.id,
    advisor_name: row.advisor_name,
    trigger: row.trigger,
    brief: row.brief,
    started_at: row.started_at,
    ended_at: row.ended_at,
    status: row.status,
    raw_output: row.raw_output,
    suggestion: row.suggestion ? JSON.parse(row.suggestion) : null,
  };
}

/** Builds the free-text index for a Round once it ends (answered-log spec): title, context, each
 * Question's prompt/detail, option labels/details, free-text answers, the Human's notes and the
 * redirect message. A Revision indexes its review title, the Human's Comments, the Agent's Carry
 * notes and the Human's notes instead. Attachments and Contents are never indexed. */
function logSearchText(round: Round, answer: AnyAnswer, doc?: RevisionDoc): string {
  const parts: string[] = [round.title];
  if (round.context && !doc) parts.push(round.context);
  for (const q of round.questions) {
    parts.push(q.prompt);
    if (q.detail) parts.push(q.detail);
    if (q.kind === "single" || q.kind === "multi") {
      for (const o of q.options) {
        parts.push(o.label);
        if (o.detail) parts.push(o.detail);
      }
    }
    const qa = answer.schema === "hermes.answer/v1" ? answer.questions[q.id] : undefined;
    if (!qa) continue;
    if (qa.note) parts.push(qa.note);
    const v = qa.value;
    if (!v) continue;
    if ("text" in v) {
      parts.push(v.text);
    } else if ("selected" in v) {
      if (q.kind === "single" && typeof v.selected === "string") {
        const opt = q.options.find((o) => o.id === v.selected);
        if (opt) parts.push(opt.label);
      } else if (q.kind === "multi" && Array.isArray(v.selected)) {
        for (const id of v.selected) {
          const opt = q.options.find((o) => o.id === id);
          if (opt) parts.push(opt.label);
        }
      }
      if ("other" in v && v.other) parts.push(v.other);
    } else if ("other" in v) {
      parts.push(v.other);
    }
  }
  if (answer.note) parts.push(answer.note);
  if (answer.schema === "hermes.answer/v2") {
    for (const c of doc?.carry ?? []) parts.push(c.note);
    const d = answer.design;
    if (d) {
      if (d.overall.note) parts.push(d.overall.note);
      if (d.pick && "note" in d.pick) parts.push(d.pick.note);
      for (const s of [...d.scopes.flatMap((x) => x.scores), ...d.variant_scores]) if (s.note) parts.push(s.note);
      for (const c of d.comments) for (const t of c.thread) if (t.by === "human" && t.text) parts.push(t.text);
    }
  }
  if (answer.message) parts.push(answer.message);
  return parts.join("\n");
}
