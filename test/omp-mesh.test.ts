import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import type { Server, UnixSocketListener } from "bun";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MESSAGE_PREFIX } from "../src/agent-message.ts";
import { migrate } from "../src/db/db.ts";
import { Engine } from "../src/hub/engine.ts";
import { OmpMesh, type AgentMesh, type MeshPeer, type MeshReceipt, type MeshState } from "../src/hub/omp-mesh.ts";
import { startServer } from "../src/hub/server.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

const PEER = { project: "/p", sessionFile: "/s.jsonl", sessionId: "sess-1", cwd: "/p", status: "running", lastActivity: 1, agents: [], title: "Refactor" };

/** A stand-in omp daemon speaking protocol 1 with an `agents` unit at `caps.agents`; it records what the Hub sends on the mesh. */
function fakeDaemon(opts: { caps?: number; receipt?: MeshReceipt } = {}) {
  // Short path: macOS caps Unix socket paths at 104 bytes.
  const dir = mkdtempSync("/tmp/hh-mesh-");
  writeFileSync(join(dir, "token"), "tok\n");
  const meshIn: Record<string, unknown>[] = [];
  const hellos: Record<string, unknown>[] = [];
  let tunnel: { write: (s: string) => void } | undefined;
  const listener: UnixSocketListener<{ buf: string; greeted: boolean; mesh: boolean }> = Bun.listen<{ buf: string; greeted: boolean; mesh: boolean }>({
    unix: join(dir, "daemon.sock"),
    socket: {
      open(s) {
        s.data = { buf: "", greeted: false, mesh: false };
      },
      data(s, chunk) {
        s.data.buf += chunk.toString();
        for (let i = s.data.buf.indexOf("\n"); i >= 0; i = s.data.buf.indexOf("\n")) {
          const m = JSON.parse(s.data.buf.slice(0, i));
          s.data.buf = s.data.buf.slice(i + 1);
          const reply = (x: unknown) => {
            s.write(`${JSON.stringify(x)}\n`);
          };
          if (!s.data.greeted) {
            s.data.greeted = true;
            hellos.push(m);
            if (m.token !== "tok") {
              reply({ error: "Daemon authentication failed" });
              continue;
            }
            reply({ v: 1, daemon: { pid: 1, build: "19.6.0" }, caps: { agents: opts.caps ?? 3 } });
          } else if (s.data.mesh) {
            meshIn.push(m);
            if (m.t === "send") reply({ t: "receipt", id: m.id, receipt: { to: m.to, ...(opts.receipt ?? { outcome: "injected" }) } });
          } else if (m.op === "open") {
            reply({ id: m.id, ok: true, result: { unit: { id: "unit-1" }, lease: "lease-1" } });
          } else if (m.op === "attach") {
            reply({ id: m.id, ok: true, result: { unit: { id: m.unit } } });
            s.data.mesh = true;
            tunnel = s;
            reply({ t: "roster", peers: [{ ...PEER, pid: 4242 }] });
          }
        }
      },
    },
  });
  cleanups.push(() => {
    listener.stop(true);
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, meshIn, hellos, push: (x: unknown) => tunnel?.write(`${JSON.stringify(x)}\n`) };
}

function mesh(dir: string): OmpMesh {
  const m = new OmpMesh(dir);
  cleanups.push(() => m.stop());
  return m;
}

describe("omp agent mesh client", () => {
  test("joins the mesh, maps running sessions, and sends to an instance's main agent", async () => {
    const d = fakeDaemon();
    const m = mesh(d.dir);
    expect(await m.connect()).toEqual({ state: "connected" });
    expect(m.peerFor("sess-1")).toEqual({ pid: 4242, sessionId: "sess-1", cwd: "/p", project: "/p", status: "running", title: "Refactor" });
    expect(m.list().map((p) => p.pid)).toEqual([4242]);
    expect(d.hellos[0]).toMatchObject({ v: 1, token: "tok", client: { pid: process.pid, exe: [] } });

    expect(await m.send(4242, "hi")).toEqual({ outcome: "injected" });
    expect(d.meshIn).toContainEqual(expect.objectContaining({ t: "send", toPid: 4242, to: "Main", body: "hi" }));
    // The Hub never publishes a state, so it stays out of omp's peers.
    expect(d.meshIn.some((x) => x.t === "state")).toBe(false);
  });

  test("a peer leaving the roster is no longer running, and listeners hear of it", async () => {
    const d = fakeDaemon();
    const m = mesh(d.dir);
    await m.connect();
    let changes = 0;
    m.onChange(() => changes++);
    d.push({ t: "roster", peers: [] });
    await Bun.sleep(50);
    expect(m.peerFor("sess-1")).toBeUndefined();
    expect(changes).toBe(1);
  });

  test("refuses a message addressed to the Hub at once", async () => {
    const d = fakeDaemon();
    const m = mesh(d.dir);
    await m.connect();
    d.push({ t: "deliver", id: "dlv-1", fromPid: 4242, from: "Main", to: "HermesHub", body: "hello hub" });
    await Bun.sleep(50);
    expect(d.meshIn).toContainEqual(expect.objectContaining({ t: "receipt", id: "dlv-1", receipt: expect.objectContaining({ outcome: "failed" }) }));
  });

  test("another mesh version is unsupported, and no daemon is unavailable", async () => {
    const d = fakeDaemon({ caps: 4 });
    expect(await mesh(d.dir).connect()).toEqual({ state: "unsupported", reason: "omp agent mesh version 4" });
    const empty = mkdtempSync("/tmp/hh-mesh-");
    cleanups.push(() => rmSync(empty, { recursive: true, force: true }));
    expect((await mesh(empty).connect()).state).toBe("unavailable");
  });
});

/** A mesh with fixed peers that records sends. */
class FakeMesh implements AgentMesh {
  sent: { pid: number; body: string }[] = [];
  constructor(
    private readonly peers: MeshPeer[],
    private readonly receipt: MeshReceipt = { outcome: "injected" },
    private readonly state: MeshState = { state: "connected" },
  ) {}
  peerFor(id: string) {
    return this.peers.find((p) => p.sessionId === id);
  }
  list() {
    return this.peers;
  }
  async connect() {
    return this.state;
  }
  async send(pid: number, body: string) {
    this.sent.push({ pid, body });
    return this.receipt;
  }
  onChange() {
    return () => {};
  }
}

const servers: Server<undefined>[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop(true);
});

