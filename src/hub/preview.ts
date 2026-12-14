/**
 * The Preview proxy (revision-contents spec §7, security spec): one OS-assigned port per dev-server
 * origin, inside the Hub process. It mounts the dev server at the root of its own origin, rewrites
 * headers only (bodies stream through untouched), bridges HMR websockets, counts HMR generations, and
 * carries the Hub's guard itself, because rewriting Host and Origin switches off the dev servers' own.
 */
import type { Server, ServerWebSocket } from "bun";
import { hostAllowed, isLoopback } from "./auth.ts";
import { noopLogger, type Logger } from "./log.ts";

/** The cookie the preview port hands a remote device for its one-time token. */
export const PREVIEW_COOKIE = "hermes_preview";
const TOKEN_TTL_MS = 60_000;
const REACHABLE_MS = 2_000;
/** HMR messages that mean "the design changed": Vite `update`/`full-reload`, Turbopack `built`. */
const CHANGE_MESSAGES = new Set(["update", "full-reload", "built"]);
const HOP_BY_HOP_REQUEST = ["connection", "keep-alive", "te", "upgrade", "proxy-connection", "transfer-encoding"];
const HOP_BY_HOP_RESPONSE = ["transfer-encoding", "connection", "keep-alive"];

export interface PreviewOptions {
  /** The Hub's bind address: previews follow it, so `host = "127.0.0.1"` keeps them on this Mac. */
  hostname: string;
  /** The Hub's port, the only frame-ancestor a preview accepts. */
  hubPort: () => number;
  /** Whether remote access is on at all (a password is set); remote requests get 403 while it is off. */
  remoteAllowed: () => Promise<boolean>;
  /** A dev server's HMR generation moved (the Command Center stamps feedback with it). */
  onGeneration?: (upstream: string, generation: number) => void;
  logger?: Logger;
}

interface Bridge {
  path: string;
  protocols: string[];
  cookie: string | null;
  upstream: Listener;
  up?: WebSocket;
  queue: (string | Buffer)[];
  /** The listener's generation when this socket opened, and the changes it has seen since. */
  base: number;
  seen: number;
}

interface Listener {
  /** `http://127.0.0.1:5173`: the dev server's origin, as the Revision named it. */
  upstream: string;
  /** `localhost:5173`: what the dev server is told it is (Vite allowedHosts, Next allowed origins). */
  localHost: string;
  server: Server<Bridge>;
  generation: number;
}

const cookieValue = (header: string | null, name: string): string | null =>
  header
    ?.split(/;\s*/)
    .find((c) => c.startsWith(`${name}=`))
    ?.slice(name.length + 1) ?? null;

/** `to` stays on the preview origin: a path, never `//host` or a scheme. */
export function isLocalPath(to: string): boolean {
  return to.startsWith("/") && !to.startsWith("//") && !to.startsWith("/\\");
}

function text(status: number, body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff", ...headers } });
}

