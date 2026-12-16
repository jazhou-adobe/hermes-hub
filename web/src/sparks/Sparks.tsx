import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { SparkFilter, SparkList, SparkListEntry, SparkStatus } from "../../../src/hub/engine.ts";
import { captureSpark, sparkList, sparkQuery } from "../api.ts";
import { dayTime, hhmm, plural } from "../format.ts";
import { Icon } from "../icons.tsx";
import { renderSnippet, SEARCH_DEBOUNCE_MS } from "../log/Log.tsx";
import { linkClick } from "../router.ts";
import { announce, refreshSparks, sparkCaptured, useStore } from "../store.ts";
import { handoffFormWord, projectFolder, SparkStatusBadge, sparkStatusWord } from "./status.tsx";

const STATUSES: SparkStatus[] = ["captured", "handed_off", "dropped"];
/** Dropped is off until the Human turns it on (sparks spec: Filter tray). */
const DEFAULT_STATUSES: SparkStatus[] = ["captured", "handed_off"];

/** The filters as the URL holds them (`?status=…&project=…&q=…`, the Hub's own params); defaults are left out. */
interface Filters {
  status: SparkStatus[];
  /** undefined = every project; null = No project. */
  project: string | null | undefined;
  q: string;
}

function readFilters(search: string): Filters {
  const p = new URLSearchParams(search);
  const project = p.get("project");
  return {
    status: p.has("status") ? STATUSES.filter((s) => p.getAll("status").includes(s)) : DEFAULT_STATUSES,
    project: project === null || project === "" ? undefined : project === "none" ? null : project,
    q: p.get("q") ?? "",
  };
}

/** How the list shows: cards (default) or the compact table. Per browser. */
type View = "cards" | "table";
const VIEW_KEY = "hermes-hub.sparks-view";

function useView(): [View, (view: View) => void] {
  const [view, setView] = useState<View>(() => (localStorage.getItem(VIEW_KEY) === "table" ? "table" : "cards"));
  const choose = useCallback((next: View) => {
    setView(next);
    if (next === "table") localStorage.setItem(VIEW_KEY, "table");
    else localStorage.removeItem(VIEW_KEY);
  }, []);
  return [view, choose];
}

/** Preview only (branch prototype/sparks-cards): the card layout under review, `?v=A|B|C`. */
type Variant = "A" | "B" | "C";
const readVariant = (search: string): Variant => {
  const v = new URLSearchParams(search).get("v");
  return v === "B" || v === "C" ? v : "A";
};

/** A note (or its search snippet, `<mark>`s kept) as one line of plain text: the markdown syntax (fences, headings, list
 * and quote markers, emphasis, links) stripped, and its lines and list items joined by " · " (blank lines dropped; a
 * line ending in ":" leads into the next with a space). */
function plainNote(note: string): string {
  return note
    .replace(/```[^\n]*\n?/g, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .split("\n")
    .map((line) =>
      line
        .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, "")
        .replace(/[*_~`]+/g, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter(Boolean)
    .reduce((text, line) => (text ? `${text}${text.endsWith(":") ? " " : " · "}${line}` : line), "");
}

const DAY_MS = 86_400_000;

/** `today`, `yesterday`, `4 days ago` within the week, else `3 Nov`. */
function relativeDay(iso: string): string {
  const d = new Date(iso);
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / DAY_MS);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** One Spark as a card: the title links to its page and, stretched, makes the whole card the target. */
function SparkCard({ spark: s, heading, wide, grouped }: { spark: SparkListEntry; heading: "h2" | "h3"; wide?: boolean; grouped?: boolean }) {
  const to = `/sparks/${encodeURIComponent(s.id)}`;
  const Heading = heading;
  const excerpt = s.snippet ? renderSnippet(plainNote(s.snippet)) : plainNote(s.note);
  return (
    <li className="hh-card hh-spark-card" data-spark={s.id} data-wide={wide ? "true" : undefined}>
      <Heading className="hh-heading-md hh-spark-card-title">
        <a className="hh-link hh-spark-card-link" href={to} onClick={linkClick(to)}>
          {s.title_marked ? renderSnippet(s.title_marked) : s.title}
        </a>
      </Heading>
      {excerpt ? <p className={`${wide ? "hh-body" : "hh-body-sm"} hh-spark-card-note`}>{excerpt}</p> : null}
      <div className="hh-spark-card-foot">
        {s.last_handoff ? (
          <p className="hh-mono-sm">
            <Icon name="send" /> Last Handoff · {handoffFormWord(s.last_handoff)} · <time dateTime={s.last_handoff.at}>{relativeDay(s.last_handoff.at)}</time>
          </p>
        ) : null}
        <div className="hh-row">
          <SparkStatusBadge status={s.status} />
          {s.project && !grouped ? (
            <span className="hh-mono-sm" title={s.project}>
              {projectFolder(s.project)}
            </span>
          ) : null}
          <span className="hh-mono-sm">
            <Icon name="clock" /> Captured <time dateTime={s.captured_at}>{relativeDay(s.captured_at)}</time>
          </span>
        </div>
      </div>
    </li>
  );
}

