import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { callsignTone, countdown, plural } from "../format.ts";
import { isTextField } from "../keys.tsx";
import { useNow, useStore } from "../store.ts";
import { Caption, Chatter, DeckScene, hash, HoldScene, Hud, NightScene, Readouts, seeded, SkyScene, type Line, type Loop } from "./StandbyScenes.tsx";

/** Mission-control chatter for a quiet Feed: station, line. Decorative, so hidden from assistive tech. */
const CHATTER: Line[] = [
  ["CAPCOM", "Agents are thinking. Allegedly."],
  ["FIDO", "Trajectory nominal. Nobody needs you."],
  ["COMMS", "Subspace array listening on every band."],
  ["NAV", "Hyperlane clear all the way to the next Round."],
  ["OPS", "Coffee synthesiser status: GO."],
  ["SCIENCE", "Zero anomalies detected. Suspicious."],
  ["RETRO", "Nothing to abort. Yet."],
  ["SURGEON", "Flight director heart rate nominal."],
  ["HELM", "Holding orbit. Hands off the big red button."],
  ["FLIGHT", "Houston, we have no problems."],
];

/** Craft on the scope: up to six live or idle Agents, one per agent colour. */
const MAX_CRAFT = 6;
const RINGS = 3;

interface Craft {
  callsign: string;
  tone: string;
  idle: boolean;
}

type Star = [x: number, y: number, r: number, twinkle: boolean];

function stars(seed: number, count: number, w: number, h: number, size: [number, number]): Star[] {
  const rand = seeded(seed);
  return Array.from({ length: count }, () => [rand() * w, rand() * h, size[0] + rand() * (size[1] - size[0]), rand() < 0.22]);
}

/** Stars inside the chart's -100..100 space. */
const CHART_STARS = stars(11, 24, 200, 200, [0.4, 0.9]).map(([x, y, r, t]): Star => [x - 100, y - 100, r, t]);
/** Bright glints over the sky photo, twinkling and drifting on their own depth (1600 × 1000, sliced to fit). */
const GLINTS = stars(9, 18, 1600, 1000, [1.4, 2.4]);

/** Orbit track radii in the chart's units: around the drawn planet (compact) or the photographed Earth (full). */
const TRACKS = { compact: [34, 56, 78], full: [46, 63, 82] };

/** Bearing ticks round the bezel: a long one every 30°, a short one every 10°. */
const TICKS = Array.from({ length: 36 }, (_, i) => i * 10);

function Scope({ craft, full }: { craft: Craft[]; full: boolean }) {
  const tracks = TRACKS[full ? "full" : "compact"];
  return (
    <div className="hh-standby-scope" aria-hidden="true">
      <div className="hh-standby-well">
        <svg className="hh-standby-chart" viewBox="-100 -100 200 200" focusable="false">
          {CHART_STARS.map(([x, y, r, twinkle], i) => (
            <circle key={i} className="hh-standby-star" data-twinkle={twinkle || undefined} cx={x} cy={y} r={r} />
          ))}
          <g className="hh-standby-grid">
            {tracks.map((r) => (
              <circle key={r} className="hh-standby-track" r={r} />
            ))}
            <circle r="92" />
            <line x1="-92" y1="0" x2="92" y2="0" />
            <line x1="0" y1="-92" x2="0" y2="92" />
          </g>
          <g className="hh-standby-ticks">
            {TICKS.map((deg) => (
              <line key={deg} x1="0" y1={-92} x2="0" y2={deg % 30 === 0 ? -86 : -89} transform={`rotate(${deg})`} />
            ))}
          </g>
          {full ? (
            <g className="hh-standby-bearings">
              {TICKS.filter((deg) => deg % 30 === 0).map((deg) => {
                const a = ((deg - 90) * Math.PI) / 180;
                return (
                  <text key={deg} x={Math.cos(a) * 96.5} y={Math.sin(a) * 96.5}>
                    {String(deg).padStart(3, "0")}
                  </text>
                );
              })}
            </g>
          ) : null}
          {full ? null : (
            <g className="hh-standby-planet">
              <circle className="hh-standby-atmosphere" r="19" />
              <ellipse className="hh-standby-ring" data-half="back" rx="25" ry="6.5" transform="rotate(-18)" />
              <circle className="hh-standby-globe" r="14" />
              <path d="M 0 -14 A 14 14 0 0 1 0 14 A 6 14 0 0 1 0 -14 Z" className="hh-standby-terminator" />
              <path className="hh-standby-ring" d="M -23.8 7.7 A 25 6.5 -18 0 0 23.8 -7.7" />
            </g>
          )}
        </svg>
        <span className="hh-standby-sweep"></span>
        {full ? <span className="hh-standby-earth"></span> : null}
        <span className="hh-standby-sky">
          <span className="hh-standby-meteor"></span>
        </span>
        <span className="hh-standby-orbit" data-ring="3" style={{ "--phase": 0.58 } as CSSProperties}>
          <span className="hh-standby-craft" data-relay="true">
            <span className="hh-standby-craft-mark"></span>
            <span className="hh-standby-craft-label">HUB</span>
          </span>
        </span>
        {craft.map((c, i) => (
          <span
            key={c.callsign}
            className="hh-standby-orbit"
            data-ring={(i % RINGS) + 1}
            style={{ "--phase": (hash(c.callsign) % 360) / 360, "--ping-delay": `${i * 0.7}s` } as CSSProperties}
          >
            <span className="hh-standby-craft" data-agent={c.tone} data-idle={c.idle || undefined}>
              <span className="hh-standby-craft-mark"></span>
              <span className="hh-standby-craft-label">{c.callsign}</span>
            </span>
          </span>
        ))}
      </div>
    </div>
  );
}