const NOT_RESPONDING = (upstream: string) =>
  new Response(
    `<!doctype html><meta charset="utf-8"><title>Dev server not responding</title><p>Dev server not responding: ${upstream.replace(/[<&]/g, "")}</p>`,
    { status: 502, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
  );

export class Previews {
  private readonly listeners = new Map<string, Listener>();
  /** One-time enter tokens and their expiry. */
  private readonly tokens = new Map<string, number>();
  /** Valid `hermes_preview` cookie values; cookies ignore ports, so one is good on every preview port. */
  private readonly sessions = new Set<string>();
  private readonly logger: Logger;

  constructor(private readonly options: PreviewOptions) {
    this.logger = options.logger ?? noopLogger;
  }

  /** The preview port for a dev-server origin, opened on first use. */
  open(upstream: string): number {
    const existing = this.listeners.get(upstream);
    if (existing) return existing.server.port!;
    const port = new URL(upstream).port;
    const listener: Listener = { upstream, localHost: `localhost:${port}`, generation: 0, server: undefined as never };
    listener.server = Bun.serve<Bridge>({
      hostname: this.options.hostname,
      port: 0,
      // Next's first compile of a route can take longer than Bun's 10 s default.
      idleTimeout: 255,
      fetch: (req, server) => this.handle(listener, req, server),
      websocket: {
        open: (ws) => this.bridgeOpen(ws),
        message: (ws, msg) => {
          const up = ws.data.up;
          if (up?.readyState === WebSocket.OPEN) up.send(msg as string | Uint8Array<ArrayBuffer>);
          else ws.data.queue.push(msg);
        },
        close: (ws) => ws.data.up?.close(),
      },
    });
    this.listeners.set(upstream, listener);
    this.logger.log("info", "preview.opened", { port: listener.server.port });
    return listener.server.port!;
  }

  /** A one-time token for `/__hermes/enter` (128 bits, 60 s). */
  mint(): string {
    const now = Date.now();
    for (const [t, expires] of this.tokens) if (expires <= now) this.tokens.delete(t);
    const token = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url");
    this.tokens.set(token, now + TOKEN_TTL_MS);
    return token;
  }

  generation(upstream: string): number {
    return this.listeners.get(upstream)?.generation ?? 0;
  }

  /**
   * Whether the dev server accepts connections (`up` in `POST /cc/previews`). A TCP connect, not a
   * request: a first compile can keep a page waiting for seconds while the server is plainly up.
   */
  async reachable(upstream: string): Promise<boolean> {
    const url = new URL(upstream);
    const hostname = url.hostname.replace(/^\[|\]$/g, "");
    const connected = Bun.connect({ hostname, port: Number(url.port), socket: { data() {}, open(s) { s.end(); } } }).then(
      () => true,
      () => false,
    );
    const timedOut = new Promise<boolean>((resolve) => setTimeout(resolve, REACHABLE_MS, false));
    return Promise.race([connected, timedOut]);
  }

  /** Closes the ports of origins no Design Review's latest Revision uses any more. */
  sweep(keep: ReadonlySet<string>): void {
    for (const [upstream, l] of this.listeners) {
      if (keep.has(upstream)) continue;
      this.listeners.delete(upstream);
      void l.server.stop(true);
      this.logger.log("info", "preview.closed", { port: l.server.port });
    }
  }

  closeAll(): void {
    this.sweep(new Set());
  }

  private async handle(l: Listener, req: Request, server: Server<Bridge>): Promise<Response | undefined> {
    const url = new URL(req.url);
    const host = req.headers.get("host");
    if (!hostAllowed(host, server.port!)) return text(403, "Host not allowed");
    const origin = req.headers.get("origin");
    if (origin !== null && origin !== `http://${host}`) return text(403, "cross-origin request refused");
    if (req.headers.get("sec-fetch-site") === "cross-site") return text(403, "cross-site request refused");
    const remote = !isLoopback(server.requestIP(req)?.address);
    if (remote && !(await this.options.remoteAllowed())) return text(403, "remote access is off until a password is set");

    // The only path the proxy answers itself: trade a one-time token for the preview cookie. The page then
    // moves on by itself: Firefox marks the target of a redirect in a frame from another port
    // `Sec-Fetch-Site: cross-site`, which the guard above refuses; a refresh started by this document is same-origin.
    if (url.pathname === "/__hermes/enter") {
      const token = url.searchParams.get("t") ?? "";
      const expires = this.tokens.get(token);
      this.tokens.delete(token);
      if (expires === undefined || expires <= Date.now()) return text(403, "this preview link has expired: reopen it from the Command Center");
      const to = url.searchParams.get("to") ?? "/";
      const target = (isLocalPath(to) ? to : "/").replace(/[&"<>]/g, (c) => `&#${c.charCodeAt(0)};`);
      const session = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url");
      this.sessions.add(session);
      return new Response(`<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${target}">`, {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Set-Cookie": `${PREVIEW_COOKIE}=${session}; HttpOnly; SameSite=Strict; Path=/`,
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
        },
      });
    }
    if (remote && !this.sessions.has(cookieValue(req.headers.get("cookie"), PREVIEW_COOKIE) ?? "")) {
      return text(403, "open this preview from the Command Center");
    }

    const path = url.pathname + url.search;
    if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
      const protocols = (req.headers.get("sec-websocket-protocol") ?? "")
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean);
      const data: Bridge = { path, protocols, cookie: this.upstreamCookie(req), upstream: l, queue: [], base: l.generation, seen: 0 };
      // Vite accepts only its own subprotocols, so the first offered one is echoed. Bun refuses an empty `headers`.
      if (server.upgrade(req, protocols.length ? { data, headers: { "Sec-WebSocket-Protocol": protocols[0]! } } : { data })) return undefined;
      return text(400, "websocket upgrade failed");
    }

    let res: Response;
    try {
      res = await fetch(l.upstream + path, {
        method: req.method,
        headers: this.upstreamHeaders(l, req),
        body: req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
        redirect: "manual",
        // The body streams back byte for byte, under the upstream's own encoding headers.
        decompress: false,
      } as RequestInit);
    } catch {
      return NOT_RESPONDING(l.upstream);
    }
    return new Response(req.method === "HEAD" ? null : res.body, { status: res.status, statusText: res.statusText, headers: this.responseHeaders(l, res, host!) });
  }

  /** The request cookies minus the preview's own. */
  private upstreamCookie(req: Request): string | null {
    const rest = (req.headers.get("cookie") ?? "")
      .split(/;\s*/)
      .filter((c) => c && !c.startsWith(`${PREVIEW_COOKIE}=`))
      .join("; ");
    return rest || null;
  }

  private upstreamHeaders(l: Listener, req: Request): Headers {
    const h = new Headers(req.headers);
    const local = `http://${l.localHost}`;
    h.set("host", l.localHost);
    if (h.has("origin")) h.set("origin", local);
    const referer = h.get("referer");
    if (referer) {
      try {
        const r = new URL(referer);
        h.set("referer", local + r.pathname + r.search);
      } catch {
        h.delete("referer");
      }
    }
    h.delete("authorization");
    for (const hop of HOP_BY_HOP_REQUEST) h.delete(hop);
    // Plain bytes: the body is streamed back as-is with the upstream's own Content-Length.
    h.set("accept-encoding", "identity");
    const cookie = this.upstreamCookie(req);
    if (cookie) h.set("cookie", cookie);
    else h.delete("cookie");
    return h;
  }

  private responseHeaders(l: Listener, res: Response, host: string): Headers {
    const h = new Headers();
    for (const [name, value] of res.headers) {
      const lower = name.toLowerCase();
      if (lower === "set-cookie" || lower === "x-frame-options" || HOP_BY_HOP_RESPONSE.includes(lower)) continue;
      if (lower === "content-security-policy") {
        const kept = value
          .split(";")
          .filter((d) => d.trim() && !/^\s*frame-ancestors\b/i.test(d))
          .join(";");
        if (kept.trim()) h.append(name, kept);
        continue;
      }
      h.append(name, value);
    }
    // The design can't clobber the preview session.
    for (const c of res.headers.getSetCookie()) if (!c.trimStart().startsWith(`${PREVIEW_COOKIE}=`)) h.append("Set-Cookie", c);
    const hostname = host.slice(0, host.lastIndexOf(":"));
    h.append("Content-Security-Policy", `frame-ancestors http://${hostname}:${this.options.hubPort()}`);
    const location = h.get("location");
    if (location) {
      try {
        const to = new URL(location, l.upstream);
        const port = new URL(l.upstream).port;
        if (to.protocol === "http:" && to.port === port && ["localhost", "127.0.0.1", "[::1]"].includes(to.hostname)) {
          h.set("location", to.pathname + to.search + to.hash);
        }
      } catch {
        // an unparsable Location goes through as-is
      }
    }
    return h;
  }

  private bridgeOpen(ws: ServerWebSocket<Bridge>): void {
    const { upstream: l, path, protocols, cookie } = ws.data;
    const headers: Record<string, string> = { host: l.localHost, origin: `http://${l.localHost}` };
    if (cookie) headers.cookie = cookie;
    const up = new WebSocket(`${l.upstream.replace(/^http/, "ws")}${path}`, { headers, protocols } as never);
    up.binaryType = "arraybuffer";
    ws.data.up = up;
    up.onopen = () => {
      for (const m of ws.data.queue) up.send(m as string | Uint8Array<ArrayBuffer>);
      ws.data.queue = [];
    };
    up.onmessage = (e: MessageEvent<string | ArrayBuffer>) => {
      if (typeof e.data === "string") this.count(ws.data, e.data);
      ws.send(e.data);
    };
    up.onclose = (e) => ws.close(e.code === 1005 || e.code === 1006 ? 1000 : e.code, e.reason);
    up.onerror = () => ws.close(1011, "upstream error");
  }

  /**
   * One generation per upstream origin, however many sockets watch it: each socket counts the changes
   * it saw since it opened, and the origin keeps the highest count reached, so one change seen by
   * three open frames moves it once.
   */
  private count(bridge: Bridge, data: string): void {
    let kind: unknown;
    try {
      const msg = JSON.parse(data) as { type?: unknown; action?: unknown };
      kind = msg.type ?? msg.action;
    } catch {
      return;
    }
    if (typeof kind !== "string" || !CHANGE_MESSAGES.has(kind)) return;
    bridge.seen += 1;
    const l = bridge.upstream;
    const reached = bridge.base + bridge.seen;
    if (reached <= l.generation) return;
    l.generation = reached;
    this.options.onGeneration?.(l.upstream, l.generation);
  }
}
