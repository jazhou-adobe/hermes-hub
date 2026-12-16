import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { MAX_MESSAGE_CHARS } from "../../../src/agent-message.ts";
import type { AgentView, DetectedOmp, FeedRoundView, MessageResult, OmpDetection } from "../../../src/hub/engine.ts";
import { connectAgent, detectOmp, forgetAgent, messageAgent, messageOmp } from "../api.ts";
import { Callsign, copy } from "../feed/Round.tsx";
import { countdown, hhmm, hhmmss, KIND_BADGE, KIND_NAMES, nextDeadline, plural, projectLabel } from "../format.ts";
import { Icon } from "../icons.tsx";
import { linkClick } from "../router.ts";
import { announce, openRound, useNow, useStore } from "../store.ts";

function AgentState({ agent }: { agent: AgentView }) {
  return (
    <span className="hh-agent-state">
      {agent.liveness === "live" ? (
        <span className="hh-connection" data-state="live">
          <span className="hh-connection-lamp" aria-hidden="true"></span>
          <span>Live</span>
        </span>
      ) : agent.liveness === "idle" ? (
        <span className="hh-badge">
          <Icon name="clock" /> Idle
        </span>
      ) : (
        <span className="hh-badge" data-tone="expired">
          <Icon name="x" /> Gone
        </span>
      )}
    </span>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  return (
    <button type="button" className="hh-button" data-variant="ghost" data-size="sm" aria-label={label} onClick={() => copy(text, label.replace(/^Copy /, ""))}>
      <Icon name="copy" /> Copy
    </button>
  );
}

/** Messages go only from the Hub's own Mac (agent-identity spec: Messages). */
const ON_THIS_MAC = ["127.0.0.1", "localhost", "[::1]", "::1"].includes(location.hostname);

/** Who a Message goes to: a roster Agent or a Detected omp. */
interface MessageTarget {
  name: string;
  pid: number | null;
  send: (body: string) => Promise<MessageResult>;
}

function folderOf(path: string | null): string {
  return path?.split("/").filter(Boolean).pop() ?? "omp";
}

/**
 * Detect (agent-identity spec: Messages): the running omp instances on this Mac whose session is not on the roster, so
 * the Human can Message one that never asked the Hub anything. Refreshes whenever the roster does; Detect checks now.
 */
function DetectedOmps({ agents, onMessage }: { agents: AgentView[]; onMessage: (t: MessageTarget) => void }) {
  const [detection, setDetection] = useState<OmpDetection | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function detect() {
    setDetecting(true);
    detectOmp()
      .then((d) => {
        setDetection(d);
        setError(null);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setDetecting(false));
  }

  // The roster changes when an omp starts, stops or first calls the Hub (`agents.changed`, new Rounds).
  useEffect(detect, [agents]);

  const peers = detection?.peers ?? [];
  return (
    <section className="hh-stack" aria-labelledby="detected-h">
      <div className="hh-page-head">
        <h2 className="hh-heading-md" id="detected-h">
          Running omp, not on the roster <span className="hh-mono">· {peers.length}</span>
        </h2>
        <button type="button" className="hh-button" data-size="sm" disabled={detecting} onClick={detect}>
          <Icon name="refresh" /> {detecting ? "Detecting…" : "Detect"}
        </button>
      </div>
      {error ? (
        <p className="hh-error" role="alert">
          Not detected · {error}
        </p>
      ) : detection && detection.state !== "connected" ? (
        <p className="hh-body-sm" role="status">
          omp's agent mesh is {detection.state}: {detection.reason}
        </p>
      ) : detection && peers.length === 0 ? (
        <p className="hh-body-sm" role="status">
          Every running omp on this Mac is on the roster.
        </p>
      ) : null}
      {peers.length ? (
        <ul className="hh-agent-roster" aria-label={`Running omp, not on the roster · ${peers.length}`} data-density="compact">
          {peers.map((p) => (
            <DetectedCard key={p.pid} peer={p} onMessage={onMessage} />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function DetectedCard({ peer, onMessage }: { peer: DetectedOmp; onMessage: (t: MessageTarget) => void }) {
  const name = `OMP·${folderOf(peer.project ?? peer.cwd)}`;
  return (
    <li className="hh-agent-card" data-state="live">
      <div className="hh-agent-card-head">
        <Callsign name={name} />
        <span className="hh-badge">Not on the roster</span>
      </div>
      <dl className="hh-dl">
        {peer.title ? (
          <>
            <dt>Title</dt>
            <dd>{peer.title}</dd>
          </>
        ) : null}
        <dt>Process</dt>
        <dd className="hh-mono-sm">Running · omp pid {peer.pid}</dd>
        {peer.cwd ? (
          <>
            <dt>Where</dt>
            <dd className="hh-mono-sm">{peer.cwd}</dd>
          </>
        ) : null}
        <dt>Session</dt>
        <dd>
          <span className="hh-row">
            <span className="hh-mono-sm">{short(peer.session_id)}</span>
            <CopyButton text={peer.session_id} label={`Copy session id of ${name} (pid ${peer.pid})`} />
          </span>
        </dd>
      </dl>
      <div className="hh-row">
        <button
          type="button"
          className="hh-button"
          data-size="sm"
          aria-haspopup="dialog"
          aria-label={`Message ${name} (pid ${peer.pid})`}
          onClick={() => onMessage({ name, pid: peer.pid, send: (body) => messageOmp(peer.pid, body) })}
        >
          <Icon name="send" /> Message
        </button>
      </div>
    </li>
  );
}

function short(s: string): string {
  return s.length > 12 ? `${s.slice(0, 8)}…` : s;
}

function AgentCard({ agent, onForget, onMessage }: { agent: AgentView; onForget: (a: AgentView) => void; onMessage: (a: AgentView) => void }) {
  const [why, setWhy] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  // Live or Idle with a running omp: Message. Gone, or not seen running: Connect checks now, then opens the same composer.
  const direct = agent.omp !== null && agent.liveness !== "gone";

  function connect() {
    setConnecting(true);
    setConnectError(null);
    connectAgent(agent.id)
      .then(() => onMessage(agent))
      .catch((err: unknown) => setConnectError(err instanceof Error ? err.message : String(err)))
      .finally(() => setConnecting(false));
  }
  const where = [agent.host, agent.cwd, agent.git?.branch].filter(Boolean).join(" · ");
  const d = agent.detection;
  return (
    <li className="hh-agent-card" data-state={agent.liveness}>
      <div className="hh-agent-card-head">
        <Callsign name={agent.callsign} />
        <AgentState agent={agent} />
      </div>
      <dl className="hh-dl">
        <dt>Client</dt>
        <dd>{KIND_NAMES[agent.kind] ?? agent.kind}</dd>
        <dt>Pending</dt>
        <dd className="hh-mono-sm">
          {agent.pending_count > 0 ? (
            <a className="hh-link" href="/" onClick={linkClick("/")}>
              {agent.pending_count} pending
            </a>
          ) : (
            "0 pending"
          )}
        </dd>
        <dt>Last seen</dt>
        <dd className="hh-mono-sm">{hhmmss(agent.last_seen)}</dd>
        <dt>Process</dt>
        <dd className="hh-mono-sm">{agent.omp ? `Running · omp pid ${agent.omp.pid}${agent.omp.title ? ` · ${agent.omp.title}` : ""}` : "Not running"}</dd>
        {where ? (
          <>
            <dt>Where</dt>
            <dd className="hh-mono-sm">{where}</dd>
          </>
        ) : null}
        <dt>Session</dt>
        <dd>
          <span className="hh-row">
            <span className="hh-mono-sm">{short(agent.session_key)}</span>
            <CopyButton text={agent.session_key} label={`Copy session id of ${agent.callsign}`} />
          </span>
        </dd>
        <dt>Resume</dt>
        <dd>
          {agent.resume ? (
            <span className="hh-row">
              <code className="hh-mono-sm">{agent.resume}</code>
              <CopyButton text={agent.resume} label={`Copy resume handle of ${agent.callsign}`} />
            </span>
          ) : (
            <span className="hh-body-sm">None for this client</span>
          )}
        </dd>
      </dl>
      <details className="hh-detection">
        <summary className="hh-detection-summary">Detection details</summary>
        <dl className="hh-dl">
          <dt>Label</dt>
          <dd>
            {agent.label ? (
              <>
                <span className="hh-mono-sm">{agent.label}</span> · declared by the Agent; display text only
              </>
            ) : (
              "None declared; the callsign uses the working folder"
            )}
          </dd>
          <dt>Callsign</dt>
          <dd>
            <span className="hh-mono-sm">{agent.callsign}</span>
          </dd>
          {/·[0-9a-f]{4}$/.test(agent.callsign) ? (
            <>
              <dt>Why {agent.callsign.slice(-5)}</dt>
              <dd>Another Live or Idle session has the same callsign, so each gets a short tag. A callsign has a suffix only when it would clash.</dd>
            </>
          ) : null}
          <dt>Client kind</dt>
          <dd>
            {KIND_NAMES[agent.kind] ?? agent.kind}
            {d ? (
              <>
                {" "}
                · from <span className="hh-mono-sm">{d.source}</span> (step {d.step})
              </>
            ) : null}
          </dd>
          <dt>Confidence</dt>
          <dd>
            {!d ? (
              <span className="hh-body-sm">Not reported</span>
            ) : d.documented ? (
              <span className="hh-badge" data-tone="success">
                <Icon name="check" /> Documented signal
              </span>
            ) : (
              <>
                <span className="hh-badge" data-tone="warning">
                  <Icon name="alert" /> Undocumented signal
                </span>
                <div className="hh-popover-anchor">
                  <button
                    type="button"
                    className="hh-button"
                    data-variant="ghost"
                    data-size="sm"
                    aria-expanded={why}
                    aria-controls={`why-${agent.id}`}
                    onClick={() => setWhy(!why)}
                  >
                    Why may this be wrong?
                  </button>
                  <div className="hh-popover" id={`why-${agent.id}`} role="group" aria-label="Why the detected kind may be wrong" hidden={!why}>
                    <p className="hh-body-sm">
                      The client does not document this marker. It was found in its source or through observation, and another client can set the same
                      marker. If this kind looks wrong, run <span className="hh-mono-sm">hermes-hub doctor</span> or set <span className="hh-mono-sm">--kind</span>.
                    </p>
                  </div>
                </div>
              </>
            )}
          </dd>
          <dt>Session id</dt>
          <dd>
            <span className="hh-row">
              <code className="hh-mono-sm">{agent.session_key}</code>
              <CopyButton text={agent.session_key} label={`Copy full session id of ${agent.callsign}`} />
            </span>
          </dd>
          {agent.cwd ? (
            <>
              <dt>Working dir</dt>
              <dd className="hh-mono-sm">{agent.cwd}</dd>
            </>
          ) : null}
          {agent.git ? (
            <>
              <dt>Git</dt>
              <dd className="hh-mono-sm">{[agent.git.branch, agent.git.head?.slice(0, 8)].filter(Boolean).join(" · ") || agent.git.root}</dd>
            </>
          ) : null}
          {agent.host ? (
            <>
              <dt>Host</dt>
              <dd>{agent.host}</dd>
            </>
          ) : null}
        </dl>
      </details>
      {connectError ? (
        <p className="hh-error" role="alert">
          Not connected · {connectError}
        </p>
      ) : null}
      <div className="hh-row">
        {ON_THIS_MAC ? (
          direct ? (
            <button type="button" className="hh-button" data-size="sm" aria-haspopup="dialog" aria-label={`Message ${agent.callsign}`} onClick={() => onMessage(agent)}>
              <Icon name="send" /> Message
            </button>
          ) : (
            <button type="button" className="hh-button" data-size="sm" aria-label={`Connect to ${agent.callsign}`} disabled={connecting} onClick={connect}>
              <Icon name="signal" /> {connecting ? "Connecting…" : "Connect"}
            </button>
          )
        ) : null}
        <button type="button" className="hh-button" data-size="sm" aria-haspopup="dialog" aria-label={`Forget ${agent.callsign}`} onClick={() => onForget(agent)}>
          <Icon name="trash" /> Forget
        </button>
      </div>
    </li>
  );
}

function LaneStrip({ view, selected, onSelect, now }: { view: FeedRoundView; selected: boolean; onSelect: () => void; now: number }) {
  const next = nextDeadline(view);
  const policy = view.round.policy?.on_timeout ?? "wait";
  const policyWord = policy === "wait" ? "keeps waiting" : policy === "cancel" ? "cancels" : "applies recommended";
  const total = next === null ? 0 : next - Date.parse(view.received_at);
  const fraction = next === null || total <= 0 ? 1 : Math.max(0, Math.min(1, (next - now) / total));
  return (
    <li className="hh-strip" data-status="pending" data-selected={selected ? "true" : undefined}>
      <div className="hh-strip-tab">
        <span>Pending</span>
        <span className="hh-mono-sm">
          {policyWord} · {next === null ? "No deadline" : `${countdown(next - now)} to next Lock`}
        </span>
      </div>
      <div className="hh-strip-paper">
        <button type="button" className="hh-strip-head" aria-controls="lane-drawer" aria-expanded={selected} onClick={onSelect}>
          <span className="hh-strip-cell" data-cell="callsign">
            <span className="hh-mono-sm">{view.id}</span>
          </span>
          <span className="hh-strip-cell" data-cell="title">
            <span className="hh-strip-header hh-strip-title">{view.round.title}</span>
            <span className="hh-strip-policy">{policyWord}</span>
          </span>
          <span className="hh-strip-cell" data-cell="meta">
            <span className="hh-mono-sm">{selected ? "Open" : "Closed"}</span>
          </span>
        </button>
      </div>
      <span
        className="hh-policy-timer"
        aria-hidden="true"
        data-policy={next === null ? "wait" : "apply-recommended"}
        style={{ "--timer-fraction": String(fraction) } as React.CSSProperties}
      >
        <span className="hh-policy-timer-fill"></span>
      </span>
    </li>
  );
}

function Lanes({ agents, rounds }: { agents: AgentView[]; rounds: FeedRoundView[] }) {
  const now = useNow();
  const [selected, setSelected] = useState<string | null>(null);
  const view = rounds.find((r) => r.id === selected && r.status === "pending");
  return (
    <>
      <p className="hh-body-sm hh-measure">
        One lane per Agent session, with its Pending Rounds. Selecting a strip opens the Round in the drawer beside the lanes; Open in Feed jumps to it in
        the Feed.
      </p>
      <div className="hh-lanes-layout">
        <ul className="hh-lanes" aria-label="Lanes">
          {agents.map((a) => {
            const lane = rounds.filter((r) => r.session.id === a.id && r.status === "pending");
            return (
              <li key={a.id} className="hh-shelf hh-lane" aria-label={`Lane ${a.callsign}`}>
                <div className="hh-lane-head">
                  <Callsign name={a.callsign} />
                  <AgentState agent={a} />
                  <span className="hh-mono">{lane.length} pending</span>
                  <span className="hh-mono-sm">Last seen {hhmmss(a.last_seen)}</span>
                  {a.git?.branch ? <span className="hh-mono-sm">{a.git.branch}</span> : null}
                </div>
                <ul className="hh-strip-bay-list hh-lane-list" aria-label={`Pending Rounds of ${a.callsign}`}>
                  {lane.length ? (
                    lane.map((r) => <LaneStrip key={r.id} view={r} now={now} selected={r.id === selected} onSelect={() => setSelected(r.id === selected ? null : r.id)} />)
                  ) : (
                    <li className="hh-strip-bay-slot hh-lane-slot">
                      <p className="hh-body-sm">
                        No pending Rounds · {a.callsign} is {a.liveness === "live" ? "Live" : a.liveness === "idle" ? "Idle" : "Gone"}
                      </p>
                    </li>
                  )}
                </ul>
              </li>
            );
          })}
        </ul>
        <aside className="hh-drawer" id="lane-drawer" aria-labelledby="drawer-h">
          <div className="hh-overlay-head">
            <h2 className="hh-heading-md" id="drawer-h">
              Round drawer
            </h2>
            {view ? (
              <button type="button" className="hh-icon-button" data-variant="ghost" data-size="sm" aria-label="Close Round drawer" onClick={() => setSelected(null)}>
                <Icon name="x" />
              </button>
            ) : null}
          </div>
          <div className="hh-overlay-body hh-stack">
            {view ? (
              <>
                <div className="hh-row">
                  <Callsign name={view.session.callsign} />
                  <span className="hh-mono-sm">{view.id}</span>
                  <span className="hh-badge" data-tone="pending">
                    Pending
                  </span>
                </div>
                <p className="hh-strip-header">{view.round.title}</p>
                {Object.keys(view.locks).length ? (
                  <span className="hh-badge" data-tone="warning">
                    <Icon name="lock" /> {Object.keys(view.locks).length} of {view.round.questions.length} locked · Round stays pending
                  </span>
                ) : null}
                <ol className="hh-strip-summary">
                  {view.round.questions.map((q, i) => (
                    <li key={q.id}>
                      <span className="hh-mono-sm">Q{i + 1}</span>
                      <span className="hh-body-sm">
                        <strong>{KIND_BADGE[q.kind]}.</strong> {q.prompt}
                        {view.locks[q.id] ? ` · Locked ${hhmm(view.locks[q.id]!.locked_at)}` : ""}
                      </span>
                    </li>
                  ))}
                </ol>
              </>
            ) : (
              <p className="hh-body-sm">Select a strip to see its Round here.</p>
            )}
          </div>
          {view ? (
            <div className="hh-overlay-foot">
              <a className="hh-button" href={`/rounds/${view.id}`} onClick={linkClick(`/rounds/${view.id}`)}>
                Open Round detail
              </a>
              <a
                className="hh-button"
                data-variant="primary"
                href={`/#${view.id}`}
                onClick={(e) => {
                  e.preventDefault();
                  openRound(view.id);
                }}
              >
                <Icon name="arrow-right" /> Open in Feed
              </a>
            </div>
          ) : null}
        </aside>
      </div>
    </>
  );
}

/** "CLAUDE·a", "CLAUDE·a and CODEX·b", "CLAUDE·a, CODEX·b and 2 more". */
function callsignList(agents: AgentView[]): string {
  const names = agents.map((a) => a.callsign);
  if (names.length <= 2) return names.join(" and ");
  return names.length === 3 ? `${names[0]}, ${names[1]} and ${names[2]}` : `${names[0]}, ${names[1]} and ${names.length - 2} more`;
}

/** Roster and Lanes (agent-identity and command-center specs), with the Forget alert dialog (one Agent, or every Gone one). */
export function Agents() {
  const agents = useStore((s) => s.agents);
  const rounds = useStore((s) => s.rounds);
  const [tab, setTab] = useState<"roster" | "lanes">("roster");
  const [forgetting, setForgetting] = useState<AgentView[] | null>(null);
  const [forgotten, setForgotten] = useState<{ agents: AgentView[]; at: string; rounds: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const messageDialog = useRef<HTMLDialogElement>(null);
  const messageOpener = useRef<HTMLElement | null>(null);
  const [messaging, setMessaging] = useState<MessageTarget | null>(null);
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [messageError, setMessageError] = useState<string | null>(null);
  const [sent, setSent] = useState<{ name: string; at: string; outcome: string } | null>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const tabs = useRef<Record<"roster" | "lanes", HTMLButtonElement | null>>({ roster: null, lanes: null });

  const gone = agents.filter((a) => a.liveness === "gone");

  function askForget(list: AgentView[]) {
    opener.current = document.activeElement as HTMLElement;
    setForgetting(list);
    dialog.current?.showModal();
    keep.current?.focus(); // focus starts on the safe action
  }

  function close() {
    dialog.current?.close();
    setForgetting(null);
    opener.current?.focus();
  }

  function confirm() {
    const list = forgetting;
    if (!list) return;
    dialog.current?.close();
    setForgetting(null);
    setError(null);
    Promise.allSettled(list.map((a) => forgetAgent(a.id))).then((results) => {
      const done = list.filter((_, i) => results[i]!.status === "fulfilled");
      const failed = results.flatMap((r, i) => (r.status === "rejected" ? [`${list[i]!.callsign}: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`] : []));
      if (done.length) {
        const ids = new Set(done.map((a) => a.id));
        const pendingIds = rounds.filter((r) => ids.has(r.session.id) && r.status === "pending").map((r) => r.id);
        setForgotten({ agents: done, at: new Date().toISOString(), rounds: pendingIds });
        announce(`${callsignList(done)} forgotten`);
        document.getElementById("agents-h")?.focus();
      }
      if (failed.length) setError(failed.join("; "));
    });
  }

  function askMessage(target: MessageTarget) {
    messageOpener.current = document.activeElement as HTMLElement;
    setMessaging(target);
    setMessageError(null);
    messageDialog.current?.showModal();
  }

  function onMessageClose() {
    setMessaging(null);
    setMessageError(null);
    const back = messageOpener.current;
    messageOpener.current = null;
    if (back?.isConnected) back.focus();
  }

  async function send(e: FormEvent) {
    e.preventDefault();
    const target = messaging;
    if (!target || sending) return;
    if (!body.trim()) {
      setMessageError("Write the Message first.");
      return;
    }
    setSending(true);
    setMessageError(null);
    try {
      const result = await target.send(body);
      setSent({ name: target.name, at: new Date().toISOString(), outcome: result.outcome });
      setBody("");
      messageDialog.current?.close();
      announce(`Message sent to ${target.name}`);
    } catch (err) {
      setMessageError(`Not sent · ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSending(false);
    }
  }

  function onTabKey(e: KeyboardEvent) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const next = e.key === "Home" ? "roster" : e.key === "End" ? "lanes" : tab === "roster" ? "lanes" : "roster";
    setTab(next);
    tabs.current[next]?.focus();
  }

  const forgettingIds = new Set(forgetting?.map((a) => a.id));
  const pendingOf = rounds.filter((r) => forgettingIds.has(r.session.id) && r.status === "pending").length;
  const bulk = (forgetting?.length ?? 0) > 1;
  const dialogSubject = forgetting ? (bulk ? `${forgetting.length} Gone Agents` : forgetting[0]!.callsign) : "";
  return (
    <section className="hh-page" aria-labelledby="agents-h">
      <div className="hh-page-head">
        <h1 className="hh-heading-lg" id="agents-h" tabIndex={-1}>
          Agents <span className="hh-mono">· {agents.length}</span>
        </h1>
        {gone.length ? (
          <button type="button" className="hh-button" data-size="sm" aria-haspopup="dialog" onClick={() => askForget(gone)}>
            <Icon name="trash" /> Forget {gone.length} Gone
          </button>
        ) : null}
      </div>
      <div className="hh-tabs" role="tablist" aria-label="Agents views">
        {(["roster", "lanes"] as const).map((t) => (
          <button
            key={t}
            ref={(el) => {
              tabs.current[t] = el;
            }}
            type="button"
            className="hh-tab"
            role="tab"
            id={`tab-${t}`}
            aria-selected={tab === t}
            aria-controls={`panel-${t}`}
            tabIndex={tab === t ? 0 : -1}
            onClick={() => setTab(t)}
            onKeyDown={onTabKey}
          >
            {t === "roster" ? "Roster" : "Lanes"}
          </button>
        ))}
      </div>
      <div className="hh-tab-panel hh-stack" role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === "roster" ? (
          <>
            {forgotten ? (
              <div className="hh-alert" data-tone="info" role="status">
                <span className="hh-badge" data-tone="info">
                  <Icon name="check" /> Forgotten
                </span>
                <strong>
                  {callsignList(forgotten.agents)} forgotten at {hhmm(forgotten.at)}
                </strong>
                <div className="hh-body-sm">
                  {forgotten.agents.length === 1 ? "It is" : "They are"} hidden from this roster until {forgotten.agents.length === 1 ? "it next calls" : "each next calls"} the Hub.
                  {forgotten.rounds.length ? ` ${forgotten.agents.length === 1 ? "Its" : "Their"} ${plural(forgotten.rounds.length, "pending Round")} ${forgotten.rounds.length === 1 ? "was" : "were"} cancelled and stay${forgotten.rounds.length === 1 ? "s" : ""} in the Feed and the log.` : ""}
                </div>
              </div>
            ) : null}
            {sent ? (
              <div className="hh-alert" data-tone="info" role="status">
                <span className="hh-badge" data-tone="success">
                  <Icon name="check" /> Sent
                </span>
                <strong>
                  Message sent to {sent.name} at {hhmm(sent.at)}
                </strong>
                <div className="hh-body-sm">{sent.outcome === "revived" ? "omp woke the parked session with it." : "omp put it into the session's conversation."} It is not kept in the Hub.</div>
              </div>
            ) : null}
            {error ? (
              <p className="hh-error" role="alert">
                <span className="hh-badge" data-tone="destructive">
                  Error
                </span>{" "}
                {error}
              </p>
            ) : null}
            {agents.length === 0 ? (
              <div className="hh-empty-state">
                <p className="hh-heading-md">No Agents yet.</p>
                <p className="hh-body-sm">A session appears here the first time it calls the Hub.</p>
              </div>
            ) : (
              <ul className="hh-agent-roster" aria-label={`Agents · ${agents.length}`} data-density="compact">
                {agents.map((a) => (
                  <AgentCard
                    key={a.id}
                    agent={a}
                    onForget={(agent) => askForget([agent])}
                    onMessage={(agent) => askMessage({ name: agent.callsign, pid: agent.omp?.pid ?? null, send: (body) => messageAgent(agent.id, body) })}
                  />
                ))}
              </ul>
            )}
            {ON_THIS_MAC ? <DetectedOmps agents={agents} onMessage={askMessage} /> : null}
          </>
        ) : (
          <Lanes agents={agents} rounds={rounds} />
        )}
      </div>
      <dialog ref={messageDialog} className="hh-dialog" aria-labelledby="message-h" aria-describedby="message-d" onClose={onMessageClose}>
        <form onSubmit={(e) => void send(e)}>
          <div className="hh-overlay-head">
            <h2 className="hh-heading-md" id="message-h">
              Message {messaging?.name ?? ""}
            </h2>
            <button type="button" className="hh-icon-button" data-variant="ghost" aria-label="Close" onClick={() => messageDialog.current?.close()}>
              <Icon name="x" />
            </button>
          </div>
          <div className="hh-overlay-body hh-stack">
            <p className="hh-body-sm" id="message-d">
              Goes straight into the running omp session{messaging?.pid ? ` (pid ${messaging.pid})` : ""}, as from you. It is not a Round: no Answer comes back, and the Hub keeps no copy.
            </p>
            <div className="hh-field">
              <label className="hh-label" htmlFor="message-body">
                Message
              </label>
              <textarea
                className="hh-textarea"
                id="message-body"
                rows={5}
                maxLength={MAX_MESSAGE_CHARS}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    e.currentTarget.form?.requestSubmit();
                  }
                }}
                aria-invalid={messageError ? true : undefined}
                aria-describedby={messageError ? "message-hint message-err" : "message-hint"}
                aria-keyshortcuts="Meta+Enter Control+Enter"
              />
              <p className="hh-hint" id="message-hint">
                ⌘↵ sends.
              </p>
            </div>
            {messageError ? (
              <p className="hh-error" id="message-err" role="alert">
                {messageError}
              </p>
            ) : null}
          </div>
          <div className="hh-overlay-foot">
            <button type="button" className="hh-button" data-variant="ghost" onClick={() => messageDialog.current?.close()}>
              Cancel <kbd className="hh-kbd" aria-hidden="true">Esc</kbd>
            </button>
            <button type="submit" className="hh-button" data-variant="primary" disabled={sending}>
              <Icon name="send" /> {sending ? "Sending…" : "Send"}
            </button>
          </div>
        </form>
      </dialog>
      <dialog
        ref={dialog}
        className="hh-dialog"
        role="alertdialog"
        aria-labelledby="forget-h"
        aria-describedby="forget-d"
        onCancel={(e) => {
          e.preventDefault();
          close();
        }}
      >
        <div className="hh-overlay-head">
          <h2 className="hh-heading-md" id="forget-h">
            Forget {dialogSubject}?
          </h2>
          <button type="button" className="hh-icon-button" data-variant="ghost" aria-label="Close" onClick={close}>
            <Icon name="x" />
          </button>
        </div>
        <div className="hh-overlay-body">
          <p className="hh-body" id="forget-d">
            {bulk ? `${callsignList(forgetting!)}. ` : ""}
            {pendingOf ? `${bulk ? "Their" : "Its"} ${plural(pendingOf, "pending Round")} ${pendingOf === 1 ? "is" : "are"} cancelled and stay${pendingOf === 1 ? "s" : ""} in the log as cancelled by you. ` : ""}
            {bulk ? "Each session is hidden from the roster until it next calls the Hub." : "The session is hidden from the roster until it next calls the Hub."}
          </p>
        </div>
        <div className="hh-overlay-foot">
          <button ref={keep} type="button" className="hh-button" onClick={close}>
            Keep {bulk ? "them" : dialogSubject}
          </button>
          <button type="button" className="hh-button" data-variant="destructive" onClick={confirm}>
            <Icon name="trash" /> Forget {dialogSubject}
          </button>
        </div>
      </dialog>
    </section>
  );
}