/** The cards for `variant`: A a grid, B one roomy column, C a grid per project ("No project" last). */
function SparkCards({ sparks, variant }: { sparks: SparkListEntry[]; variant: Variant }) {
  if (variant !== "C") {
    return (
      <ul className={variant === "B" ? "hh-spark-cards" : "hh-spark-cards hh-grid"} aria-label="Sparks, newest captured first">
        {sparks.map((s) => (
          <SparkCard key={s.id} spark={s} heading="h2" wide={variant === "B"} />
        ))}
      </ul>
    );
  }
  const groups = new Map<string | null, SparkListEntry[]>();
  for (const s of sparks) groups.set(s.project, [...(groups.get(s.project) ?? []), s]);
  const order = [...groups.keys()].sort((a, b) => (a === null ? 1 : b === null ? -1 : projectFolder(a).localeCompare(projectFolder(b))));
  return (
    <div className="hh-stack hh-spark-groups">
      {order.map((p) => {
        const id = `sparks-group-${projectFolder(p).replace(/\W+/g, "-")}`;
        const list = groups.get(p)!;
        return (
          <section key={p ?? "none"} className="hh-stack" aria-labelledby={id}>
            <h2 className="hh-heading-md hh-spark-group-head" id={id} title={p ?? undefined}>
              {projectFolder(p)} <span className="hh-mono-sm">· {plural(list.length, "Spark")}</span>
            </h2>
            <ul className="hh-spark-cards hh-grid">
              {list.map((s) => (
                <SparkCard key={s.id} spark={s} heading="h3" grouped />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

const isDefaultStatus = (status: SparkStatus[]) => status.length === DEFAULT_STATUSES.length && DEFAULT_STATUSES.every((s) => status.includes(s));

/** The Hub filter for these filters: the default statuses and an empty search are left out. */
function hubFilter({ status, project, q }: Filters): SparkFilter {
  const f: SparkFilter = {};
  if (!isDefaultStatus(status)) f.status = status;
  if (project !== undefined) f.project = project;
  if (q.trim()) f.q = q.trim();
  return f;
}

/** The Sparks list at /sparks (sparks spec, layout A · Pages): capture at the top, the filter tray, the matching Sparks newest captured first. */
export function Sparks() {
  const all = useStore((s) => s.sparks);
  const connection = useStore((s) => s.connection);
  const lastUpdate = useStore((s) => s.lastUpdate);
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const [initial] = useState(() => readFilters(location.search));
  const [status, setStatus] = useState(initial.status);
  const [project, setProject] = useState(initial.project);
  const [searchInput, setSearchInput] = useState(initial.q);
  const [q, setQ] = useState(initial.q.trim());
  const [list, setList] = useState<SparkList | null>(null);
  const [view, setView] = useView();
  const [variant] = useState(() => readVariant(location.search));
  const total = all === null ? null : all.counts.captured + all.counts.handed_off + all.counts.dropped;
  const empty = total === 0;

  useEffect(() => {
    void refreshSparks();
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setQ(searchInput.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const filter = useMemo(() => hubFilter({ status, project, q }), [status, project, q]);
  const hasFilters = filter.status !== undefined || filter.project !== undefined || filter.q !== undefined;

  // The URL holds the filters, so reload and Back from a Spark page keep them.
  useEffect(() => {
    const params = sparkQuery(filter);
    if (variant !== "A") params.set("v", variant);
    const qs = params.toString();
    history.replaceState(history.state, "", `${location.pathname}${qs ? `?${qs}` : ""}`);
  }, [filter, variant]);

  // Refetch on each filter change, and whenever the Sparks change (the store's list is refreshed on every `spark` event).
  useEffect(() => {
    if (all === null) return;
    let cancelled = false;
    sparkList(filter)
      .then((res) => {
        if (!cancelled) setList(res);
      })
      .catch(() => {
        // Offline: keep what is shown; the banner says it is stale.
      });
    return () => {
      cancelled = true;
    };
  }, [filter, all]);

  function toggleStatus(s: SparkStatus) {
    setStatus((on) => (on.includes(s) ? on.filter((x) => x !== s) : STATUSES.filter((x) => x === s || on.includes(x))));
  }

  function clearFilters() {
    setStatus(DEFAULT_STATUSES);
    setProject(undefined);
    setSearchInput("");
    setQ("");
  }

  // Empty: the capture field takes focus, the one thing to do here.
  useEffect(() => {
    if (empty) field.current?.focus();
  }, [empty]);

  async function capture(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!title.trim()) {
      setError("Write a title first.");
      return;
    }
    setBusy(true);
    try {
      const spark = await captureSpark({ title });
      sparkCaptured(spark);
      setTitle("");
      setError(null);
      announce(`Spark captured: ${spark.title}`);
    } catch (err) {
      setError(`Not captured · ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
      field.current?.focus();
    }
  }

  return (
    <section className="hh-page" aria-labelledby="sparks-h">
      <div className="hh-page-head">
        <h1 className="hh-heading-lg" id="sparks-h">
          Sparks
        </h1>
        <span className="hh-mono" role="status">
          {all === null || total === null ? "Loading…" : `${plural(total, "Spark")} · ${all.counts.captured} Captured · newest captured first`}
        </span>
        {total ? (
          <span className="hh-row hh-spark-view" role="group" aria-label="View">
            <button type="button" className="hh-chip" aria-pressed={view === "cards"} onClick={() => setView("cards")}>
              {view === "cards" ? <Icon name="check" /> : null} Cards
            </button>
            <button type="button" className="hh-chip" aria-pressed={view === "table"} onClick={() => setView("table")}>
              {view === "table" ? <Icon name="check" /> : null} Table
            </button>
          </span>
        ) : null}
      </div>
      {connection === "offline" ? (
        <div className="hh-alert" data-tone="destructive" role="alert">
          <span className="hh-badge" data-tone="destructive">
            <Icon name="x" /> Offline
          </span>
          <strong>Sparks may be stale</strong>
          <div className="hh-body-sm">{lastUpdate ? `Last update ${hhmm(lastUpdate)}. ` : ""}Capture and edits are refused until the Hub is reachable.</div>
        </div>
      ) : null}
      <form className="hh-card hh-stack" aria-label="Capture a Spark" onSubmit={(e) => void capture(e)}>
        <div className="hh-row hh-spark-inline-form">
          <div className="hh-field hh-spark-inline-field">
            <label className="hh-label" htmlFor="cap-title">
              Capture a Spark
            </label>
            <input
              ref={field}
              className="hh-input"
              id="cap-title"
              placeholder="One line: the Spark"
              value={title}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "cap-hint cap-err" : "cap-hint"}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>
          <button type="submit" className="hh-button" data-variant="primary" disabled={busy}>
            <Icon name="check" /> Capture
          </button>
        </div>
        <p className="hh-hint" id="cap-hint">
          Enter captures it as Captured. Or press <kbd className="hh-kbd">i</kbd> on any page.
        </p>
        {error ? (
          <p className="hh-error" id="cap-err" role="alert">
            {error}
          </p>
        ) : null}
      </form>
      {all === null || (list === null && !empty) ? (
        <div aria-busy="true" className="hh-stack">
          <span className="hh-skeleton"></span>
          <span className="hh-skeleton"></span>
        </div>
      ) : empty || list === null ? (
        <div className="hh-empty-state">
          <h2 className="hh-heading-md">No Sparks yet.</h2>
          <p className="hh-body-sm hh-measure">
            A Spark is a one-line title, an optional markdown note and an optional project. Capture one above; hand it off to Claude Code, Codex or omp when
            you are ready.
          </p>
        </div>
      ) : (
        <>
          <div className="hh-tray hh-filter-tray" data-density="compact">
            <div className="hh-field">
              <label className="hh-label" htmlFor="sparks-search">
                Search
              </label>
              <input
                id="sparks-search"
                className="hh-input"
                type="search"
                placeholder="Titles and notes"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
            </div>
            <div role="group" aria-labelledby="f-status" className="hh-row">
              <span className="hh-label" id="f-status">
                Status
              </span>
              {STATUSES.map((s) => {
                const on = status.includes(s);
                return (
                  <button key={s} type="button" className="hh-chip" aria-pressed={on} onClick={() => toggleStatus(s)}>
                    {on ? <Icon name="check" /> : null} {sparkStatusWord(s)} <span className="hh-mono-sm">· {list.counts[s]}</span>
                  </button>
                );
              })}
            </div>
            {list.projects.length > 0 ? (
              <div role="group" aria-labelledby="f-project" className="hh-row">
                <span className="hh-label" id="f-project">
                  Project
                </span>
                {list.projects.map((p) => {
                  const on = project === p;
                  return (
                    <button
                      key={p ?? "none"}
                      type="button"
                      className="hh-chip"
                      aria-pressed={on}
                      title={p ?? undefined}
                      onClick={() => setProject(on ? undefined : p)}
                    >
                      {on ? <Icon name="check" /> : null} {projectFolder(p)}
                    </button>
                  );
                })}
              </div>
            ) : null}
            <div className="hh-filter-tray-actions">
              <span className="hh-mono-sm" role="status">
                {list.sparks.length ? `Showing ${list.sparks.length} of ${total}` : hasFilters ? "No Sparks match · Clear filters" : "No Sparks match"}
              </span>
              {hasFilters ? (
                <>
                  <span aria-hidden="true">·</span>
                  <button type="button" className="hh-button" data-variant="ghost" data-size="sm" onClick={clearFilters}>
                    <Icon name="x" /> Clear filters
                  </button>
                </>
              ) : null}
            </div>
          </div>
          {list.sparks.length === 0 ? (
            <div className="hh-empty-state">
              <h2 className="hh-heading-md">No Sparks match</h2>
              {hasFilters ? (
                <>
                  <p className="hh-body-sm hh-measure">No Spark has every status, project and word you chose.</p>
                  <button type="button" className="hh-button" data-size="sm" onClick={clearFilters}>
                    <Icon name="x" /> Clear filters
                  </button>
                </>
              ) : (
                <p className="hh-body-sm hh-measure">Every Spark is Dropped. Turn on the Dropped chip to see them.</p>
              )}
            </div>
          ) : view === "cards" ? (
            <SparkCards sparks={list.sparks} variant={variant} />
          ) : (
            <div className="hh-table-wrap" data-density="compact" role="region" tabIndex={0} aria-label="Sparks, newest captured first">
              <table className="hh-table">
                <caption className="hh-visually-hidden">Sparks, newest captured first</caption>
                <thead>
                  <tr>
                    <th scope="col">Spark</th>
                    <th scope="col">Project</th>
                    <th scope="col">Status</th>
                    <th scope="col">Last Handoff</th>
                    <th scope="col">Captured</th>
                  </tr>
                </thead>
                <tbody>
                  {list.sparks.map((s) => {
                    const to = `/sparks/${encodeURIComponent(s.id)}`;
                    return (
                      <tr key={s.id} data-spark={s.id}>
                        <td>
                          <a className="hh-link" href={to} onClick={linkClick(to)}>
                            {s.title_marked ? renderSnippet(s.title_marked) : s.title}
                          </a>
                          {s.snippet ? (
                            <>
                              <br />
                              <span className="hh-body-sm">{renderSnippet(s.snippet)}</span>
                            </>
                          ) : null}
                        </td>
                        <td className="hh-mono-sm" title={s.project ?? undefined}>
                          {projectFolder(s.project)}
                        </td>
                        <td>
                          <SparkStatusBadge status={s.status} />
                        </td>
                        <td>
                          {s.last_handoff ? (
                            <span className="hh-mono-sm">
                              {handoffFormWord(s.last_handoff)} ·{" "}
                              <time dateTime={s.last_handoff.at}>{new Date(s.last_handoff.at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</time>
                            </span>
                          ) : (
                            <span className="hh-body-sm">No Handoff yet</span>
                          )}
                        </td>
                        <td className="hh-mono">
                          <time dateTime={s.captured_at}>{dayTime(s.captured_at)}</time>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
