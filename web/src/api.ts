import type { AdvisorConfig, AutoAskRule, BackupSettings, HubLimits, LogLevel } from "../../src/config.ts";
import type {
  AdvisorRunView,
  AgentView,
  ConfigStatus,
  FeedRoundView,
  LogEntry,
  LogFilter,
  MessageResult,
  OmpDetection,
  ReviewListEntry,
  ReviewViewerView,
  RoundDetail,
  SparkHandoffResult,
  SparkFilter,
  SparkList,
  SparkView,
  StorageInfo,
} from "../../src/hub/engine.ts";
import type { CommentDraftsDoc, Draft, DismissInput, RedirectInput, RevisionSendInput, SendInput } from "../../src/schema/validate.ts";
import type { HubSettings } from "../../src/settings.ts";
import type { SparkAgent } from "../../src/spark-handoff.ts";

async function problemDetail(res: Response): Promise<string> {
  try {
    const body: { detail?: string; errors?: { pointer: string; message: string }[] } = await res.json();
    const pointers = body.errors?.map((e) => `${e.pointer}: ${e.message}`).join("; ");
    return [body.detail, pointers].filter(Boolean).join(" — ") || `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

async function post(path: string, body: unknown): Promise<void> {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });
  if (!res.ok) throw new Error(await problemDetail(res));
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path);
  if (!res.ok) throw new Error(await problemDetail(res));
  return res.json();
}

export const roundDetail = (id: string): Promise<RoundDetail> => getJson(`/cc/rounds/${encodeURIComponent(id)}`);

export const fetchSettings = (): Promise<HubSettings> => getJson("/cc/settings");

export async function saveSettings(patch: Partial<HubSettings>): Promise<HubSettings> {
  const res = await fetch("/cc/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
  if (!res.ok) throw new Error(await problemDetail(res));
  return res.json();
}

/** Settings → config.toml (read-only) and Storage. */
export interface ConfigView {
  status: ConfigStatus;
  port: number;
  log_level: LogLevel;
  limits: HubLimits;
  backups: BackupSettings;
  advisors: AdvisorConfig[];
  auto_ask: AutoAskRule[];
  storage: StorageInfo;
  /** Whether this Hub posts macOS notifications when no tab can (hub-operations spec). */
  macos_fallback: boolean;
}

export const fetchConfig = (): Promise<ConfigView> => getJson("/cc/config");

export const reportPermission = (permission: "granted" | "denied" | "default"): Promise<void> =>
  post("/cc/notifications/permission", { permission });

/** This tab's `/cc/events` presence ticket: the one it holds while the Hub still knows it, else a new one. */
export async function eventsTicket(held: string | null): Promise<string> {
  const res = await fetch("/cc/events/ticket", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ticket: held }) });
  if (!res.ok) throw new Error(await problemDetail(res));
  const body: { ticket: string } = await res.json();
  return body.ticket;
}

export async function feedRounds(): Promise<FeedRoundView[]> {
  const res = await fetch("/cc/rounds");
  if (!res.ok) throw new Error(await problemDetail(res));
  const body: { rounds: FeedRoundView[] } = await res.json();
  return body.rounds;
}

export const sendRound = (id: string, input: SendInput): Promise<void> => post(`/cc/rounds/${encodeURIComponent(id)}/send`, input);
/** A Revision's Send (design-review spec): the overall Verdict, on the same route. */
export const sendRevision = (id: string, input: RevisionSendInput): Promise<void> => post(`/cc/rounds/${encodeURIComponent(id)}/send`, input);
export const dismissRound = (id: string, input: DismissInput): Promise<void> =>
  post(`/cc/rounds/${encodeURIComponent(id)}/dismiss`, input);
export const redirectRound = (id: string, input: RedirectInput): Promise<void> =>
  post(`/cc/rounds/${encodeURIComponent(id)}/redirect`, input);
export const removeFromFeed = (id: string): Promise<void> => post(`/cc/rounds/${encodeURIComponent(id)}/remove`, undefined);

/** The Design Review viewer (design-review-viewer spec). */
export const reviewViewer = (id: string): Promise<ReviewViewerView> => getJson(`/cc/design-reviews/${encodeURIComponent(id)}`);
export const closeReview = (id: string): Promise<void> => post(`/cc/design-reviews/${encodeURIComponent(id)}/close`, undefined);
/** Deletes a Closed Design Review, its Rounds and the Contents no other Revision uses. */
export const deleteReview = (id: string): Promise<void> => post(`/cc/design-reviews/${encodeURIComponent(id)}/delete`, undefined);
/** `POST /cc/previews`: a dev-server Revision's frame URL (revision-contents spec §7). */
export interface PreviewFrameView {
  /** The Preview port's origin on the host this page was loaded from. */
  origin: string;
  /** Whether the dev server accepts connections. */
  up: boolean;
  /** `/__hermes/enter?t=<one-time token>&to=<path>` on the Preview port. */
  enter_url: string;
  /** The dev server's HMR generation so far. */
  generation: number;
}
export async function openPreview(roundId: string, to: string): Promise<PreviewFrameView> {
  const res = await fetch("/cc/previews", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ round_id: roundId, to }) });
  if (!res.ok) throw new Error(await problemDetail(res));
  return res.json();
}
/** The Design Reviews page and the Feed shelf (design-review-viewer spec: Routes, Drafts). */
export const reviewList = async (): Promise<ReviewListEntry[]> => (await getJson<{ reviews: ReviewListEntry[] }>("/cc/design-reviews")).reviews;
export async function saveCommentDrafts(id: string, drafts: CommentDraftsDoc): Promise<void> {
  const res = await fetch(`/cc/design-reviews/${encodeURIComponent(id)}/comment-drafts`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(drafts),
  });
  if (!res.ok) throw new Error(await problemDetail(res));
}

/** `GET /cc/sparks` query params: `status` repeated (an empty one when none is on), `project=none` for no project. */
export function sparkQuery(filter: SparkFilter): URLSearchParams {
  const p = new URLSearchParams();
  if (filter.status !== undefined) {
    if (filter.status.length === 0) p.append("status", "");
    for (const s of filter.status) p.append("status", s);
  }
  if (filter.project !== undefined) p.set("project", filter.project ?? "none");
  if (filter.q !== undefined) p.set("q", filter.q);
  return p;
}
/** Sparks (sparks spec): the matching Sparks, newest captured first, with the counts per status and the projects in use. */
export const sparkList = (filter: SparkFilter = {}): Promise<SparkList> => getJson(withQuery("/cc/sparks", sparkQuery(filter)));
/** One Spark with its Handoffs; null when this Hub has no such Spark. */
export async function sparkView(id: string): Promise<SparkView | null> {
  const res = await fetch(`/cc/sparks/${encodeURIComponent(id)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(await problemDetail(res));
  return res.json();
}
/** Capture: the new Captured Spark. */
export async function captureSpark(input: { title: string; note?: string; project?: string | null }): Promise<SparkView> {
  const res = await fetch("/cc/sparks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
  if (!res.ok) throw new Error(await problemDetail(res));
  return res.json();
}
/** Edit any of title, note and project; refused while Dropped. Returns the Spark as stored. */
export async function editSpark(id: string, input: { title?: string; note?: string; project?: string | null }): Promise<SparkView> {
  const res = await fetch(`/cc/sparks/${encodeURIComponent(id)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
  if (!res.ok) throw new Error(await problemDetail(res));
  return res.json();
}
/** Drop, Set back to Captured or Restore. */
export async function setSparkStatus(id: string, to: "captured" | "dropped"): Promise<SparkView> {
  const res = await fetch(`/cc/sparks/${encodeURIComponent(id)}/status`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ to }) });
  if (!res.ok) throw new Error(await problemDetail(res));
  return res.json();
}
/** Records a Handoff from the stored Spark (after the Command Center copied its own text): the Handoff, the markdown and the Spark after it. */
export async function recordHandoff(id: string, input: { form: "markdown" } | { form: "agent_command"; agent: SparkAgent }): Promise<SparkHandoffResult> {
  const res = await fetch(`/cc/sparks/${encodeURIComponent(id)}/handoffs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
  if (!res.ok) throw new Error(await problemDetail(res));
  return res.json();
}
/** Delete a Dropped Spark and its Handoff history. */
export const deleteSpark = (id: string): Promise<void> => post(`/cc/sparks/${encodeURIComponent(id)}/delete`, undefined);
/** The `projects.json` roots a Spark's project is chosen from. */
export const projectRoots = async (): Promise<string[]> => (await getJson<{ projects: { root: string }[] }>("/cc/projects")).projects.map((p) => p.root);

export async function saveDraft(id: string, draft: Draft): Promise<void> {
  const res = await fetch(`/cc/rounds/${encodeURIComponent(id)}/draft`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(draft),
  });
  if (!res.ok) throw new Error(await problemDetail(res));
}

export async function agentRoster(): Promise<AgentView[]> {
  const res = await fetch("/cc/agents");
  if (!res.ok) throw new Error(await problemDetail(res));
  const body: { agents: AgentView[] } = await res.json();
  return body.agents;
}

export const forgetAgent = (id: string): Promise<void> => post(`/cc/agents/${encodeURIComponent(id)}/forget`, undefined);

/** Connect: whether a running omp holds the session now; rejects with the reason (and resume command) when none does. */
export const connectAgent = (id: string): Promise<void> => post(`/cc/agents/${encodeURIComponent(id)}/connect`, undefined);

async function postMessage(path: string, body: string): Promise<MessageResult> {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ body }) });
  if (!res.ok) throw new Error(await problemDetail(res));
  return res.json();
}

