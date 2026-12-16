import { homedir } from "node:os";
import { join } from "node:path";
import type { Socket } from "bun";
import { noopLogger, type Logger } from "./log.ts";

/**
 * The Hub's link to omp's agent mesh (agent-identity spec: Messages): the omp daemon's global `agents` unit, which every
 * running omp joins with its pid and session id, and through which `agent://<pid>` messages travel. The Hub attaches
 * without publishing a state of its own, so it never appears among omp's peers. It never starts the daemon.
 *
 * The protocol is omp's own, not a documented API: the Hub speaks daemon protocol 1 and mesh version 3, and reports
 * `unsupported` for anything else.
 */

const DAEMON_PROTOCOL = 1;
const MESH_KIND = "agents";
const MESH_VERSION = 3;
/** How the Hub signs its messages; a reply to it fails at once (see `deliver`). */
const FROM = "HermesHub";
/** omp's main agent of an instance. */
const MAIN = "Main";
const RETRY_MS = 5_000;
/** omp's own sender gives up after 40 s. */
const SEND_TIMEOUT_MS = 40_000;
/** How long `connect()` waits for the daemon's welcome and the first roster. */
const CONNECT_TIMEOUT_MS = 3_000;

export interface MeshPeer {
  pid: number;
  sessionId: string;
  cwd: string | null;
  /** omp's project folder (the git root, or the cwd). */
  project: string | null;
  status: string;
  title: string | null;
}

export interface MeshReceipt {
  outcome: string;
  error?: string;
}

/** `unavailable`: no omp daemon answers (no omp is running); `unsupported`: it speaks another protocol or mesh version. */
export type MeshState = { state: "connected" } | { state: "unavailable" | "unsupported"; reason: string };

/** What the Engine needs from the mesh; tests pass a fake. */
export interface AgentMesh {
  /** The running omp instance holding this session, if any. */
  peerFor(sessionId: string): MeshPeer | undefined;
  /** Every running omp instance on the mesh. */
  list(): MeshPeer[];
  /** Connects now if not connected (the roster is then current), else returns at once. */
  connect(): Promise<MeshState>;
  /** Sends `body` to the main agent of omp instance `pid`; resolves with omp's receipt. */
  send(pid: number, body: string): Promise<MeshReceipt>;
  /** Called when which sessions are running, or their pids or titles, change. */
  onChange(listener: () => void): () => void;
}

/** omp's daemon folder: `OMP_DAEMON_DIR`, else `~/.omp/run/daemon`. */
export function ompDaemonDir(env: Record<string, string | undefined> = process.env): string {
  return env.OMP_DAEMON_DIR || join(homedir(), ".omp", "run", "daemon");
}

/** One newline-delimited JSON connection to the daemon, with writes queued across partial sends. */
class LineConn {
  private buf = "";
  private out = "";
  private socket: Socket<undefined> | undefined;
  closed = false;

  private constructor(
    private readonly onLine: (msg: Record<string, unknown>) => void,
    private readonly onClose: () => void,
  ) {}

  static async open(path: string, onLine: (msg: Record<string, unknown>) => void, onClose: () => void): Promise<LineConn> {
    const conn = new LineConn(onLine, onClose);
    conn.socket = await Bun.connect({
      unix: path,
      socket: {
        data: (_s, data) => conn.data(data.toString()),
        drain: () => conn.flush(),
        close: () => conn.end(),
        error: () => conn.end(),
      },
    });
    return conn;
  }

  private data(chunk: string): void {
    this.buf += chunk;
    for (let i = this.buf.indexOf("\n"); i >= 0; i = this.buf.indexOf("\n")) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let msg: unknown;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg && typeof msg === "object") this.onLine(msg as Record<string, unknown>);
    }
  }

  send(msg: unknown): void {
    if (this.closed) return;
    this.out += `${JSON.stringify(msg)}\n`;
    this.flush();
  }

  private flush(): void {
    if (!this.socket || !this.out) return;
    const written = this.socket.write(this.out);
    this.out = this.out.slice(Math.max(0, written));
  }

  private end(): void {
    if (this.closed) return;
    this.closed = true;
    this.onClose();
  }

  close(): void {
    this.socket?.end();
    this.end();
  }
}

type RawPeer = { pid: number; sessionId: string; cwd?: unknown; project?: unknown; status?: unknown; title?: unknown };