/** The open sky of the full scene: the Milky Way photograph, a sun glare with its streak, and drifting glints. */
function Space() {
  return (
    <div className="hh-standby-space" aria-hidden="true">
      <span className="hh-standby-photo"></span>
      <svg className="hh-standby-glints" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice" focusable="false">
        {GLINTS.map(([x, y, r, twinkle], i) => (
          <circle key={i} className="hh-standby-star" data-twinkle={twinkle || undefined} cx={x} cy={y} r={r} />
        ))}
      </svg>
      <span className="hh-standby-sun"></span>
      <span className="hh-standby-streak"></span>
    </div>
  );
}

type SceneName = "orbit" | "hold" | "deck" | "sky" | "night";

const FIREFLY = "Backdrop generated with Adobe Firefly";
const SCENES: Record<SceneName, { title: string; credit: string }> = {
  orbit: { title: "Holding orbit", credit: "Earth: NASA/NOAA Suomi NPP · Milky Way: ESO/S. Brunier, CC BY 4.0" },
  hold: { title: "Planned hold", credit: FIREFLY },
  deck: { title: "Deck secure", credit: FIREFLY },
  sky: { title: "Today's sky", credit: FIREFLY },
  night: { title: "Night side", credit: FIREFLY },
};

/** A quiet Feed moves to another scene after five minutes on one. */
const ROTATE_MS = 5 * 60_000;
/** The transit: shutters close over the old scene, the new one swaps in behind them at the midpoint, then they open. */
const TRANSIT_MS = 4000;
/** `s` / `Shift+S` step through the scenes in this order. */
const ORDER = Object.keys(SCENES) as SceneName[];

/** The scene last shown, so coming back to a quiet Feed opens on a different one. */
let lastScene: SceneName | null = null;

function pickScene(not: SceneName | null): SceneName {
  const names = ORDER.filter((s) => s !== not);
  return names[Math.floor(Math.random() * names.length)]!;
}

/**
 * A random scene on arrival, then a transit to another random one after ROTATE_MS on each. `change` runs the same
 * transit to a chosen scene (the keys) and restarts the clock. Reduced motion swaps without the transit.
 */
function useScene(): { scene: SceneName; transit: SceneName | null; change: (next: SceneName) => void } {
  const [scene, setScene] = useState(() => pickScene(lastScene));
  const [transit, setTransit] = useState<SceneName | null>(null);
  const timers = useRef<number[]>([]);
  const change = useCallback((next: SceneName) => {
    for (const t of timers.current) window.clearTimeout(t);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setTransit(null);
      setScene(next);
      return;
    }
    setTransit(next);
    timers.current = [window.setTimeout(() => setScene(next), TRANSIT_MS / 2), window.setTimeout(() => setTransit(null), TRANSIT_MS)];
  }, []);
  useEffect(() => {
    lastScene = scene;
    const id = window.setTimeout(() => change(pickScene(scene)), ROTATE_MS);
    return () => window.clearTimeout(id);
  }, [scene, change]);
  useEffect(
    () => () => {
      for (const t of timers.current) window.clearTimeout(t);
    },
    [],
  );
  return { scene, transit, change };
}

function OrbitScene({ loop, craft }: { loop: Loop; craft: Craft[] }) {
  return (
    <>
      <Space />
      <div className="hh-standby-stage">
        <div className="hh-standby-drift">
          <Scope craft={craft} full={true} />
        </div>
      </div>
      <Hud label="Deep space track" detail={plural(craft.length + 1, "craft", "craft")} now={loop.now} />
      <Caption
        title={["Holding", "orbit"]}
        lead="No pending Rounds. Agents ask through the Hub Skill; a new Round lands here the moment it is sent."
        readouts={[
          ...(loop.quietSince > 0 ? ([["Quiet for", countdown(loop.now - loop.quietSince)]] as [string, string][]) : []),
          ["On the loop", `${plural(loop.onLoop.length, "Agent")} · ${loop.live} live`],
        ]}
        chatter={CHATTER}
      />
    </>
  );
}