async function hubWith(fake: AgentMesh): Promise<{ url: string; agentId: (key: string) => Promise<string> }> {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = probe.port;
  probe.stop(true);
  const url = `http://127.0.0.1:${port}`;
  const engine = new Engine(db, url);
  engine.setMesh(fake);
  servers.push(await startServer(engine, port));
  return {
    url,
    agentId: async (key) => {
      await fetch(`${url}/v1/sessions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "omp", session_key: key }) });
      const { agents } = await (await fetch(`${url}/cc/agents`)).json();
      return agents.find((a: { session_key: string }) => a.session_key === key).id;
    },
  };
}

const post = (url: string, body: unknown) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

describe("Messages to Agents over HTTP", () => {
  const running: MeshPeer = { pid: 4242, sessionId: "sess-1", cwd: "/p", project: "/p", status: "running", title: "Refactor" };
  const stranger: MeshPeer = { pid: 5151, sessionId: "sess-9", cwd: "/q/sub", project: "/q", status: "running", title: null };

  test("Detect lists running omp instances that are not on the roster, and a Message reaches one by pid", async () => {
    const fake = new FakeMesh([running, stranger]);
    const { url, agentId } = await hubWith(fake);
    await agentId("sess-1");
    const res = await fetch(`${url}/cc/omp`);
    expect(await res.json()).toEqual({
      state: "connected",
      reason: null,
      peers: [{ pid: 5151, session_id: "sess-9", cwd: "/q/sub", project: "/q", title: null }],
    });

    const sent = await post(`${url}/cc/omp/5151/message`, { body: "hello" });
    expect(await sent.json()).toEqual({ outcome: "injected", pid: 5151 });
    expect(fake.sent).toEqual([{ pid: 5151, body: `${MESSAGE_PREFIX}\n\nhello` }]);
    const gone = await post(`${url}/cc/omp/6000/message`, { body: "hello" });
    expect(gone.status).toBe(409);
    expect((await gone.json()).code).toBe("agent_not_running");
  });

  test("Detect reports a mesh that is not there instead of failing", async () => {
    const { url } = await hubWith(new FakeMesh([], undefined, { state: "unsupported", reason: "omp agent mesh version 4" }));
    expect(await (await fetch(`${url}/cc/omp`)).json()).toEqual({ state: "unsupported", reason: "omp agent mesh version 4", peers: [] });
  });

  test("the roster shows the running omp, and a Message reaches it signed as the Human", async () => {
    const fake = new FakeMesh([running]);
    const { url, agentId } = await hubWith(fake);
    const id = await agentId("sess-1");
    const { agents } = await (await fetch(`${url}/cc/agents`)).json();
    expect(agents[0].omp).toEqual({ pid: 4242, status: "running", title: "Refactor" });

    expect((await post(`${url}/cc/agents/${id}/connect`, {})).status).toBe(200);
    const res = await post(`${url}/cc/agents/${id}/message`, { body: "  stop and run the tests  " });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ outcome: "injected", pid: 4242 });
    expect(fake.sent).toEqual([{ pid: 4242, body: `${MESSAGE_PREFIX}\n\nstop and run the tests` }]);
  });

  test("a session no omp holds is not running, with its resume command", async () => {
    const { url, agentId } = await hubWith(new FakeMesh([]));
    const id = await agentId("sess-2");
    for (const path of ["connect", "message"]) {
      const res = await post(`${url}/cc/agents/${id}/${path}`, { body: "hi" });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "agent_not_running", resume: "omp --resume sess-2" });
    }
  });

  test("empty Messages, refused deliveries and a missing mesh are errors", async () => {
    const fake = new FakeMesh([running], { outcome: "failed", error: "Refused: rate limit" });
    const { url, agentId } = await hubWith(fake);
    const id = await agentId("sess-1");
    const empty = await post(`${url}/cc/agents/${id}/message`, { body: "   " });
    expect(empty.status).toBe(422);
    const refused = await post(`${url}/cc/agents/${id}/message`, { body: "hi" });
    expect(refused.status).toBe(502);
    expect(await refused.json()).toMatchObject({ code: "message_not_delivered", detail: "Refused: rate limit" });

    const down = await hubWith(new FakeMesh([], undefined, { state: "unavailable", reason: "no omp daemon is running" }));
    const downId = await down.agentId("sess-3");
    expect((await post(`${down.url}/cc/agents/${downId}/connect`, {})).status).toBe(503);
  });
});