export const messageAgent = (id: string, body: string): Promise<MessageResult> => postMessage(`/cc/agents/${encodeURIComponent(id)}/message`, body);

/** Detect: running omp instances that are not on the roster (this Mac only). */
export const detectOmp = (): Promise<OmpDetection> => getJson("/cc/omp");

export const messageOmp = (pid: number, body: string): Promise<MessageResult> => postMessage(`/cc/omp/${pid}/message`, body);

export async function askAdvisor(id: string, input: { advisor: string; brief?: string }): Promise<AdvisorRunView> {
  const res = await fetch(`/cc/rounds/${encodeURIComponent(id)}/advisor`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await problemDetail(res));
  return res.json();
}

function logQuery(filter: LogFilter): URLSearchParams {
  const p = new URLSearchParams();
  if (filter.outcome !== undefined) p.set("outcome", filter.outcome);
  if (filter.type !== undefined) p.set("type", filter.type);
  if (filter.delivery !== undefined) p.set("delivery", filter.delivery);
  if (filter.set_by !== undefined) p.set("set_by", filter.set_by);
  if (filter.session_id !== undefined) p.set("session_id", filter.session_id);
  if (filter.callsign !== undefined) p.set("callsign", filter.callsign);
  if (filter.project !== undefined) p.set("project", filter.project);
  if (filter.from !== undefined) p.set("from", filter.from);
  if (filter.to !== undefined) p.set("to", filter.to);
  if (filter.q !== undefined) p.set("q", filter.q);
  if (filter.limit !== undefined) p.set("limit", String(filter.limit));
  if (filter.offset !== undefined) p.set("offset", String(filter.offset));
  return p;
}

