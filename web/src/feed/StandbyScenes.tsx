import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import type { AgentView, LogEntry } from "../../../src/hub/engine.ts";
import { fetchLog } from "../api.ts";
import { callsignTone, countdown, hhmm, hhmmss, plural } from "../format.ts";
import { linkClick } from "../router.ts";

/** What every scene reads off the loop: the roster, the quiet timer and the Hub clock. */
export interface Loop {
  agents: AgentView[];
  onLoop: AgentView[];
  live: number;
  /** Epoch ms the Feed went quiet, or 0 when unknown. */
  quietSince: number;
  now: number;
}

export type Line = [station: string, words: string];

const CHATTER_MS = 8000;

/** A seeded generator, so a chart lands the same way on every visit. */
export function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hash(text: string): number {
  let h = 7;
  for (const ch of text) h = (h * 33 + ch.charCodeAt(0)) >>> 0;
  return h;
}

/** Loop chatter typed onto a teletype strip, one line every 8 s. Decorative, so hidden from assistive tech. */
export function Chatter({ lines }: { lines: Line[] }) {
  const [n, setN] = useState(() => Math.floor(Date.now() / CHATTER_MS));
  useEffect(() => {
    const id = setInterval(() => setN((v) => v + 1), CHATTER_MS);
    return () => clearInterval(id);
  }, []);
  const line = n % lines.length;
  const [station, words] = lines[line]!;
  return (
    <p className="hh-standby-chatter" aria-hidden="true">
      <span key={line} className="hh-standby-chatter-line">
        <span className="hh-standby-station">{station}</span> {words}
      </span>
    </p>
  );
}

