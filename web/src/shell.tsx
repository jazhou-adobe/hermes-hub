import { useEffect, useRef, useState, type ReactNode } from "react";
import { Agents } from "./agents/Agents.tsx";
import { RoundDetailPage } from "./detail/RoundDetail.tsx";
import { ReviewViewer } from "./review/Viewer.tsx";
import { Reviews } from "./review/Reviews.tsx";
import { Feed } from "./feed/Feed.tsx";
import { hhmm, plural } from "./format.ts";
import { Icon, type IconName } from "./icons.tsx";
import { isTextField, KeyMapDialog, showKeyMap } from "./keys.tsx";
import { Log } from "./log/Log.tsx";
import { linkClick, navigate, parseRoute, usePath } from "./router.ts";
import { CaptureDialog } from "./sparks/Capture.tsx";
import { Settings, THEME_NAMES } from "./settings/Settings.tsx";
import { SparkPage } from "./sparks/SparkPage.tsx";
import { Sparks } from "./sparks/Sparks.tsx";
import { THEMES } from "../../src/settings.ts";
import { saveSettings } from "./api.ts";
import { announce, applySettings, dismissToast, openRound, useStore, type Toast } from "./store.ts";

const TOAST_BADGE: Record<Exclude<Toast["kind"], "handoff" | "spark">, { word: string; tone: string }> = {
  new: { word: "New Round", tone: "pending" },
  lock: { word: "Lock in 15 s", tone: "warning" },
  suggestion: { word: "Suggestion ready", tone: "info" },
};

/**
 * The app bar's quick theme toggle: steps to the next theme in Settings' order and saves it as Settings › Appearance
 * does (the Hub keeps it, so every device follows). Refused while the Hub is unreachable; a failed save puts the theme back.
 */
function ThemeToggle() {
  const settings = useStore((s) => s.settings);
  const live = useStore((s) => s.connection === "live");
  const next = THEMES[(THEMES.indexOf(settings.theme) + 1) % THEMES.length]!;
  const label = `Theme: ${THEME_NAMES[settings.theme]}. Switch to ${THEME_NAMES[next]}`;
  function toggle() {
    const previous = settings;
    applySettings({ ...settings, theme: next });
    saveSettings({ theme: next })
      .then(applySettings)
      .catch(() => {
        applySettings(previous);
        announce(`Theme not saved · still ${THEME_NAMES[previous.theme]}`);
      });
  }
  return (
    <span className="hh-tooltip-anchor">
      <button type="button" className="hh-icon-button" data-variant="ghost" aria-label={label} aria-describedby="tip-theme" disabled={!live} onClick={toggle}>
        <Icon name="theme" />
      </button>
      <span className="hh-tooltip" role="tooltip" id="tip-theme">
        {THEME_NAMES[settings.theme]} · switch to {THEME_NAMES[next]}
      </span>
    </span>
  );
}

function ConnectionValue() {
  const connection = useStore((s) => s.connection);
  const liveSince = useStore((s) => s.liveSince);
  const retryIn = useStore((s) => s.retryIn);
  const lastUpdate = useStore((s) => s.lastUpdate);
  const word = { connecting: "Connecting", live: "Live", reconnecting: "Reconnecting", offline: "Offline" }[connection];
  const detail =
    connection === "live" && liveSince
      ? `since ${hhmm(liveSince)}`
      : connection === "reconnecting" && retryIn !== null
        ? `retry in ${retryIn} s`
        : connection === "offline" && lastUpdate
          ? `last update ${hhmm(lastUpdate)}`
          : "";
  return (
    <span className="hh-connection" data-state={connection === "connecting" ? "reconnecting" : connection}>
      <span className="hh-connection-lamp" aria-hidden="true"></span>
      {connection === "offline" ? <Icon name="x" /> : null}
      <span>{word}</span>
      {detail ? <span className="hh-connection-detail">{detail}</span> : null}
    </span>
  );
}

function NavLink({ to, icon, current, children }: { to: string; icon: IconName; current: boolean; children: ReactNode }) {
  return (
    <a href={to} aria-current={current ? "page" : undefined} onClick={linkClick(to)}>
      <Icon name={icon} /> {children}
    </a>
  );
}

