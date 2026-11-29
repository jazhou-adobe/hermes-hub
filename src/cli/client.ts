import { HubError } from "../errors.ts";
import type { AnyAnswer, PendingStatus, Review, RevisionWarning } from "../schema/types.ts";
import { validateAnswer, validateRevisionAnswer, validateReview, type SessionRequest } from "../schema/validate.ts";
import { isProjectRecord, type ProjectStore } from "./skill.ts";

const WAIT_SECONDS = 25;
const UNREACHABLE_LIMIT_MS = 5 * 60_000;

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** `hub_unavailable` (transports spec): the message sends the Agent to the Skill's sandbox advice, `hermes-hub doctor`. */
function hubUnavailable(baseUrl: string): HubError {
  return new HubError(
    "hub_unavailable",
    `cannot reach the Hub at ${baseUrl}. Ask the Human to start it with \`hermes-hub start\`; from a sandbox, ask them to run \`hermes-hub doctor\` for the setting that lets hermes-hub reach it`,
  );
}

/** The Agent side of the HTTP API. Every failure surfaces as a HubError carrying the shared code. */
export class HubClient {
  private token: string | undefined;

  constructor(readonly baseUrl: string) {}

  /** `signal` aborts the request; its reason is rethrown as is, never as `hub_unavailable`. */
  private async request(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<Record<string, unknown>> {
    let res: Response;
    try {
      res = await fetch(this.baseUrl + path, {
        method,
        headers: {
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...(this.token ? { "Hermes-Session": this.token } : {}),
          // Advisor runs may not ask (delegation spec); the Hub refuses them by this header.
          ...(process.env.HERMES_ADVISOR ? { "Hermes-Advisor": process.env.HERMES_ADVISOR } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw hubUnavailable(this.baseUrl);
    }
    if (!res.ok) throw await this.toHubError(res);
    let data: unknown;
    try {
      data = await res.json();
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new HubError("internal", `the Hub sent HTTP ${res.status} without a JSON body`);
    }
    if (!isRecord(data)) throw new HubError("internal", `the Hub sent HTTP ${res.status} with a non-object body`);
    return data;
  }

  /** Converts a failed response's RFC 9457 problem body into a HubError carrying the stable `code`. */
  private async toHubError(res: Response): Promise<HubError> {
    let data: unknown;
    try {
      data = await res.json();
    } catch {
      return new HubError("internal", `the Hub sent HTTP ${res.status} without a JSON body`);
    }
    if (!isRecord(data)) return new HubError("internal", `the Hub sent HTTP ${res.status} with a non-object body`);
    const { code, detail, type: _type, title: _title, status: _status, ...extra } = data;
    return new HubError(typeof code === "string" ? code : "internal", typeof detail === "string" ? detail : `HTTP ${res.status}`, extra);
  }

  /** `POST /v1/sessions` with a detected identity (`detectSession`); the token lives in memory only. */
  async openSession(session: SessionRequest): Promise<void> {
    const res = await this.request("POST", "/v1/sessions", session);
    if (typeof res.token !== "string") throw new HubError("internal", "session response without a token");
    this.token = res.token;
  }

  /** `GET /v1/hub`: the Hub's version (it also lists the schemas and limits). */
  async hubVersion(): Promise<string> {
    const res = await this.request("GET", "/v1/hub");
    return typeof res.version === "string" ? res.version : "unknown";
  }

  async submit(round: unknown, supersedes?: string): Promise<{ round_id: string; url: string }> {
    if (supersedes !== undefined) {
      if (typeof round !== "object" || round === null || Array.isArray(round)) {
        throw new HubError("invalid_round", "the Round must be a JSON object");
      }
      round = { ...round, supersedes };
    }
    const res = await this.request("POST", "/v1/rounds", round);
    if (typeof res.round_id !== "string" || typeof res.url !== "string") {
      throw new HubError("internal", "submit response without round_id and url");
    }
    return { round_id: res.round_id, url: res.url };
  }

  /** `POST /v1/revisions` (design-review spec): one Revision of a Design Review. */
  async submitRevision(doc: unknown): Promise<{ round_id: string; url: string; design_review_id: string; revision: number; warnings: RevisionWarning[] }> {
    const res = await this.request("POST", "/v1/revisions", doc);
    if (typeof res.round_id !== "string" || typeof res.url !== "string" || typeof res.design_review_id !== "string" || typeof res.revision !== "number") {
      throw new HubError("internal", "submit response without round_id, url, design_review_id and revision");
    }
    const warnings = Array.isArray(res.warnings) ? (res.warnings as RevisionWarning[]) : [];
    return { round_id: res.round_id, url: res.url, design_review_id: res.design_review_id, revision: res.revision, warnings };
  }

  /** `GET /v1/design-reviews/:id` (design-review spec: `review show`). */
  async designReview(id: string): Promise<Review> {
    return asReview(await this.request("GET", `/v1/design-reviews/${encodeURIComponent(id)}`));
  }

  /** `POST /v1/design-reviews/:id/close` (design-review spec: `review close`). */
  async closeDesignReview(id: string): Promise<Review> {
    return asReview(await this.request("POST", `/v1/design-reviews/${encodeURIComponent(id)}/close`, {}));
  }

  async cancel(roundId: string): Promise<AnyAnswer> {
    return asAnswer(await this.request("POST", `/v1/rounds/${encodeURIComponent(roundId)}/cancel`, {}));
  }

  async inbox(limit = 50): Promise<AnyAnswer[]> {
    const res = await this.request("GET", `/v1/inbox?limit=${limit}`);
    if (!Array.isArray(res.answers)) throw new HubError("internal", "inbox response without answers");
    return res.answers.map(asAnswer);
  }

  /** `projects.json` kept by the running Hub in its own folder (`/v1/projects`), for `hermes-hub skill` and `doctor`. */
  projects(): ProjectStore {
    return {
      list: async () => {
        const res = await this.request("GET", "/v1/projects");
        if (!Array.isArray(res.projects)) throw new HubError("internal", "projects response without projects");
        return res.projects.filter(isProjectRecord);
      },
      record: async (project) => {
        await this.request("POST", "/v1/projects", project);
      },
      forget: async (root) => {
        await this.request("POST", "/v1/projects/forget", { root });
      },
    };
  }

  /** get, or wait when `waitSeconds` is given (1–55 s, the Hub's window): pending status or the Answer. */
  async round(roundId: string, waitSeconds?: number, signal?: AbortSignal): Promise<AnyAnswer | PendingStatus> {
    const query = waitSeconds === undefined ? "" : `?wait=${waitSeconds}`;
    const res = await this.request("GET", `/v1/rounds/${encodeURIComponent(roundId)}${query}`, undefined, signal);
    if (res.status !== "pending") return asAnswer(res);
    return { status: "pending", next_deadline: typeof res.next_deadline === "string" ? res.next_deadline : null };
  }

  /**
   * Long-polls until the Round ends. A lost connection is retried with backoff (the Round is safe in
   * the Hub); `hub_unavailable` only after 5 minutes without reaching it.
   */
  async waitForAnswer(roundId: string): Promise<AnyAnswer> {
    let unreachableSince: number | undefined;
    let backoffMs = 500;
    for (;;) {
      let res: AnyAnswer | PendingStatus;
      try {
        res = await this.round(roundId, WAIT_SECONDS);
      } catch (err) {
        if (!(err instanceof HubError && err.code === "hub_unavailable")) throw err;
        unreachableSince ??= Date.now();
        if (Date.now() - unreachableSince > UNREACHABLE_LIMIT_MS) throw err;
        await Bun.sleep(backoffMs);
        backoffMs = Math.min(backoffMs * 2, 10_000);
        continue;
      }
      unreachableSince = undefined;
      backoffMs = 500;
      if (!("status" in res)) return res;
    }
  }

  /**
   * events: streams the caller's Round endings and hands each one to `onAnswer`, in order. Resolves
   * once the connection closes; the caller decides whether to reconnect.
   */
  async watch(onAnswer: (answer: AnyAnswer) => void, signal?: AbortSignal): Promise<void> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/v1/events`, {
        headers: { ...(this.token ? { "Hermes-Session": this.token } : {}) },
        signal,
      });
    } catch {
      throw hubUnavailable(this.baseUrl);
    }
    if (!res.ok) throw await this.toHubError(res);
    if (!res.body) throw new HubError("internal", "the Hub sent /v1/events without a body");
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let boundary: number;
      while ((boundary = buffer.indexOf("\n\n")) !== -1) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        let event: string | undefined;
        let data: string | undefined;
        for (const line of block.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) data = line.slice(5).trim();
        }
        if (event === "round.ended" && data !== undefined) onAnswer(asAnswer(JSON.parse(data)));
      }
    }
  }
}

/** Validates against `hermes.answer/v1` or `/v2`, by the document's own `schema`. */
function asAnswer(doc: unknown): AnyAnswer {
  const v2 = isRecord(doc) && doc.schema === "hermes.answer/v2";
  const issues = v2 ? validateRevisionAnswer(doc) : validateAnswer(doc);
  if (issues.length) throw new HubError("internal", `the Hub returned an invalid Answer: ${JSON.stringify(issues)}`);
  return doc as AnyAnswer;
}

/** Validates `GET|POST /v1/design-reviews/…` responses against the `REVIEW` document. */
function asReview(doc: unknown): Review {
  const issues = validateReview(doc);
  if (issues.length) throw new HubError("internal", `the Hub returned an invalid Review: ${JSON.stringify(issues)}`);
  return doc as Review;
}
