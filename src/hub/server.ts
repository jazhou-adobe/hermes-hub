import type { BuildArtifact, Server } from "bun";
import { isAbsolute, join } from "node:path";
import { HTTP_STATUS, HubError } from "../errors.ts";
import { hubMcpHandler } from "../mcp/hub.ts";
import { realTimers, type Timers } from "../mcp/tools.ts";
import { CLONE_ROOT } from "../paths.ts";
import { hostAllowed, isLoopback, type RemoteAuth } from "./auth.ts";
import { fileProjects, isProjectRecord } from "../cli/skill.ts";
import type { AnyAnswer, Outcome } from "../schema/types.ts";
import { withStorageShim } from "./contents.ts";
import { SPARK_STATUSES, type Engine, type HubEvent, type LogFilter, type SparkFilter } from "./engine.ts";
import { noopLogger, type Logger } from "./log.ts";
import type { Notifier } from "./notify.ts";
import { Previews } from "./preview.ts";
import devCommandCenter from "../../web/index.html";

export const HEARTBEAT_MS = 15_000;
/**
 * The Command Center's CSP (security spec). `font-src data:`: Bun's CSS bundler inlines url() assets
 * under 128 KiB (every self-hosted font) as data: URLs. `frame-src http://<host>:*`: Preview proxy
 * ports are OS-assigned, so no per-port list is kept; `<host>` is the request's own host name.
 */
function commandCenterCsp(req: Request): string {
  const host = hostnameOf(req.headers.get("host") ?? "");
  return `default-src 'self'; img-src 'self' data:; font-src 'self' data:; frame-src 'self' http://${host}:*; frame-ancestors 'none'; base-uri 'none'`;
}

/** `192.168.1.20:4747` → `192.168.1.20`; `[::1]:4747` → `[::1]`. */
function hostnameOf(host: string): string {
  const colon = host.lastIndexOf(":");
  return colon > host.lastIndexOf("]") ? host.slice(0, colon) : host;
}
const JSON_TYPE = /^application\/json\s*(;|$)/i;

function problem(err: HubError): Response {
  const status = HTTP_STATUS[err.code] ?? 500;
  return new Response(
    JSON.stringify({
      type: `https://hermes-hub.local/errors/${err.code}`,
      title: err.code,
      status,
      detail: err.message,
      code: err.code,
      ...err.extra,
    }),
    { status, headers: { "Content-Type": "application/problem+json" } },
  );
}

/**
 * Browser guard (security spec): Host allowlist against DNS rebinding (loopback names, IP literals and
 * this machine's own name), same-origin and Fetch-Metadata checks against cross-site requests, and
 * JSON-only state changes. Requests without an Origin (CLI, shim, curl) pass the Origin check.
 * `page`: a Command Center page, which a link on another site may open top-level.
 */
function guard(req: Request, port: number, page: boolean): void {
  const host = req.headers.get("host");
  if (!hostAllowed(host, port)) throw new HubError("forbidden", "Host not allowed");
  const origin = req.headers.get("origin");
  if (origin !== null && origin !== `http://${host}`) throw new HubError("forbidden", "cross-origin request refused");
  // A Command Center page may be opened top-level from a link on another site: a GET that becomes the document.
  const topLevel = page && req.method === "GET" && req.headers.get("sec-fetch-mode") === "navigate" && req.headers.get("sec-fetch-dest") === "document";
  if (req.headers.get("sec-fetch-site") === "cross-site" && !topLevel) throw new HubError("forbidden", "cross-site request refused");
  if (req.method !== "GET" && req.method !== "HEAD" && !JSON_TYPE.test(req.headers.get("content-type") ?? "")) {
    throw new HubError("forbidden", "state-changing requests must be application/json");
  }
}

/** Where the Hub listens and how it lets other machines in (security spec). */
export interface Network {
  /** The bind address: `127.0.0.1` keeps the Hub on this Mac, `0.0.0.0` opens it to the network. */
  hostname: string;
  /** Basic auth for requests that don't come from loopback. */
  auth: RemoteAuth;
}