export function Readouts({ items }: { items: [label: string, value: string][] }) {
  return (
    <dl className="hh-standby-readouts">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd className="hh-mono">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The title card and the chatter strip that answers it. `end` mirrors it to the right for scenes lit on the left. */
export function Caption(props: {
  title: [string, string];
  lead: string;
  readouts: [string, string][];
  chatter: Line[];
  align?: "end";
  children?: ReactNode;
}) {
  return (
    <div className="hh-standby-caption" data-align={props.align}>
      <div className="hh-standby-copy">
        <h2 className="hh-standby-title" id="standby-h">
          <span>{props.title[0]}</span> <span>{props.title[1]}</span>
        </h2>
        <p className="hh-standby-lead">{props.lead}</p>
        {props.children}
        <Readouts items={props.readouts} />
        <a className="hh-link" href="/log" onClick={linkClick("/log")}>
          Open answered log
        </a>
      </div>
      <Chatter lines={props.chatter} />
    </div>
  );
}

/** HUD brackets inside the letterbox and the legend with the live clock. */
export function Hud({ label, now, detail }: { label: string; now: number; detail?: string }) {
  const clock = hhmmss(new Date(now).toISOString());
  return (
    <div className="hh-standby-hud" aria-hidden="true">
      <span className="hh-standby-corner" data-corner="tl"></span>
      <span className="hh-standby-corner" data-corner="tr"></span>
      <span className="hh-standby-corner" data-corner="bl"></span>
      <span className="hh-standby-corner" data-corner="br"></span>
      <span className="hh-standby-hud-legend">
        <span>{label}</span>
        <span className="hh-mono">{detail ? `${detail} · ${clock}` : clock}</span>
      </span>
    </div>
  );
}

/**
 * The photograph as a 16:9 plate that covers the scene, so marks drawn in its 1920 × 1080 space stay on the objects they
 * point at whatever the viewport's shape. It focus-pulls in, then the camera pushes in slowly.
 */
function Plate({ children }: { children?: ReactNode }) {
  return (
    <div className="hh-standby-plate" aria-hidden="true">
      <div className="hh-standby-push">
        <span className="hh-standby-plate-photo"></span>
        {children}
      </div>
    </div>
  );
}

/** A point in the plate's 1920 × 1080 space as percentages of the plate, plus any custom properties for its motion. */
function at(x: number, y: number, vars: Record<string, string> = {}): CSSProperties {
  return { left: `${(x / 1920) * 100}%`, top: `${(y / 1080) * 100}%`, ...vars } as CSSProperties;
}

/** A label pinned to a point on the plate; `end` hangs it to the left of the point. */
function Tag(props: { x: number; y: number; agent?: string; status: string; name?: string; anchor?: "end" | "above" }) {
  return (
    <span className="hh-standby-tag" data-agent={props.agent} data-anchor={props.anchor} style={at(props.x, props.y)}>
      <small>{props.status}</small>
      {props.name}
    </span>
  );
}

type Spark = [x: number, y: number, vars: Record<string, string>];

/** Seeded points of light in a box on the plate, each with its own delay, period and size. `skip` boxes stay dark. */
function sparks(seed: number, count: number, box: [number, number, number, number], skip: [number, number, number, number][] = []): Spark[] {
  const rand = seeded(seed);
  const out: Spark[] = [];
  while (out.length < count) {
    const x = box[0] + rand() * (box[2] - box[0]);
    const y = box[1] + rand() * (box[3] - box[1]);
    const vars = { "--delay": `${(rand() * 6).toFixed(2)}s`, "--period": `${(2 + rand() * 4).toFixed(2)}s`, "--size": `${(2 + rand() * 3).toFixed(1)}px` };
    if (!skip.some(([x1, y1, x2, y2]) => x >= x1 && x <= x2 && y >= y1 && y <= y2)) out.push([x, y, vars]);
  }
  return out;
}

function Sparks({ points, kind }: { points: Spark[]; kind: string }) {
  return (
    <>
      {points.map(([x, y, vars], i) => (
        <span key={i} className="hh-standby-spark" data-kind={kind} style={at(x, y, vars)}></span>
      ))}
    </>
  );
}

/** A light crossing the frame along a row of the plate: a satellite, a shuttle, a meteor. */
function Flyby({ y, kind, delay }: { y: number; kind: string; delay: string }) {
  return <span className="hh-standby-flyby" data-kind={kind} style={at(0, y, { "--delay": delay })}></span>;
}

// Ambient motion, placed on the photographs (plate space).
/** Launch control: the console lamps along the desks, the lights up the launch tower. */
const HOLD_CONSOLES = sparks(3, 22, [40, 900, 1880, 960]);
const HOLD_TOWER = sparks(5, 9, [600, 280, 780, 640]);
const HOLD_LAMPS: [number, number][] = [
  [824, 116],
  [950, 116],
  [1074, 116],
];
const HOLD_VAPOUR: [number, number, string][] = [
  [1120, 650, "0s"],
  [1260, 640, "3s"],
  [1010, 670, "6s"],
  [1380, 660, "9s"],
];
/** The deck: the catapult's chase lights from the deck edge to the craft, the floodlights on their poles. */
const DECK_CHASE = Array.from({ length: 14 }, (_, i): [number, number] => [560 + (620 * i) / 13, 500 - (155 * i) / 13]);
const DECK_FLOODS = sparks(8, 6, [620, 240, 1720, 260]);
/** The sky: glints across open sky, clear of the telescope and the dome. */
const SKY_GLINTS = sparks(13, 46, [0, 0, 1560, 900], [
  [160, 560, 1060, 1080],
  [1300, 300, 1920, 1080],
]);
/** The night side: city lights below, lightning in the clouds. */
const NIGHT_CITIES = sparks(21, 34, [120, 660, 760, 920]);
const NIGHT_FLASHES: [number, number, string, string][] = [
  [500, 110, "1s", "7s"],
  [190, 210, "4s", "11s"],
];

const quietFor = (loop: Loop): string => (loop.quietSince > 0 ? countdown(loop.now - loop.quietSince) : "00:00");
const seen = (a: AgentView): string => `idle since ${hhmm(a.last_seen)}`;

// ── Planned hold: launch control, the count held at T–0 ────────────────────────────────────────────────

export function HoldScene({ loop }: { loop: Loop }) {
  const stations = loop.onLoop.slice(0, 6);
  const idle = loop.onLoop.length - loop.live;
  const chatter: Line[] = [
    ["FLIGHT", "All stations, status check for continued hold."],
    ...stations.map((a): Line => ["POLL", a.liveness === "live" ? `${a.callsign}, GO.` : `${a.callsign}, STANDBY, ${seen(a)}.`]),
    ["GC", "Pad secure. Vapour venting nominal."],
    ["FLIGHT", "Hold is planned. The count resumes on the next Round."],
  ];
  return (
    <>
      <Plate>
        {HOLD_LAMPS.map(([x, y], i) => (
          <span key={x} className="hh-standby-lamp" style={at(x, y, { "--delay": `${i * 0.4}s` })}></span>
        ))}
        {HOLD_VAPOUR.map(([x, y, delay]) => (
          <span key={x} className="hh-standby-vapour" style={at(x, y, { "--delay": delay })}></span>
        ))}
        <Sparks points={HOLD_TOWER} kind="tower" />
        <Sparks points={HOLD_CONSOLES} kind="console" />
      </Plate>
      <Hud label="Launch control · planned hold" detail={plural(loop.onLoop.length, "station")} now={loop.now} />
      <section className="hh-standby-panel" aria-label="Status check">
        <h3>Status check · continued hold</h3>
        {stations.length === 0 ? (
          <p className="hh-standby-panel-row">No stations on the loop</p>
        ) : (
          <ul>
            {stations.map((a) => (
              <li key={a.id} className="hh-standby-panel-row">
                <span className="hh-standby-swatch" data-agent={callsignTone(a.callsign)}>
                  {a.callsign}
                </span>
                <span data-call={a.liveness === "live" ? "go" : "standby"}>{a.liveness === "live" ? "GO" : "STANDBY"}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <Caption
        title={["Planned", "hold"]}
        lead="Count holding at T–0. It resumes when an Agent sends a Round."
        readouts={[
          ["Stations", `${loop.onLoop.length} · ${loop.live} GO · ${idle} STANDBY`],
          ...(loop.quietSince > 0 ? ([["Quiet since", hhmm(new Date(loop.quietSince).toISOString())]] as [string, string][]) : []),
        ]}
        chatter={chatter}
      >
        <p className="hh-standby-clock">
          <span>T–0 hold</span> +{quietFor(loop)}
        </p>
      </Caption>
    </>
  );
}

// ── Deck secure: the carrier's flight deck, Live Agents on the catapult, Idle ones chocked ────────────────

/** Pins on the plotting board and the craft on catapult 2, in the plate's 1920 × 1080 space. */
const PINS: { pin: [number, number]; tag: [number, number]; anchor?: "end" }[] = [
  { pin: [530, 650], tag: [450, 560], anchor: "end" },
  { pin: [800, 560], tag: [700, 470], anchor: "end" },
  { pin: [930, 760], tag: [1010, 860] },
];
/** The tag hangs left of the craft's nose, clear of the deck board under the HUD legend. */
const CATAPULT = { pin: [1180, 260] as [number, number], tag: [1060, 190] as [number, number] };

export function DeckScene({ loop }: { loop: Loop }) {
  const idle = loop.onLoop.filter((a) => a.liveness === "idle");
  const live = loop.onLoop.filter((a) => a.liveness === "live");
  const gone = loop.agents.filter((a) => a.liveness === "gone");
  const below = gone.length;
  const onCat = live[0];
  const pinned = idle.slice(0, PINS.length);
  const names = (list: AgentView[]): string => (list.length ? list.map((a) => a.callsign).join(" · ") : "none");
  return (
    <>
      <Plate>
        <Flyby y={90} kind="shuttle" delay="4s" />
        {DECK_CHASE.map(([x, y], i) => (
          <span key={i} className="hh-standby-chase" style={at(x, y, { "--delay": `${i * 0.09}s` })}></span>
        ))}
        <span className="hh-standby-vapour" data-kind="steam" style={at(1300, 320, { "--delay": "0s" })}></span>
        <span className="hh-standby-vapour" data-kind="steam" style={at(1240, 330, { "--delay": "5s" })}></span>
        <Sparks points={DECK_FLOODS} kind="flood" />
        <svg className="hh-standby-overlay" viewBox="0 0 1920 1080" focusable="false">
          {pinned.map((a, i) => (
            <g key={a.id} data-agent={callsignTone(a.callsign)}>
              <line x1={PINS[i]!.pin[0]} y1={PINS[i]!.pin[1]} x2={PINS[i]!.tag[0]} y2={PINS[i]!.tag[1]} />
              <circle cx={PINS[i]!.pin[0]} cy={PINS[i]!.pin[1]} r="7" />
            </g>
          ))}
          {onCat ? (
            <g data-agent={callsignTone(onCat.callsign)} data-live="true">
              <line x1={CATAPULT.pin[0]} y1={CATAPULT.pin[1]} x2={CATAPULT.tag[0]} y2={CATAPULT.tag[1]} />
              <circle cx={CATAPULT.pin[0]} cy={CATAPULT.pin[1]} r="7" />
            </g>
          ) : null}
        </svg>
        {pinned.map((a, i) => (
          <Tag key={a.id} x={PINS[i]!.tag[0]} y={PINS[i]!.tag[1]} anchor={PINS[i]!.anchor} agent={callsignTone(a.callsign)} status={`Chocked · ${seen(a)}`} name={a.callsign} />
        ))}
        {onCat ? (
          <Tag
            x={CATAPULT.tag[0]}
            y={CATAPULT.tag[1]}
            anchor="end"
            agent={callsignTone(onCat.callsign)}
            status={live.length > 1 ? `Cat 2 · live · +${live.length - 1} waiting` : "Cat 2 · live · steam up"}
            name={onCat.callsign}
          />
        ) : null}
      </Plate>
      <Hud label="Flight deck control" detail={plural(loop.agents.length, "craft", "craft")} now={loop.now} />
      <section className="hh-standby-panel" aria-label="Deck board">
        <h3>Flight deck control · board</h3>
        <ul>
          <li className="hh-standby-panel-row">
            <span data-call="muted">On deck</span>
            <span className="hh-standby-panel-names">{names(idle)}</span>
            <span data-call="go">{idle.length}</span>
          </li>
          <li className="hh-standby-panel-row">
            <span data-call="muted">On cat</span>
            <span className="hh-standby-panel-names">{names(live)}</span>
            <span data-call="go">{live.length}</span>
          </li>
          <li className="hh-standby-panel-row">
            <span data-call="muted">Below</span>
            <span className="hh-standby-panel-names">{names(gone)}</span>
            <span data-call="go">{below}</span>
          </li>
        </ul>
      </section>
      <Caption
        align="end"
        title={["Deck", "secure"]}
        lead="All craft spotted. The next Round launches from the catapult."
        readouts={[
          ["Quiet for", quietFor(loop)],
          ["Deck", `${idle.length} on deck · ${live.length} on cat · ${below} below`],
        ]}
        chatter={[
          ["CAT 2", "Steam up. Nobody's asked."],
          ["HANDLER", "Deck spotted. Every craft has its washer."],
          ["AIR BOSS", "Deck is quiet. Keep it that way."],
          ["LSO", "No traps inbound. Hook down when they ask."],
          ["BELOW", "Hangar crew standing by at the elevators."],
        ]}
      />
    </>
  );
}

// ── Today's sky: every Round answered today is a star, every Agent a constellation ─────────────────────

/** Sky clear of the telescope and the title card, brightest constellation first (plate space: x1, y1, x2, y2). */
const REGIONS: [number, number, number, number][] = [
  [260, 150, 600, 340],
  [660, 130, 1000, 290],
  [1130, 150, 1470, 330],
  [940, 400, 1150, 580],
  [560, 330, 800, 460],
];
const MAX_STARS = 7;
/** The amber star in the photograph: the newest Round on the chart. */
const NEWEST: [number, number] = [1256, 544];

interface Constellation {
  callsign: string;
  count: number;
  stars: [number, number][];
}

function chart(entries: LogEntry[]): { constellations: Constellation[]; newest: LogEntry | null } {
  const counts = new Map<string, number>();
  let newest: LogEntry | null = null;
  for (const e of entries) {
    counts.set(e.meta.callsign, (counts.get(e.meta.callsign) ?? 0) + 1);
    if (!newest || e.answer.decided_at > newest.answer.decided_at) newest = e;
  }
  const ranked = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, REGIONS.length);
  const constellations = ranked.map(([callsign, count], i): Constellation => {
    const [x1, y1, x2, y2] = REGIONS[i]!;
    const rand = seeded(hash(callsign));
    // The newest Round shines on its own as the amber star.
    const n = Math.min(MAX_STARS, callsign === newest?.meta.callsign ? count - 1 : count);
    const stars = Array.from({ length: n }, (): [number, number] => [x1 + rand() * (x2 - x1), y1 + rand() * (y2 - y1)]);
    return { callsign, count, stars: stars.sort((a, b) => a[0] - b[0]) };
  });
  return { constellations, newest };
}

function startOfToday(now: number): string {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

export function SkyScene({ loop }: { loop: Loop }) {
  const [entries, setEntries] = useState<LogEntry[] | null | "failed">(null);
  useEffect(() => {
    let live = true;
    fetchLog({ from: startOfToday(Date.now()) })
      .then((r) => live && setEntries(r.entries))
      .catch(() => live && setEntries("failed"));
    return () => {
      live = false;
    };
  }, []);
  const list = Array.isArray(entries) ? entries : [];
  const { constellations, newest } = chart(list);
  const brightest = constellations[0];
  const lead =
    entries === "failed"
      ? "Sky chart unavailable. The answered log did not load."
      : entries === null
        ? "Charting today's Rounds."
        : list.length === 0
          ? "No Rounds charted today. The first one becomes a star."
          : `${plural(list.length, "Round")} charted today. The next one becomes a star.`;
  const latest = newest ? hhmm(newest.answer.decided_at) : null;
  const day = new Date(loop.now).toLocaleDateString([], { day: "numeric", month: "short" });
  return (
    <>
      <Plate>
        <Sparks points={SKY_GLINTS} kind="glint" />
        <Flyby y={120} kind="meteor" delay="3s" />
        <svg className="hh-standby-overlay" viewBox="0 0 1920 1080" focusable="false">
          {constellations.map((c) => (
            <g key={c.callsign} data-agent={callsignTone(c.callsign)}>
              {c.stars.length > 1 ? <polyline pathLength={1} points={c.stars.map(([x, y]) => `${x},${y}`).join(" ")} /> : null}
              {c.stars.map(([x, y], i) => (
                <g key={i} className="hh-standby-node" data-twinkle={i % 3 === 0 || undefined}>
                  <circle cx={x} cy={y} r="11" />
                  <circle cx={x} cy={y} r="4.5" />
                </g>
              ))}
            </g>
          ))}
          {newest ? (
            <g className="hh-standby-newest">
              <circle cx={NEWEST[0]} cy={NEWEST[1]} r="22" />
              <circle cx={NEWEST[0]} cy={NEWEST[1]} r="40" />
              <line x1={NEWEST[0] + 28} y1={NEWEST[1] + 20} x2={NEWEST[0] + 110} y2={NEWEST[1] + 70} />
            </g>
          ) : null}
        </svg>
        {constellations.map((c, i) => {
          const [x1, , , y2] = REGIONS[i]!;
          return <Tag key={c.callsign} x={x1} y={y2 + 40} agent={callsignTone(c.callsign)} status={plural(c.count, "Round")} name={c.callsign} />;
        })}
        {newest ? <Tag x={NEWEST[0] + 110} y={NEWEST[1] + 70} status={`Newest star · answered ${latest}`} name={newest.meta.callsign} /> : null}
      </Plate>
      <Hud label="Observatory · sky chart" detail={day} now={loop.now} />
      <Caption
        title={["Today's", "sky"]}
        lead={lead}
        readouts={[
          ["Charted", `${plural(list.length, "star")} · ${plural(constellations.length, "constellation")}`],
          ...(brightest ? ([["Brightest", `${brightest.callsign} (${brightest.count})`]] as [string, string][]) : []),
        ]}
        chatter={[
          ...(brightest ? ([["SCIENCE", `Constellation catalogued: ${constellations[constellations.length - 1]!.callsign}.`]] as Line[]) : []),
          ...(latest ? ([["NAV", `Sky unchanged since ${latest}.`]] as Line[]) : []),
          ["OBS", "Dome open. Seeing is excellent."],
          ["SCIENCE", "Every star up there was a decision."],
          ["OBS", "Telescope tracking. Nothing new to point at."],
        ]}
      />
    </>
  );
}

// ── Night side: the station in Earth's shadow, Agents on tracks parallel to the limb ─────────────────────

/** The limb as a circle in plate space, and the tracks above it. */
const LIMB = { cx: 980, cy: 3758, r: 3240 };
const NIGHT_TRACKS = [60, 130, 215];
/** Bearings from the plate's centre line for up to six craft, spread so their labels clear each other. */
const NIGHT_BEARINGS = [-11, -4.5, 4, 10.5, -15, 14.5];
const MARKS = Array.from({ length: 17 }, (_, i) => -16 + i * 2);

function onTrack(offset: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [LIMB.cx + (LIMB.r + offset) * Math.sin(a), LIMB.cy - (LIMB.r + offset) * Math.cos(a)];
}

export function NightScene({ loop }: { loop: Loop }) {
  const craft = loop.onLoop.slice(0, NIGHT_BEARINGS.length);
  return (
    <>
      <Plate>
        <span className="hh-standby-sunrise"></span>
        {NIGHT_FLASHES.map(([x, y, delay, period]) => (
          <span key={x} className="hh-standby-flash" style={at(x, y, { "--delay": delay, "--period": period })}></span>
        ))}
        <Sparks points={NIGHT_CITIES} kind="city" />
        <Flyby y={250} kind="satellite" delay="6s" />
        <svg className="hh-standby-overlay" viewBox="0 0 1920 1080" focusable="false">
          {NIGHT_TRACKS.map((offset, i) => (
            <circle key={offset} className="hh-standby-night-track" data-ring={i + 1} cx={LIMB.cx} cy={LIMB.cy} r={LIMB.r + offset} />
          ))}
          {MARKS.map((deg) => {
            const [x1, y1] = onTrack(40, deg);
            const [x2, y2] = onTrack(52, deg);
            return <line key={deg} className="hh-standby-night-mark" x1={x1} y1={y1} x2={x2} y2={y2} />;
          })}
        </svg>
        {/* The craft slide along their tracks: the layer turns about the limb's centre, which the tracks share. */}
        <div className="hh-standby-orbiting">
          <svg className="hh-standby-overlay" viewBox="0 0 1920 1080" focusable="false">
            {craft.map((a, i) => {
              const [x, y] = onTrack(NIGHT_TRACKS[i % NIGHT_TRACKS.length]!, NIGHT_BEARINGS[i]!);
              return (
                <g key={a.id} data-agent={callsignTone(a.callsign)} data-idle={a.liveness === "idle" || undefined} transform={`translate(${x} ${y})`}>
                  <rect className="hh-standby-night-craft" x="-8" y="-8" width="16" height="16" transform="rotate(45)" />
                </g>
              );
            })}
          </svg>
          {craft.map((a, i) => {
            const [x, y] = onTrack(NIGHT_TRACKS[i % NIGHT_TRACKS.length]!, NIGHT_BEARINGS[i]!);
            return <Tag key={a.id} x={x + 18} y={y - 14} anchor="above" agent={callsignTone(a.callsign)} status={a.liveness === "live" ? "Live" : seen(a)} name={a.callsign} />;
          })}
        </div>
      </Plate>
      <Hud label="Station track · night pass" detail={`In shadow ${quietFor(loop)}`} now={loop.now} />
      <Caption
        title={["Night", "side"]}
        lead="Station in shadow. Dawn comes with the next Round."
        readouts={[
          ["In shadow", quietFor(loop)],
          ["Local", hhmm(new Date(loop.now).toISOString())],
          ["On the loop", `${plural(loop.onLoop.length, "craft", "craft")} · ${loop.live} live`],
        ]}
        chatter={[
          ["EECOM", "Running on batteries and patience."],
          ["THERMAL", "Radiators cold-soaked. Fine."],
          ["GNC", "Attitude hold. The sun comes up on the next Round."],
          ["COMMS", "City lights below, Agents on the loop."],
          ["FLIGHT", "Quiet pass. Enjoy the view."],
        ]}
      />
    </>
  );
}