export interface LogResponse {
  /** One page of the filtered log. */
  entries: LogEntry[];
  /** Every entry the filter matches, all pages together. */
  total: number;
  db_size_bytes: number;
}

const withQuery = (path: string, p: URLSearchParams): string => {
  const qs = p.toString();
  return qs ? `${path}?${qs}` : path;
};

export async function fetchLog(filter: LogFilter): Promise<LogResponse> {
  const res = await fetch(withQuery("/cc/log", logQuery(filter)));
  if (!res.ok) throw new Error(await problemDetail(res));
  return res.json();
}

/** The log's chip options: every callsign and project with an ended Round. */
export async function fetchLogFacets(): Promise<{ callsigns: string[]; projects: string[] }> {
  const res = await fetch("/cc/log/facets");
  if (!res.ok) throw new Error(await problemDetail(res));
  return res.json();
}

/** Matching entries per local day (`YYYY-MM-DD`) in the browser's time zone, for the calendar. */
export async function fetchLogDays(filter: LogFilter): Promise<Record<string, number>> {
  const p = logQuery(filter);
  p.set("tz", Intl.DateTimeFormat().resolvedOptions().timeZone);
  const res = await fetch(withQuery("/cc/log/days", p));
  if (!res.ok) throw new Error(await problemDetail(res));
  return res.json();
}

export const cancelAdvisor = (id: string): Promise<void> => post(`/cc/rounds/${encodeURIComponent(id)}/advisor/cancel`, undefined);

/** `/cc/log/export`'s URL for the current filter; a plain navigation triggers the download. */
export const logExportUrl = (filter: LogFilter): string => withQuery("/cc/log/export", logQuery(filter));