function isPeer(p: unknown): p is RawPeer {
  return !!p && typeof p === "object" && typeof (p as { pid?: unknown }).pid === "number" && typeof (p as { sessionId?: unknown }).sessionId === "string";
}

export class OmpMesh implements AgentMesh {
  private ctl: LineConn | undefined;
  private tunnel: LineConn | undefined;
  /** By session id. */
  private peers = new Map<string, MeshPeer>();
  private signature = "";
  private status: MeshState = { state: "unavailable", reason: "not connected yet" };
  private attempt: Promise<MeshState> | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private readonly listeners = new Set<() => void>();
  private readonly pending = new Map<string, { resolve: (r: MeshReceipt) => void; timer: ReturnType<typeof setTimeout> }>();

  constructor(
    private readonly dir: string = ompDaemonDir(),
    private readonly logger: Logger = noopLogger,
  ) {}

  /** Connects in the background and keeps reconnecting every 5 s while omp's daemon is away. */
  start(): void {
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.retry);
    this.listeners.clear(); // the Hub is shutting down: nothing to tell
    this.drop();
  }

  peerFor(sessionId: string): MeshPeer | undefined {
    return this.peers.get(sessionId);
  }

  list(): MeshPeer[] {
    return [...this.peers.values()];
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  connect(): Promise<MeshState> {
    if (this.tunnel && !this.tunnel.closed) return Promise.resolve(this.status);
    this.attempt ??= this.open().then(
      (state) => {
        this.attempt = undefined;
        this.status = state;
        if (state.state !== "connected") {
          this.drop();
          this.schedule();
        }
        return state;
      },
      (err: unknown) => {
        this.attempt = undefined;
        this.drop();
        this.status = { state: "unavailable", reason: err instanceof Error ? err.message : String(err) };
        this.schedule();
        return this.status;
      },
    );
    return this.attempt;
  }

  send(pid: number, body: string): Promise<MeshReceipt> {
    const tunnel = this.tunnel;
    if (!tunnel || tunnel.closed) return Promise.resolve({ outcome: "failed", error: "Not connected to omp's agent mesh." });
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) resolve({ outcome: "failed", error: "Delivery unconfirmed (timed out)." });
      }, SEND_TIMEOUT_MS);
      this.pending.set(id, { resolve, timer });
      tunnel.send({ t: "send", id, toPid: pid, to: MAIN, from: FROM, body });
    });
  }

  private schedule(): void {
    if (this.stopped || this.retry) return;
    this.retry = setTimeout(() => {
      this.retry = undefined;
      void this.connect();
    }, RETRY_MS);
    this.retry.unref?.();
  }

  /** Hello, open the mesh unit (its lease lives as long as the control connection), attach a tunnel, wait for the roster. */
  private async open(): Promise<MeshState> {
    if (this.stopped) return { state: "unavailable", reason: "stopped" };
    const tokenFile = Bun.file(join(this.dir, "token"));
    if (!(await tokenFile.exists())) return { state: "unavailable", reason: "no omp daemon is running" };
    const token = (await tokenFile.text()).trim();
    const hello = { v: DAEMON_PROTOCOL, token, client: { pid: process.pid, build: "0.0.0", exe: [] } };
    const sock = join(this.dir, "daemon.sock");

    const { promise, resolve } = Promise.withResolvers<MeshState>();
    const timer = setTimeout(() => resolve({ state: "unavailable", reason: "omp's daemon did not answer" }), CONNECT_TIMEOUT_MS);
    const done = (s: MeshState) => {
      clearTimeout(timer);
      resolve(s);
    };
    const lost = () => {
      if (this.stopped) return;
      this.drop();
      this.schedule();
    };
    const welcome = (m: Record<string, unknown>): MeshState | undefined => {
      if (typeof m.error === "string") return { state: "unavailable", reason: m.error };
      if (m.v !== DAEMON_PROTOCOL) return { state: "unsupported", reason: `omp daemon protocol ${String(m.v)}` };
      const caps = m.caps as Record<string, unknown> | undefined;
      if (caps?.[MESH_KIND] !== MESH_VERSION) return { state: "unsupported", reason: `omp agent mesh version ${String(caps?.[MESH_KIND])}` };
      return undefined;
    };

    const openId = crypto.randomUUID();
    let greeted = false;
    this.ctl = await LineConn.open(
      sock,
      (m) => {
        if (!greeted) {
          greeted = true;
          const bad = welcome(m);
          if (bad) return done(bad);
          this.ctl?.send({ id: openId, op: "open", kind: MESH_KIND, scope: { kind: "global" }, key: "room", label: "agent mesh" });
          return;
        }
        if (m.id !== openId) return;
        const unit = (m.result as { unit?: { id?: unknown } } | undefined)?.unit?.id;
        if (m.ok !== true || typeof unit !== "string") return done({ state: "unavailable", reason: String(m.error ?? "the mesh did not open") });
        void this.attach(sock, hello, unit, done, lost).catch((err: unknown) => done({ state: "unavailable", reason: String(err) }));
      },
      lost,
    );
    this.ctl.send(hello);
    return promise;
  }

  private async attach(sock: string, hello: unknown, unit: string, done: (s: MeshState) => void, lost: () => void): Promise<void> {
    const attachId = crypto.randomUUID();
    let stage: "hello" | "attach" | "mesh" = "hello";
    this.tunnel = await LineConn.open(
      sock,
      (m) => {
        if (stage === "hello") {
          stage = "attach";
          this.tunnel?.send({ id: attachId, op: "attach", unit });
          return;
        }
        if (stage === "attach") {
          if (m.id !== attachId) return;
          if (m.ok !== true) return done({ state: "unavailable", reason: String(m.error ?? "attach refused") });
          stage = "mesh";
          return;
        }
        this.mesh(m, done);
      },
      lost,
    );
    this.tunnel.send(hello);
  }

  private mesh(m: Record<string, unknown>, done: (s: MeshState) => void): void {
    switch (m.t) {
      case "roster": {
        const list = Array.isArray(m.peers) ? m.peers.filter(isPeer) : [];
        this.peers = new Map(list.map((p) => [p.sessionId, peerOf(p)]));
        this.changed();
        this.logger.log("info", "omp_mesh.connected", { peers: this.peers.size });
        return done({ state: "connected" });
      }
      case "peer": {
        if (!isPeer(m.peer)) return;
        const peer = peerOf(m.peer);
        for (const [key, p] of this.peers) if (p.pid === peer.pid && key !== peer.sessionId) this.peers.delete(key); // switched session
        this.peers.set(peer.sessionId, peer);
        this.changed();
        return;
      }
      case "receipt": {
        const entry = typeof m.id === "string" ? this.pending.get(m.id) : undefined;
        if (!entry) return;
        this.pending.delete(m.id as string);
        clearTimeout(entry.timer);
        const r = (m.receipt ?? {}) as { outcome?: unknown; error?: unknown };
        entry.resolve({ outcome: typeof r.outcome === "string" ? r.outcome : "failed", ...(typeof r.error === "string" ? { error: r.error } : {}) });
        return;
      }
      case "deliver":
        // The Hub takes no messages: refuse at once so the sender does not wait for a timeout.
        this.tunnel?.send({
          t: "receipt",
          id: m.id,
          receipt: { to: m.to, outcome: "failed", error: "Hermes Hub takes no messages; ask the Human a Round instead." },
        });
        return;
    }
  }

  private changed(): void {
    const signature = [...this.peers.values()].map((p) => `${p.sessionId}:${p.pid}:${p.title ?? ""}`).sort().join("|");
    if (signature === this.signature) return;
    this.signature = signature;
    for (const listener of this.listeners) listener();
  }

  private drop(): void {
    const ctl = this.ctl;
    const tunnel = this.tunnel;
    this.ctl = undefined;
    this.tunnel = undefined;
    ctl?.close();
    tunnel?.close();
    for (const { resolve, timer } of this.pending.values()) {
      clearTimeout(timer);
      resolve({ outcome: "failed", error: "omp's agent mesh connection closed." });
    }
    this.pending.clear();
    if (this.peers.size) {
      this.peers = new Map();
      this.changed();
    }
    if (this.status.state === "connected") this.status = { state: "unavailable", reason: "omp's daemon went away" };
  }
}

function peerOf(p: RawPeer): MeshPeer {
  return {
    pid: p.pid,
    sessionId: p.sessionId,
    cwd: typeof p.cwd === "string" ? p.cwd : null,
    project: typeof p.project === "string" ? p.project : null,
    status: typeof p.status === "string" ? p.status : "unknown",
    title: typeof p.title === "string" && p.title ? p.title : null,
  };
}