const REMOTE_REALM = 'Basic realm="Hermes Hub", charset="UTF-8"';

/**
 * Headers on every `/r/*` response, 404s included (revision-contents spec §4): an opaque origin even
 * when opened top-level, CORS for the design's own subresources, and no token in Referer.
 */
const REVISION_HEADERS = {
  "Content-Security-Policy": "sandbox allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox; frame-ancestors 'self'",
  "Access-Control-Allow-Origin": "*",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
} as const;

function revisionResponse(status: number, body: BodyInit | null, contentType = "text/plain; charset=utf-8", extra: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { ...REVISION_HEADERS, "Content-Type": contentType, ...extra } });
}

type Handler<P extends string> = (req: Bun.BunRequest<P>, server: Server<undefined>) => Response | Promise<Response>;

async function jsonBody(req: Request, code: string): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    throw new HubError(code, "the body must be JSON");
  }
}

function onlyThisMac(req: Request, server: Server<undefined>): void {
  if (!isLoopback(server.requestIP(req)?.address)) throw new HubError("forbidden", "Messages to Agents are sent only from the Hub's own Mac");
}

function forbidAdvisor(req: Request): void {
  if (req.headers.has("Hermes-Advisor")) throw new HubError("advisor_cannot_ask", "an Advisor run cannot ask the Human");
}