/** The full Standby: one scene at a time behind the shell, with the letterbox, the credit and the transit over it. */
function Stage({ loop, craft }: { loop: Loop; craft: Craft[] }) {
  const { scene, transit, change } = useScene();
  const shortcuts = useStore((s) => s.settings.shortcuts);
  // The scene a key steps from: the one arriving, while a transit runs.
  const current = transit ?? scene;

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key.toLowerCase() !== "s" || !shortcuts || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTextField(e.target as Element) || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      const step = e.shiftKey ? -1 : 1;
      change(ORDER[(ORDER.indexOf(current) + step + ORDER.length) % ORDER.length]!);
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [shortcuts, current, change]);

  return (
    <section className="hh-standby" data-size="full" aria-labelledby="standby-h">
      {/* Distinct key spaces: the arriving scene and the transit carrying it share a name mid-transit. */}
      <div key={`scene-${scene}`} className="hh-standby-scene" data-scene={scene} data-leaving={(transit !== null && transit !== scene) || undefined}>
        {scene === "orbit" ? (
          <OrbitScene loop={loop} craft={craft} />
        ) : scene === "hold" ? (
          <HoldScene loop={loop} />
        ) : scene === "deck" ? (
          <DeckScene loop={loop} />
        ) : scene === "sky" ? (
          <SkyScene loop={loop} />
        ) : (
          <NightScene loop={loop} />
        )}
      </div>
      <span className="hh-standby-letterbox" data-edge="top" aria-hidden="true"></span>
      <span className="hh-standby-letterbox" data-edge="bottom" aria-hidden="true"></span>
      {shortcuts ? (
        <p className="hh-standby-keys">
          <kbd className="hh-kbd">S</kbd>
          <span>
            next scene · <span className="hh-mono">{ORDER.indexOf(current) + 1}/{ORDER.length}</span> {SCENES[current].title}
          </span>
        </p>
      ) : null}
      <p className="hh-standby-credit">{SCENES[scene].credit}</p>
      {transit ? (
        <div key={`transit-${transit}`} className="hh-standby-transit" aria-hidden="true">
          <span className="hh-standby-shutter" data-edge="top"></span>
          <span className="hh-standby-shutter" data-edge="bottom"></span>
          <span className="hh-standby-transit-line"></span>
          <span className="hh-standby-transit-label">
            <span>Transit</span> {SCENES[transit].title}
          </span>
        </div>
      ) : null}
    </section>
  );
}

/**
 * The Feed with nothing pending. The full scene is a cinematic backdrop behind the whole shell for an empty Feed: one of
 * five scenes (the tracking scope in orbit, launch control on a planned hold, the carrier's flight deck, today's sky
 * chart, the station's night pass), each drawing the session's Agents and how long the Feed has been quiet. `compact`
 * is the scope as a strip above Rounds that ended in place.
 */
export function Standby({ compact }: { compact: boolean }) {
  const agents = useStore((s) => s.agents);
  const rounds = useStore((s) => s.rounds);
  const liveSince = useStore((s) => s.liveSince);
  const now = useNow();

  const onLoop = agents.filter((a) => a.liveness !== "gone");
  const live = onLoop.filter((a) => a.liveness === "live").length;
  const craft = onLoop.slice(0, MAX_CRAFT).map((a) => ({ callsign: a.callsign, tone: callsignTone(a.callsign), idle: a.liveness === "idle" }));
  // Quiet since the last Round ended, or since this tab went Live, whichever is later.
  const quietSince = Math.max(
    liveSince ? Date.parse(liveSince) : 0,
    ...rounds.map((r) => (r.answer?.decided_at ? Date.parse(r.answer.decided_at) : 0)),
  );
  const loop: Loop = { agents, onLoop, live, quietSince, now };

  if (!compact) return <Stage loop={loop} craft={craft} />;
  return (
    <section className="hh-standby" data-size="compact" aria-labelledby="standby-h">
      <Scope craft={craft} full={false} />
      <div className="hh-standby-copy">
        <h2 className="hh-heading-md" id="standby-h">
          No pending Rounds. Holding orbit.
        </h2>
        <Readouts
          items={[
            ...(quietSince > 0 ? ([["Quiet for", countdown(now - quietSince)]] as [string, string][]) : []),
            ["On the loop", `${plural(onLoop.length, "Agent")} · ${live} live`],
          ]}
        />
        <Chatter lines={CHATTER} />
      </div>
    </section>
  );
}