function Toasts() {
  const toasts = useStore((s) => s.toasts);
  if (toasts.length === 0) return null;
  return (
    <section className="hh-toast-region" data-placement="top" aria-label="Notifications">
      {toasts.map((t) =>
        t.kind === "handoff" ? (
          <div key={t.id} className="hh-toast" data-tone={t.retry ? "warning" : undefined}>
            <span className="hh-badge" data-tone={t.retry ? "warning" : "success"}>
              <Icon name={t.retry ? "copy" : "check"} /> {t.retry ? "Not recorded" : "Copied"}
            </span>
            <span className="hh-body-sm">{t.text}</span>
            {t.retry ? (
              <button
                type="button"
                className="hh-button"
                data-size="sm"
                onClick={() => {
                  dismissToast(t.id);
                  t.retry?.();
                }}
              >
                <Icon name="refresh" /> Retry
              </button>
            ) : null}
            <button type="button" className="hh-button" data-variant="ghost" data-size="sm" onClick={() => dismissToast(t.id)}>
              Dismiss<span className="hh-visually-hidden"> notification</span>
            </button>
          </div>
        ) : t.kind === "spark" ? (
          <div key={t.id} className="hh-toast">
            <span className="hh-badge" data-tone="success">
              <Icon name="check" /> Captured
            </span>
            <span className="hh-body-sm">{t.text}</span>
            <button
              type="button"
              className="hh-button"
              data-size="sm"
              onClick={() => {
                dismissToast(t.id);
                navigate(`/sparks/${encodeURIComponent(t.sparkId)}`);
              }}
            >
              <Icon name="arrow-right" /> Open
            </button>
            <button type="button" className="hh-button" data-variant="ghost" data-size="sm" onClick={() => dismissToast(t.id)}>
              Dismiss<span className="hh-visually-hidden"> notification</span>
            </button>
          </div>
        ) : (
          <div key={t.id} className="hh-toast">
            <span className="hh-badge" data-tone={TOAST_BADGE[t.kind].tone}>
              {TOAST_BADGE[t.kind].word}
            </span>
            <span className="hh-body-sm">{t.text}</span>
            <button
              type="button"
              className="hh-button"
              data-size="sm"
              onClick={() => {
                dismissToast(t.id);
                openRound(t.roundId);
              }}
            >
              <Icon name="arrow-right" /> Open
            </button>
            <button type="button" className="hh-button" data-variant="ghost" data-size="sm" onClick={() => dismissToast(t.id)}>
              Dismiss<span className="hh-visually-hidden"> notification</span>
            </button>
          </div>
        ),
      )}
    </section>
  );
}

function LiveRegion() {
  const announcement = useStore((s) => s.announcement);
  return (
    <div className="hh-visually-hidden" role="status" aria-live="polite" aria-atomic="true">
      {announcement.text ? <span key={announcement.n}>{announcement.text}</span> : null}
    </div>
  );
}

const TITLES: Record<string, string> = {
  feed: "Feed",
  round: "Round detail",
  review: "Design Review",
  reviews: "Design Reviews",
  sparks: "Sparks",
  spark: "Spark",
  log: "Answered log",
  agents: "Agents",
  settings: "Settings",
  "not-found": "Not found",
};

/** Whether the side nav is hidden, kept per browser. */
const NAV_KEY = "hermes-hub.nav";