/** A Server-Sent Events response fed by `start`, with a comment heartbeat every `heartbeatMs`. */
export function sse(
  req: Request,
  server: Server<undefined>,
  start: (send: (event: string, data: unknown, id?: string) => void) => () => void,
  heartbeatMs = HEARTBEAT_MS,
) {
  server.timeout(req, 0);
  let stop = () => {};
  const stream = new ReadableStream<string>({
    start(controller) {
      const send = (event: string, data: unknown, id?: string) =>
        controller.enqueue(`${id === undefined ? "" : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      const heartbeat = setInterval(() => controller.enqueue(": heartbeat\n\n"), heartbeatMs);
      const unsubscribe = start(send);
      stop = () => {
        clearInterval(heartbeat);
        unsubscribe();
      };
      req.signal.addEventListener("abort", () => {
        stop();
        controller.close();
      });
    },
    cancel: () => stop(),
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store" } });
}

/**
 * The Command Center, bundled from source at start. Serving the bundle ourselves (rather than as a
 * route-level HTML import) lets the browser guard and the CSP cover every UI response.
 */
async function buildCommandCenter(): Promise<{ index: BuildArtifact; assets: Map<string, BuildArtifact> }> {
  const build = await Bun.build({
    entrypoints: [join(CLONE_ROOT, "web/index.html")],
    minify: true,
    publicPath: "/assets/",
    naming: { entry: "[name]-[hash].[ext]", chunk: "[name]-[hash].[ext]", asset: "[name]-[hash].[ext]" },
    define: { "process.env.NODE_ENV": '"production"' },
  });
  if (!build.success) throw new AggregateError(build.logs, "the Command Center failed to build");
  const index = build.outputs.find((o) => o.path.endsWith(".html"))!;
  const assets = new Map(build.outputs.filter((o) => o !== index).map((o) => [o.path.replace(/^\.\//, ""), o]));
  return { index, assets };
}

const OUTCOMES: Record<Outcome, true> = { answered: true, dismissed: true, redirected: true, expired: true, cancelled: true };
function isOutcome(v: string): v is Outcome {
  return v in OUTCOMES;
}

/** `GET /cc/sparks?status=&project=&q=`: `status` may repeat (unknown values are ignored); `project=none` is no project. */
function parseSparkFilter(url: URL): SparkFilter {
  const p = url.searchParams;
  const filter: SparkFilter = {};
  if (p.has("status")) filter.status = SPARK_STATUSES.filter((s) => p.getAll("status").includes(s));
  const project = p.get("project");
  if (project !== null && project !== "") filter.project = project === "none" ? null : project;
  const q = p.get("q");
  if (q !== null && q.trim() !== "") filter.q = q;
  return filter;
}

/** Reads the answered log's filter chips and search box from query params (answered-log spec). */
function parseLogFilter(url: URL): LogFilter {
  const p = url.searchParams;
  const filter: LogFilter = {};
  const outcome = p.get("outcome");
  if (outcome !== null && isOutcome(outcome)) filter.outcome = outcome;
  const type = p.get("type");
  if (type === "round" || type === "revision") filter.type = type;
  const delivery = p.get("delivery");
  if (delivery === "delivered" || delivery === "not_picked_up") filter.delivery = delivery;
  const setBy = p.get("set_by");
  if (setBy === "human" || setBy === "policy" || setBy === "advisor") filter.set_by = setBy;
  const sessionId = p.get("session_id");
  if (sessionId !== null) filter.session_id = sessionId;
  const callsign = p.get("callsign");
  if (callsign !== null) filter.callsign = callsign;
  const project = p.get("project");
  if (project !== null) filter.project = project;
  const from = p.get("from");
  if (from !== null) filter.from = from;
  const to = p.get("to");
  if (to !== null) filter.to = to;
  const q = p.get("q");
  if (q !== null && q !== "") filter.q = q;
  const limit = p.get("limit");
  if (limit !== null && /^\d+$/.test(limit)) filter.limit = Number(limit);
  const offset = p.get("offset");
  if (offset !== null && /^\d+$/.test(offset)) filter.offset = Number(offset);
  return filter;
}

export async function startServer(
  engine: Engine,
  port: number,
  logger: Logger = noopLogger,
  /** The macOS fallback (hub-operations spec); it needs to know whether a Command Center tab is open. */
  notifier?: Notifier,
  /** Bounds `/mcp`'s blocking waits; tests pass fake timers. */
  mcpTimers: Timers = realTimers,
  /** Omitted: loopback only, as in tests. */
  network?: Network,
): Promise<Server<undefined>> {
  const session = (req: Request) => engine.sessionFor(req.headers.get("Hermes-Session"));
  const development = process.env.NODE_ENV === "development";

  /** Runs the guard, maps HubErrors to RFC 9457 problems (anything else is a 500), logs, and adds nosniff. */
  function handle<P extends string>(fn: Handler<P>, page = false): Handler<P> {
    return async (req, server) => {
      const path = new URL(req.url).pathname;
      const started = performance.now();
      let res: Response;
      try {
        // Another machine must pass Basic auth first; this Mac never does (security spec).
        if (!isLoopback(server.requestIP(req)?.address)) {
          const verdict = network ? await network.auth.check(req.headers.get("authorization")) : "no_password";
          if (verdict === "no_password") {
            throw new HubError("forbidden", "remote access is off until a password is set: run hermes-hub password on the Hub's Mac");
          }
          if (verdict === "denied") throw new HubError("auth_required", "sign in with the Hub's remote username and password");
        }
        guard(req, server.port!, page);
        res = await fn(req, server);
      } catch (err) {
        const hubErr = err instanceof HubError ? err : new HubError("internal", "internal error");
        if (!(err instanceof HubError)) {
          logger.log("error", "http.error", { method: req.method, path, error: err instanceof Error ? err.message : String(err) });
        }
        res = problem(hubErr);
        // The browser shows its sign-in sheet for this header (iPad Safari included).
        if (hubErr.code === "auth_required") res.headers.set("WWW-Authenticate", REMOTE_REALM);
      }
      logger.log("info", "http.request", { method: req.method, path, status: res.status, duration_ms: Math.round(performance.now() - started) });
      res.headers.set("X-Content-Type-Options", "nosniff");
      return res;
    };
  }

  /** Per-tab presence tickets (security spec rule 5); they live until the Hub restarts. */
  const tickets = new Set<string>();

  const mcp = hubMcpHandler(engine, mcpTimers);
  /** `/mcp` behind the browser guard (security spec). A tool call may block for 50 s, past Bun's idle timeout. */
  const mcpRoute = handle((req, server) => {
    server.timeout(req, 0);
    return mcp.fetch(req);
  });

  let ui: Record<string, unknown>;
  if (development) {
    // Bun's HTML import with hot reload; it resolves bundled asset URLs against the cwd.
    // The guard and CSP do not cover these UI routes in development.
    process.chdir(CLONE_ROOT);
    ui = {
      "/": devCommandCenter,
      "/rounds/:id": devCommandCenter,
      "/log": devCommandCenter,
      "/agents": devCommandCenter,
      "/settings": devCommandCenter,
      "/reviews": devCommandCenter,
      "/reviews/:id": devCommandCenter,
      "/sparks": devCommandCenter,
      "/sparks/:id": devCommandCenter,
    };
  } else {
    const { index, assets } = await buildCommandCenter();
    const page = handle((req) => new Response(index, { headers: { "Content-Type": index.type, "Content-Security-Policy": commandCenterCsp(req) } }), true);
    ui = {
      "/": { GET: page },
      "/rounds/:id": { GET: page },
      "/log": { GET: page },
      "/agents": { GET: page },
      "/settings": { GET: page },
      "/reviews": { GET: page },
      "/reviews/:id": { GET: page },
      "/sparks": { GET: page },
      "/sparks/:id": { GET: page },
      "/assets/:file": {
        GET: handle<"/assets/:file">((req) => {
          const asset = assets.get(req.params.file);
          if (!asset) throw new HubError("not_found", "no such asset");
          return new Response(asset, { headers: { "Content-Type": asset.type, "Cache-Control": "public, max-age=31536000, immutable" } });
        }),
      },
    };
  }

  // Dev-server sources (revision-contents spec §7): one Preview port per dev server, following the Hub's host.
  const previews = new Previews({
    hostname: network?.hostname ?? "127.0.0.1",
    hubPort: () => server.port!,
    remoteAllowed: async () => network !== undefined && (await network.auth.check(null)) !== "no_password",
    onGeneration: (upstream, generation) => engine.previewChanged(upstream, generation),
    logger,
  });
  // A new Revision may leave a dev server unused: its port closes.
  const unsubscribe = engine.subscribe((e) => {
    if (e.type === "round.created" || e.type === "round.superseded") previews.sweep(engine.previewOrigins());
  });

  const server: Server<undefined> = Bun.serve({
    hostname: network?.hostname ?? "127.0.0.1",
    port,
    development,
    routes: {
      ...ui,

      // Agent API (transports spec)
      "/v1/hub": { GET: handle(() => Response.json(engine.hubInfo())) },
      "/v1/revisions": {
        POST: handle(async (req) => {
          forbidAdvisor(req);
          const s = session(req);
          const text = await req.text();
          let doc: unknown;
          try {
            doc = JSON.parse(text);
          } catch {
            throw new HubError("invalid_round", "the body must be JSON");
          }
          return Response.json(await engine.submitRevision(s, doc, Buffer.byteLength(text)), { status: 201 });
        }),
      },
      "/v1/design-reviews/:id": {
        GET: handle<"/v1/design-reviews/:id">((req) => {
          session(req);
          return Response.json(engine.reviewOf(req.params.id));
        }),
      },
      "/v1/design-reviews/:id/close": {
        POST: handle<"/v1/design-reviews/:id/close">((req) => {
          session(req);
          return Response.json(engine.closeDesignReview(req.params.id));
        }),
      },
      "/v1/sessions": {
        POST: handle(async (req) => {
          forbidAdvisor(req);
          return Response.json(engine.upsertSession(await jsonBody(req, "invalid_round")));
        }),
      },
      "/v1/rounds": {
        POST: handle(async (req) => {
          forbidAdvisor(req);
          const s = session(req);
          const text = await req.text();
          let doc: unknown;
          try {
            doc = JSON.parse(text);
          } catch {
            throw new HubError("invalid_round", "the body must be JSON");
          }
          const { replay, ...res } = engine.submit(s, doc, Buffer.byteLength(text));
          return Response.json(res, { status: replay ? 200 : 201 });
        }),
      },
      "/v1/rounds/:id": {
        GET: handle<"/v1/rounds/:id">(async (req, server) => {
          const s = session(req);
          const wait = new URL(req.url).searchParams.get("wait");
          if (wait === null) return Response.json(engine.get(s, req.params.id));
          server.timeout(req, 0);
          const seconds = Math.min(55, Math.max(1, Number(wait) || 1));
          return Response.json(await engine.wait(s, req.params.id, seconds, req.signal));
        }),
      },
      "/v1/rounds/:id/cancel": {
        POST: handle<"/v1/rounds/:id/cancel">((req) => Response.json(engine.cancel(session(req), req.params.id))),
      },
      "/v1/inbox": {
        GET: handle((req) => {
          const limit = Math.min(200, Math.max(1, Number(new URL(req.url).searchParams.get("limit")) || 50));
          return Response.json({ answers: engine.inbox(session(req), limit) });
        }),
      },
      "/v1/events": {
        GET: handle((req, server) => {
          const s = session(req);
          const header = req.headers.get("Last-Event-ID");
          const parsed = header === null ? NaN : Number(header);
          const cursor = Number.isFinite(parsed) ? parsed : null;
          return sse(req, server, (send) => {
            for (const { id, answer } of engine.eventsSince(s, cursor)) send("round.ended", answer, String(id));
            return engine.subscribe((e: HubEvent) => {
              if (e.type !== "round.ended") return;
              let answer: AnyAnswer;
              try {
                const result = engine.get(s, e.round_id);
                if (!("outcome" in result)) return; // defensive: it just ended, so this should never be pending
                answer = result;
              } catch {
                return; // another session's Round
              }
              send("round.ended", answer, String(engine.eventCursor(e.round_id)));
            });
          });
        }),
      },

      // projects.json in the Hub's own folder, for `hermes-hub skill` and `doctor` run without HERMES_HUB_HOME (hub-skill spec)
      "/v1/projects": {
        GET: handle(async () => Response.json({ projects: await fileProjects().list() })),
        POST: handle(async (req) => {
          const body = await jsonBody(req, "invalid_project");
          if (!isProjectRecord(body) || !isAbsolute(body.root)) {
            throw new HubError("invalid_project", "expected {root: absolute path, committed: boolean}");
          }
          await fileProjects().record({ root: body.root, committed: body.committed });
          return Response.json({ ok: true });
        }),
      },
      "/v1/projects/forget": {
        POST: handle(async (req) => {
          const body = await jsonBody(req, "invalid_project");
          const root = body && typeof body === "object" && "root" in body ? body.root : undefined;
          if (typeof root !== "string") throw new HubError("invalid_project", "expected {root}");
          await fileProjects().forget(root);
          return Response.json({ ok: true });
        }),
      },

      // MCP over Streamable HTTP (transports spec); the stdio shim `hermes-hub mcp` is the default door.
      "/mcp": { POST: mcpRoute, GET: mcpRoute },

      // Command Center endpoints (internal; never documented to Agents)
      "/cc/rounds": { GET: handle(() => Response.json({ rounds: engine.feed() })) },
      "/cc/rounds/:id": { GET: handle<"/cc/rounds/:id">((req) => Response.json(engine.roundDetail(req.params.id))) },
      "/cc/rounds/:id/draft": {
        PUT: handle<"/cc/rounds/:id/draft">(async (req) => {
          engine.saveDraft(req.params.id, await jsonBody(req, "invalid_answer"));
          return Response.json({ ok: true });
        }),
      },
      "/cc/design-reviews": { GET: handle(() => Response.json({ reviews: engine.reviewList() })) },
      "/cc/design-reviews/:id": {
        GET: handle<"/cc/design-reviews/:id">((req) => Response.json(engine.reviewViewer(req.params.id))),
      },
      "/cc/design-reviews/:id/close": {
        POST: handle<"/cc/design-reviews/:id/close">((req) => Response.json(engine.closeDesignReview(req.params.id, "human"))),
      },
      "/cc/design-reviews/:id/delete": {
        POST: handle<"/cc/design-reviews/:id/delete">((req) => Response.json(engine.deleteDesignReview(req.params.id))),
      },
      "/cc/design-reviews/:id/comment-drafts": {
        PUT: handle<"/cc/design-reviews/:id/comment-drafts">(async (req) => {
          engine.saveCommentDrafts(req.params.id, await jsonBody(req, "invalid_answer"));
          return Response.json({ ok: true });
        }),
      },
      // Sparks (sparks spec): the Human's own ideas, only ever read and written from the Command Center.
      "/cc/sparks": {
        GET: handle((req) => Response.json(engine.sparkList(parseSparkFilter(new URL(req.url))))),
        POST: handle(async (req) => {
          const body = await jsonBody(req, "invalid_spark");
          const roots = (await fileProjects().list()).map((p) => p.root);
          return Response.json(engine.captureSpark(body, roots), { status: 201 });
        }),
      },
      "/cc/sparks/:id": {
        GET: handle<"/cc/sparks/:id">((req) => Response.json(engine.spark(req.params.id))),
        PATCH: handle<"/cc/sparks/:id">(async (req) => {
          const body = await jsonBody(req, "invalid_spark");
          const roots = (await fileProjects().list()).map((p) => p.root);
          return Response.json(engine.editSpark(req.params.id, body, roots));
        }),
      },
      "/cc/sparks/:id/status": {
        POST: handle<"/cc/sparks/:id/status">(async (req) => Response.json(engine.setSparkStatus(req.params.id, await jsonBody(req, "invalid_spark")))),
      },
      "/cc/sparks/:id/handoffs": {
        POST: handle<"/cc/sparks/:id/handoffs">(async (req) =>
          Response.json(engine.handOffSpark(req.params.id, await jsonBody(req, "invalid_spark")), { status: 201 }),
        ),
      },
      "/cc/sparks/:id/delete": {
        POST: handle<"/cc/sparks/:id/delete">((req) => Response.json(engine.deleteSpark(req.params.id))),
      },
      // The projects.json roots for a Spark's project select, read fresh (the file /v1/projects serves the CLI).
      "/cc/projects": {
        GET: handle(async () => Response.json({ projects: await fileProjects().list() })),
      },
      // The frame URL for a dev-server Revision (revision-contents spec §7): a POST, because it opens a port and mints a token.
      "/cc/previews": {
        POST: handle(async (req) => {
          const body = await jsonBody(req, "invalid_answer");
          const { round_id, to } = (body ?? {}) as { round_id?: unknown; to?: unknown };
          if (typeof round_id !== "string" || (to !== undefined && typeof to !== "string")) {
            throw new HubError("invalid_answer", "expected {round_id, to?}");
          }
          const target = engine.previewTarget(round_id, to);
          const port = previews.open(target.upstream);
          const origin = `http://${hostnameOf(req.headers.get("host")!)}:${port}`;
          return Response.json({
            origin,
            up: await previews.reachable(target.upstream),
            enter_url: `${origin}/__hermes/enter?t=${previews.mint()}&to=${encodeURIComponent(target.to)}`,
            generation: previews.generation(target.upstream),
          });
        }),
      },
      "/cc/rounds/:id/send": {
        POST: handle<"/cc/rounds/:id/send">(async (req) => {
          const input = await jsonBody(req, "invalid_answer");
          const id = req.params.id;
          return Response.json(engine.isRevision(id) ? engine.sendRevision(id, input) : engine.send(id, input));
        }),
      },
      "/cc/rounds/:id/dismiss": {
        POST: handle<"/cc/rounds/:id/dismiss">(async (req) =>
          Response.json(engine.dismiss(req.params.id, await jsonBody(req, "invalid_answer"))),
        ),
      },
      "/cc/rounds/:id/redirect": {
        POST: handle<"/cc/rounds/:id/redirect">(async (req) =>
          Response.json(engine.redirect(req.params.id, await jsonBody(req, "invalid_answer"))),
        ),
      },
      "/cc/rounds/:id/remove": {
        POST: handle<"/cc/rounds/:id/remove">((req) => {
          engine.removeFromFeed(req.params.id);
          return Response.json({ ok: true });
        }),
      },
      "/cc/agents": { GET: handle(() => Response.json({ agents: engine.roster() })) },
      "/cc/agents/:id/forget": {
        POST: handle<"/cc/agents/:id/forget">((req) => {
          engine.forget(req.params.id);
          return Response.json({ ok: true });
        }),
      },
      // Messages go only from this Mac: they put text into a coding agent that runs tools (agent-identity spec: Messages).
      "/cc/agents/:id/connect": {
        POST: handle<"/cc/agents/:id/connect">(async (req, server) => {
          onlyThisMac(req, server);
          return Response.json(await engine.connectAgent(req.params.id));
        }),
      },
      "/cc/agents/:id/message": {
        POST: handle<"/cc/agents/:id/message">(async (req, server) => {
          onlyThisMac(req, server);
          return Response.json(await engine.messageAgent(req.params.id, await jsonBody(req, "invalid_message")));
        }),
      },
      "/cc/omp": {
        GET: handle(async (req, server) => {
          onlyThisMac(req, server);
          return Response.json(await engine.detectOmp());
        }),
      },
      "/cc/omp/:pid/message": {
        POST: handle<"/cc/omp/:pid/message">(async (req, server) => {
          onlyThisMac(req, server);
          const pid = Number(req.params.pid);
          if (!Number.isSafeInteger(pid) || pid <= 0) throw new HubError("not_found", `no omp with pid ${req.params.pid}`);
          return Response.json(await engine.messageOmp(pid, await jsonBody(req, "invalid_message")));
        }),
      },
      "/cc/settings": {
        GET: handle(() => Response.json(engine.settings())),
        PUT: handle(async (req) => Response.json(engine.updateSettings(await jsonBody(req, "invalid_settings")))),
      },
      "/cc/config": {
        GET: handle(() => {
          const { status, config } = engine.configInfo();
          return Response.json({
            status,
            port: config.port,
            log_level: config.log_level,
            limits: config.limits,
            backups: config.backups,
            advisors: config.advisors,
            auto_ask: config.autoAsk,
            storage: engine.storage(),
            macos_fallback: notifier !== undefined,
          });
        }),
      },
      "/cc/notifications/permission": {
        POST: handle(async (req) => {
          const body = (await jsonBody(req, "invalid_settings")) as { permission?: unknown };
          if (body.permission !== "granted" && body.permission !== "denied" && body.permission !== "default") {
            throw new HubError("invalid_settings", "permission must be granted, denied or default");
          }
          notifier?.setBrowserPermission(body.permission);
          return Response.json({ ok: true });
        }),
      },
      "/cc/rounds/:id/advisor": {
        POST: handle<"/cc/rounds/:id/advisor">(async (req) => {
          const body = (await jsonBody(req, "invalid_answer")) as { advisor?: unknown; brief?: unknown };
          if (typeof body.advisor !== "string" || !body.advisor) {
            throw new HubError("invalid_answer", "advisor is required");
          }
          const brief = typeof body.brief === "string" && body.brief.trim() ? body.brief : undefined;
          return Response.json(engine.askAdvisor(req.params.id, body.advisor, brief, "manual"));
        }),
      },
      "/cc/rounds/:id/advisor/cancel": {
        POST: handle<"/cc/rounds/:id/advisor/cancel">((req) => {
          engine.cancelAdvisor(req.params.id);
          return Response.json({ ok: true });
        }),
      },
      "/cc/log": {
        GET: handle((req) => {
          const filter = parseLogFilter(new URL(req.url));
          return Response.json({ entries: engine.log(filter), total: engine.logTotal(filter), db_size_bytes: engine.dbSizeBytes() });
        }),
      },
      "/cc/log/facets": {
        GET: handle(() => Response.json(engine.logFacets())),
      },
      "/cc/log/days": {
        // `tz` is the browser's IANA zone, so each count lands on the same local day as the List's day groups.
        GET: handle((req) => {
          const url = new URL(req.url);
          return Response.json(engine.logDays(parseLogFilter(url), url.searchParams.get("tz") ?? "UTC"));
        }),
      },
      "/cc/log/export": {
        GET: handle((req) => {
          const filter = parseLogFilter(new URL(req.url));
          const date = new Date().toISOString().slice(0, 10);
          return Response.json(engine.exportLog(filter), {
            headers: { "Content-Disposition": `attachment; filename="hermes-log-${date}.json"` },
          });
        }),
      },
      "/cc/events/ticket": {
        // A tab sends the ticket it holds; a known one comes back so reconnects reuse it, else a fresh one.
        POST: handle(async (req) => {
          const { ticket } = ((await req.json().catch(() => null)) ?? {}) as { ticket?: unknown };
          if (typeof ticket === "string" && tickets.has(ticket)) return Response.json({ ticket });
          const fresh = `hht_${crypto.randomUUID().replaceAll("-", "")}`;
          tickets.add(fresh);
          return Response.json({ ticket: fresh });
        }),
      },
      "/cc/events": {
        // Only a stream with a valid ticket counts as an open tab; any other still gets the events.
        GET: handle((req, server) =>
          sse(req, server, (send) => {
            send("hello", { server_time: new Date().toISOString() });
            const ticket = new URL(req.url).searchParams.get("t");
            const closed = ticket !== null && tickets.has(ticket) ? notifier?.clientOpened() : undefined;
            const unsubscribe = engine.subscribe((e: HubEvent) => send(e.type, e));
            return () => {
              closed?.();
              unsubscribe();
            };
          }),
        ),
      },

      // Stored Revision Contents (revision-contents spec §4): no Basic auth (the path token is the
      // credential; an opaque frame never sends one) and no Origin check (its requests carry
      // `Origin: null`), but the Host allowlist, and refused while remote access is off.
      "/r/*": async (req, server) => {
        const path = new URL(req.url).pathname;
        let res: Response;
        if (!hostAllowed(req.headers.get("host"), server.port!)) {
          res = revisionResponse(403, "Host not allowed");
        } else if (!isLoopback(server.requestIP(req)?.address) && (!network || (await network.auth.check(null)) === "no_password")) {
          res = revisionResponse(403, "remote access is off until a password is set");
        } else if (req.method !== "GET" && req.method !== "HEAD") {
          res = revisionResponse(405, "method not allowed", undefined, { Allow: "GET, HEAD" });
        } else {
          const match = /^\/r\/([A-Za-z0-9_-]+)\/(.*)$/.exec(path);
          let found: { file: string; content_type: string } | null = null;
          if (match) {
            try {
              found = engine.revisionFile(match[1]!, decodeURIComponent(match[2]!));
            } catch {
              found = null; // a malformed percent-escape names no file
            }
          }
          if (!found) {
            res = revisionResponse(404, "not found");
          } else {
            const cache = { "Cache-Control": "private, max-age=31536000, immutable" };
            const bytes = await Bun.file(found.file).bytes();
            const body = found.content_type.startsWith("text/html") ? withStorageShim(bytes) : bytes;
            res = revisionResponse(200, req.method === "HEAD" ? null : body, found.content_type, { ...cache, "Content-Length": String(body.byteLength) });
          }
        }
        logger.log("info", "http.request", { method: req.method, path: "/r/…", status: res.status });
        return res;
      },
    },
    fetch: handle(() => {
      throw new HubError("not_found", "no such endpoint");
    }),
  });
  // Preview ports close with the Hub.
  const stop = server.stop.bind(server);
  server.stop = (closeActiveConnections?: boolean) => {
    unsubscribe();
    previews.closeAll();
    return stop(closeActiveConnections);
  };
  return server;
}