export function App() {
  const route = parseRoute(usePath());
  const pending = useStore((s) => s.rounds.filter((r) => r.status === "pending").length);
  const inFeed = useStore((s) => s.rounds.length);
  const inReview = useStore((s) => s.rounds.filter((r) => r.status === "pending" && r.revision !== null).length);
  const agents = useStore((s) => s.agents.length);
  const captured = useStore((s) => s.sparks?.counts.captured ?? 0);
  const theme = useStore((s) => s.settings.theme);
  const palette = useStore((s) => s.settings.palette);
  const shortcuts = useStore((s) => s.settings.shortcuts);
  // "shown" only after a toggle, so the nav slides in when called back but not on every page load.
  const [nav, setNav] = useState<"hidden" | "shown" | "default">(() => (localStorage.getItem(NAV_KEY) === "hidden" ? "hidden" : "default"));
  const navHidden = nav === "hidden";
  const toggleNav = () => setNav((n) => (n === "hidden" ? "shown" : "hidden"));
  const navToggle = useRef<HTMLButtonElement>(null);
  const appBar = useRef<HTMLElement>(null);

  // The app bar's live height (it wraps on narrow screens), for full-viewport layers that start below it.
  useEffect(() => {
    const bar = appBar.current;
    if (!bar) return;
    const observer = new ResizeObserver(() => document.documentElement.style.setProperty("--hub-app-bar-height", `${bar.offsetHeight}px`));
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (navHidden) localStorage.setItem(NAV_KEY, "hidden");
    else localStorage.removeItem(NAV_KEY);
  }, [navHidden]);

  // `[` shows or hides the side nav; focus leaving a nav that hides lands on the toggle.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "[" || !shortcuts || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || isTextField(e.target as Element)) return;
      if (document.querySelector("dialog[open]")) return;
      e.preventDefault();
      if (document.activeElement?.closest("#side-nav")) navToggle.current?.focus();
      toggleNav();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [shortcuts]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    if (theme === "hermes-flight-director" && palette) root.dataset.palette = palette;
    else delete root.dataset.palette;
  }, [theme, palette]);

  useEffect(() => {
    document.title = `${pending ? `(${pending}) ` : ""}${TITLES[route.name]} · Hermes Hub`;
  }, [pending, route.name]);

  return (
    <>
      <a className="hh-skip-link" href="#main">
        Skip to content
      </a>
      <header className="hh-app-bar" ref={appBar}>
        <span className="hh-tooltip-anchor">
          <button
            ref={navToggle}
            type="button"
            className="hh-icon-button"
            data-variant="ghost"
            aria-label={navHidden ? "Show navigation" : "Hide navigation"}
            aria-controls="side-nav"
            aria-expanded={!navHidden}
            aria-describedby="tip-nav"
            onClick={toggleNav}
          >
            <Icon name="menu" />
          </button>
          <span className="hh-tooltip" role="tooltip" id="tip-nav">
            {navHidden ? "Show navigation" : "Hide navigation"}
            {shortcuts ? " · [" : ""}
          </span>
        </span>
        <span className="hh-app-bar-brand">Hub · {location.host}</span>
        <span className="hh-live-value" data-live={pending > 0 ? "true" : undefined}>
          Pending · {pending}
        </span>
        {route.name === "feed" ? (
          <span className="hh-mono-sm hh-app-bar-stat">
            {plural(inFeed, "Round")} in the Feed · arrival order
          </span>
        ) : null}
        <span className="hh-app-bar-spacer"></span>
        <ConnectionValue />
        <ThemeToggle />
        <span className="hh-tooltip-anchor">
          <button type="button" className="hh-icon-button" data-variant="ghost" aria-label="Keyboard shortcuts" aria-describedby="tip-keys" onClick={showKeyMap}>
            <Icon name="keyboard" />
          </button>
          <span className="hh-tooltip" role="tooltip" id="tip-keys">
            Keyboard shortcuts · ?
          </span>
        </span>
        <span className="hh-tooltip-anchor">
          <a className="hh-icon-button" data-variant="ghost" href="/settings" aria-label="Settings" aria-describedby="tip-set" onClick={linkClick("/settings")}>
            <Icon name="settings" />
          </a>
          <span className="hh-tooltip" role="tooltip" id="tip-set">
            Settings
          </span>
        </span>
      </header>
      <div className="hh-app-shell" data-nav={nav === "default" ? undefined : nav}>
        <nav className="hh-side-nav hh-app-shell-nav" id="side-nav" aria-label="Command Center" hidden={navHidden}>
          <NavLink to="/" icon="bay" current={route.name === "feed"}>
            Feed
            <span className="hh-side-nav-count">
              {pending}
              <span className="hh-visually-hidden"> pending</span>
            </span>
          </NavLink>
          <NavLink to="/reviews" icon="image" current={route.name === "reviews" || route.name === "review"}>
            Design Reviews
            <span className="hh-side-nav-count">
              {inReview}
              <span className="hh-visually-hidden"> in review</span>
            </span>
          </NavLink>
          <NavLink to="/sparks" icon="spark" current={route.name === "sparks" || route.name === "spark"}>
            Sparks
            <span className="hh-side-nav-count">
              {captured}
              <span className="hh-visually-hidden"> Captured</span>
            </span>
          </NavLink>
          <NavLink to="/log" icon="check" current={route.name === "log"}>
            Answered log
          </NavLink>
          <NavLink to="/agents" icon="user" current={route.name === "agents"}>
            Agents
            <span className="hh-side-nav-count">
              {agents}
              <span className="hh-visually-hidden"> sessions</span>
            </span>
          </NavLink>
          <NavLink to="/settings" icon="settings" current={route.name === "settings"}>
            Settings
          </NavLink>
        </nav>
        <main id="main" className="hh-app-shell-main" tabIndex={-1}>
          {route.name === "feed" ? (
            <Feed />
          ) : route.name === "round" ? (
            <RoundDetailPage key={route.id} id={route.id} />
          ) : route.name === "reviews" ? (
            <Reviews />
          ) : route.name === "review" ? (
            <ReviewViewer key={route.id} id={route.id} />
          ) : route.name === "sparks" ? (
            <Sparks />
          ) : route.name === "spark" ? (
            <SparkPage key={route.id} id={route.id} />
          ) : route.name === "log" ? (
            <Log />
          ) : route.name === "agents" ? (
            <Agents />
          ) : route.name === "settings" ? (
            <Settings />
          ) : (
            <section className="hh-page" aria-labelledby="nf-h">
              <h1 className="hh-heading-lg" id="nf-h">
                Not found
              </h1>
              <p className="hh-body">This Command Center has no page here.</p>
              <p>
                <a className="hh-link" href="/" onClick={linkClick("/")}>
                  Open the Feed
                </a>
              </p>
            </section>
          )}
        </main>
      </div>
      <Toasts />
      <LiveRegion />
      <KeyMapDialog />
      <CaptureDialog />
    </>
  );
}
