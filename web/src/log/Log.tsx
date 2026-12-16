import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { LogDelivery, LogEntry, LogFilter, LogSetter, LogType } from "../../../src/hub/engine.ts";
import type { Outcome } from "../../../src/schema/types.ts";
import { fetchLog, fetchLogDays, fetchLogFacets, logExportUrl } from "../api.ts";
import { copy, Callsign } from "../feed/Round.tsx";
import { describeValue, hhmm, hhmmss, plural, projectLabel } from "../format.ts";
import { Icon } from "../icons.tsx";
import { linkClick } from "../router.ts";
import { entryMarkdown, formatSetter, OUTCOME_WORDS, revisionLines } from "./markdown.ts";

export const SEARCH_DEBOUNCE_MS = 300;
const PAGE_SIZE = 50;
const OUTCOMES: Outcome[] = ["answered", "dismissed", "redirected", "expired", "cancelled"];
const TYPES: [LogType, string][] = [
  ["round", "Rounds"],
  ["revision", "Design Reviews"],
];
const DELIVERIES: [LogDelivery, string][] = [
  ["delivered", "Delivered"],
  ["not_picked_up", "Not picked up"],
];
const SETTERS: [LogSetter, string][] = [
  ["human", "You"],
  ["policy", "Policy"],
  ["advisor", "Advisor"],
];
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
type View = "list" | "calendar";
type Range = "all" | "today" | "week" | "custom";
const RANGES: [Range, string][] = [
  ["all", "All time"],
  ["today", "Today"],
  ["week", "Last 7 days"],
  ["custom", "Custom range"],
];

/** A local calendar day as `YYYY-MM-DD` (`month` 0-based). */
function dayKey(year: number, month: number, day: number): string {
  return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function localDay(iso: string): string {
  const d = new Date(iso);
  return dayKey(d.getFullYear(), d.getMonth(), d.getDate());
}

function startOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

/** The month's weeks, Monday first, as local days; null pads the first and last week. */
function monthWeeks(month: Date): (string | null)[][] {
  const y = month.getFullYear();
  const m = month.getMonth();
  const cells: (string | null)[] = Array.from({ length: (month.getDay() + 6) % 7 }, () => null);
  const daysIn = new Date(y, m + 1, 0).getDate();
  for (let d = 1; d <= daysIn; d++) cells.push(dayKey(y, m, d));
  while (cells.length % 7) cells.push(null);
  const weeks: (string | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

function groupByDay(entries: LogEntry[]): [string, LogEntry[]][] {
  const groups = new Map<string, LogEntry[]>();
  for (const entry of entries) {
    const day = localDay(entry.answer.decided_at);
    const list = groups.get(day);
    if (list) list.push(entry);
    else groups.set(day, [entry]);
  }
  return [...groups.entries()];
}

function dayHeading(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(y!, m! - 1, d!);
  const today = localDay(new Date().toISOString());
  const yesterday = localDay(new Date(Date.now() - 86_400_000).toISOString());
  const words = date.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
  return day === today ? `Today · ${words}` : day === yesterday ? `Yesterday · ${words}` : words;
}

/** Renders a `snippet()` result (plain text with our own `<mark>` delimiters) as React nodes, never as HTML. */
export function renderSnippet(snippet: string): ReactNode {
  let marking = false;
  return snippet.split(/(<mark>|<\/mark>)/).map((part, i) => {
    if (part === "<mark>" || part === "</mark>") {
      marking = part === "<mark>";
      return null;
    }
    return marking ? (
      <mark key={i} className="hh-match">
        {part}
      </mark>
    ) : (
      part
    );
  });
}

function outcomeDetail(entry: LogEntry): string | null {
  const { answer } = entry;
  if (answer.superseded_by) return `Replaced by ${answer.superseded_by}`;
  if (answer.outcome === "cancelled") return answer.cancelled_by === "human" ? "Cancelled by you · Forget" : "Cancelled by the Agent";
  if (answer.outcome === "expired") return "Policy applied recommended";
  if (answer.outcome === "redirected" && answer.message) return `Message: “${answer.message}”`;
  if (answer.note) return `Note: “${answer.note}”`;
  return null;
}

function LogTable({ label, entries }: { label: string; entries: LogEntry[] }) {
  return (
    <div className="hh-answered-log hh-table-wrap" data-density="compact" role="region" tabIndex={0} aria-label={label}>
      <table className="hh-table">
        <caption className="hh-visually-hidden">{label}</caption>
        <thead>
          <tr>
            <th scope="col">Time</th>
            <th scope="col">Round and Outcome detail</th>
            <th scope="col">Agent and project</th>
            <th scope="col">Outcome</th>
            <th scope="col">Values and who set them</th>
            <th scope="col">Delivery</th>
            <th scope="col">
              <span className="hh-visually-hidden">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => {
            const { round, answer, meta } = entry;
            const detail = outcomeDetail(entry);
            return (
              <tr key={meta.round_id}>
                <td className="hh-mono">{hhmm(answer.decided_at)}</td>
                <td>
                  <span className="hh-mono-sm">{meta.round_id}</span>{" "}
                  <a className="hh-link" href={`/rounds/${meta.round_id}`} onClick={linkClick(`/rounds/${meta.round_id}`)}>
                    {round.title}
                  </a>
                  {detail ? (
                    <>
                      <br />
                      <span className="hh-body-sm">{detail}</span>
                    </>
                  ) : null}
                  {entry.snippet ? (
                    <>
                      <br />
                      <span className="hh-body-sm">{renderSnippet(entry.snippet)}</span>
                    </>
                  ) : null}
                </td>
                <td>
                  <Callsign name={meta.callsign} />
                  <br />
                  <span className="hh-mono-sm" title={meta.project ?? undefined}>
                    {projectLabel(meta.project)}
                  </span>
                </td>
                <td>
                  <span className="hh-badge" data-tone={answer.outcome === "expired" || answer.outcome === "cancelled" ? "expired" : "answered"}>
                    {OUTCOME_WORDS[answer.outcome]}
                  </span>
                </td>
                <td>
                  {answer.schema === "hermes.answer/v2" ? (
                    <ul className="hh-log-values">
                      {revisionLines(answer)!.map((l) => (
                        <li key={l.label}>
                          <span className="hh-mono-sm">{l.label}</span> <span>{l.text}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <ul className="hh-log-values">
                      {round.questions.map((q, i) => {
                        const qa = answer.questions[q.id];
                        const draft = entry.draft?.questions?.[q.id]?.value;
                        return (
                          <li key={q.id}>
                            <span className="hh-mono-sm">Q{i + 1}</span> <span>{describeValue(q, qa?.value ?? draft)}</span>{" "}
                            <span className="hh-body-sm hh-log-setter">· {qa && qa.set_by !== "none" ? formatSetter(qa) : draft != null ? "Draft · Not sent" : "Not set"}</span>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </td>
                <td>
                  {meta.delivered_at ? (
                    <span className="hh-mono-sm">Delivered {hhmmss(meta.delivered_at)}</span>
                  ) : (
                    <span className="hh-badge" data-tone="warning">
                      <Icon name="alert" /> Not picked up
                    </span>
                  )}
                </td>
                <td>
                  <button
                    type="button"
                    className="hh-button"
                    data-variant="ghost"
                    data-size="sm"
                    aria-label={`Copy as Markdown ${meta.round_id}`}
                    onClick={() => copy(entryMarkdown(entry), "Markdown")}
                  >
                    <Icon name="copy" /> Copy as Markdown
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** A labelled chip group: one value at most, pressed again to clear (the Outcome chips' behaviour). */
function ChipGroup<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: [T, string][];
  value: T | undefined;
  onChange: (v: T | undefined) => void;
}) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className="hh-row">
      <span className="hh-label" id={id}>
        {label}
      </span>
      {options.map(([v, words]) => (
        <button key={v} type="button" className="hh-chip" aria-pressed={value === v} onClick={() => onChange(value === v ? undefined : v)}>
          {words}
        </button>
      ))}
    </div>
  );
}

/**
 * The Calendar view: one month, Monday first, each day with its count of ended Rounds under the current
 * filters (counted by the Hub in this browser's time zone, so days match the List's day groups).
 */
function LogCalendar({ filter, selected, onPick }: { filter: LogFilter; selected: string | undefined; onPick: (day: string) => void }) {
  const [month, setMonth] = useState(() => startOfMonth(new Date()));
  const [days, setDays] = useState<Record<string, number> | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // The month bounds narrow the filter's own date range; outside it the month has nothing to count.
    const start = month.toISOString();
    const end = new Date(new Date(month.getFullYear(), month.getMonth() + 1, 1).getTime() - 1).toISOString();
    const from = filter.from !== undefined && filter.from > start ? filter.from : start;
    const to = filter.to !== undefined && filter.to < end ? filter.to : end;
    setDays(null);
    if (from > to) {
      setDays({});
      return;
    }
    let cancelled = false;
    fetchLogDays({ ...filter, from, to })
      .then((res) => {
        if (cancelled) return;
        setDays(res);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [filter, month]);

  const title = month.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const today = localDay(new Date().toISOString());
  const thisMonth = startOfMonth(new Date()).getTime() === month.getTime();
  const sum = days ? Object.values(days).reduce((a, n) => a + n, 0) : 0;
  const shift = (by: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + by, 1));

  return (
    <section className="hh-stack" aria-labelledby="log-cal-h">
      <div className="hh-row">
        <h2 className="hh-heading-md" id="log-cal-h">
          {title}
        </h2>
        <button type="button" className="hh-button" data-variant="ghost" data-size="sm" onClick={() => shift(-1)}>
          <Icon name="arrow-left" /> Previous month
        </button>
        <button type="button" className="hh-button" data-variant="ghost" data-size="sm" disabled={thisMonth} onClick={() => setMonth(startOfMonth(new Date()))}>
          This month
        </button>
        <button type="button" className="hh-button" data-variant="ghost" data-size="sm" onClick={() => shift(1)}>
          Next month <Icon name="arrow-right" />
        </button>
        <span className="hh-mono-sm" role="status">
          {days === null ? "Loading…" : sum ? `${plural(sum, "ended Round")} in ${title}` : `No Rounds match in ${title}`}
        </span>
      </div>
      {error ? (
        <p className="hh-error" role="alert">
          <span className="hh-badge" data-tone="destructive">
            Error
          </span>{" "}
          {error}
        </p>
      ) : null}
      <table className="hh-log-calendar" aria-busy={days === null}>
        <caption className="hh-visually-hidden">Ended Rounds per day, {title}. Days with Rounds open them in the List.</caption>
        <thead>
          <tr>
            {WEEKDAYS.map((w) => (
              <th key={w} scope="col">
                {w}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {monthWeeks(month).map((week, i) => (
            <tr key={i}>
              {week.map((day, j) => {
                if (day === null) return <td key={j} />;
                const n = days?.[day] ?? 0;
                const marks = `${day === today ? " · Today" : ""}${day === selected ? " · Selected" : ""}`;
                const date = new Date(`${day}T00:00:00`);
                // The visible text is the button's name; the weekday and month are added for screen readers only.
                const body = (
                  <>
                    <span className="hh-mono-sm">
                      <span className="hh-visually-hidden">{date.toLocaleDateString(undefined, { weekday: "long" })} </span>
                      {date.getDate()}
                      <span className="hh-visually-hidden"> {date.toLocaleDateString(undefined, { month: "long" })}</span>
                      {marks}
                    </span>{" "}
                    {n ? <span className="hh-body-sm">{plural(n, "Round")}</span> : null}
                  </>
                );
                return (
                  <td key={j}>
                    {n ? (
                      <button
                        type="button"
                        className="hh-log-calendar-day"
                        data-selected={day === selected}
                        onClick={() => onPick(day)}
                      >
                        {body}
                      </button>
                    ) : (
                      <span className="hh-log-calendar-day">{body}</span>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function Log() {
  const [view, setView] = useState<View>("list");
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const [type, setType] = useState<LogType | undefined>(undefined);
  const [delivery, setDelivery] = useState<LogDelivery | undefined>(undefined);
  const [setBy, setSetBy] = useState<LogSetter | undefined>(undefined);
  const [callsign, setCallsign] = useState<string | undefined>(undefined);
  const [project, setProject] = useState<string | undefined>(undefined);
  const [range, setRange] = useState<Range>("all");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [q, setQ] = useState<string | undefined>(undefined);
  const [result, setResult] = useState<{ entries: LogEntry[]; total: number } | null>(null);
  const [logTotal, setLogTotal] = useState<number | null>(null);
  const [facets, setFacets] = useState<{ callsigns: string[]; projects: string[] }>({ callsigns: [], projects: [] });
  const [paging, setPaging] = useState<{ filter: LogFilter; page: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const resultsHeading = useRef<HTMLHeadingElement>(null);
  const focusResults = useRef(false);
  const tabs = useRef<Record<View, HTMLButtonElement | null>>({ list: null, calendar: null });

  // The header total and the chip options cover the whole log, so narrowing one chip never hides the others.
  useEffect(() => {
    let cancelled = false;
    fetchLog({ limit: 0 })
      .then((res) => {
        if (!cancelled) setLogTotal(res.total);
      })
      .catch(() => {});
    fetchLogFacets()
      .then((res) => {
        if (!cancelled) setFacets(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setQ(searchInput.trim() || undefined), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const filter: LogFilter = useMemo(() => {
    const f: LogFilter = {};
    if (outcome !== undefined) f.outcome = outcome;
    if (type !== undefined) f.type = type;
    if (delivery !== undefined) f.delivery = delivery;
    if (setBy !== undefined) f.set_by = setBy;
    if (callsign !== undefined) f.callsign = callsign;
    if (project !== undefined) f.project = project;
    if (q !== undefined) f.q = q;
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    if (range === "today") f.from = startOfToday.toISOString();
    if (range === "week") f.from = new Date(startOfToday.getTime() - 6 * 86_400_000).toISOString();
    if (range === "custom") {
      if (fromDate) f.from = new Date(`${fromDate}T00:00:00`).toISOString();
      if (toDate) f.to = new Date(`${toDate}T23:59:59.999`).toISOString();
    }
    return f;
  }, [outcome, type, delivery, setBy, callsign, project, range, fromDate, toDate, q]);

  // A page belongs to the filter it was chosen under: any filter change starts again at page 1.
  const page = paging !== null && paging.filter === filter ? paging.page : 0;

  useEffect(() => {
    if (view !== "list") return;
    let cancelled = false;
    fetchLog({ ...filter, limit: PAGE_SIZE, offset: page * PAGE_SIZE })
      .then((res) => {
        if (cancelled) return;
        setResult({ entries: res.entries, total: res.total });
        setError(null);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [filter, page, view]);

  // After a page change (or a day picked in the Calendar) focus lands on the results heading once they arrive.
  useEffect(() => {
    if (!focusResults.current || result === null) return;
    focusResults.current = false;
    resultsHeading.current?.focus();
  }, [result]);

  const hasFilters =
    outcome !== undefined ||
    type !== undefined ||
    delivery !== undefined ||
    setBy !== undefined ||
    callsign !== undefined ||
    project !== undefined ||
    range !== "all" ||
    q !== undefined;

  function clearFilters() {
    setOutcome(undefined);
    setType(undefined);
    setDelivery(undefined);
    setSetBy(undefined);
    setCallsign(undefined);
    setProject(undefined);
    setRange("all");
    setFromDate("");
    setToDate("");
    setSearchInput("");
    setQ(undefined);
  }

  function goToPage(n: number) {
    focusResults.current = true;
    setPaging({ filter, page: n });
  }

  function showDay(day: string) {
    setRange("custom");
    setFromDate(day);
    setToDate(day);
    focusResults.current = true;
    setView("list");
  }

  function onTabKey(e: KeyboardEvent) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const next = e.key === "Home" ? "list" : e.key === "End" ? "calendar" : view === "list" ? "calendar" : "list";
    setView(next);
    tabs.current[next]?.focus();
  }

  const shown = result?.entries ?? [];
  const total = result?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const firstShown = page * PAGE_SIZE + 1;
  const selectedDay = range === "custom" && fromDate !== "" && fromDate === toDate ? fromDate : undefined;
  return (
    <section className="hh-page" aria-labelledby="log-h">
      <div className="hh-page-head">
        <h1 className="hh-heading-lg" id="log-h">
          Answered log
        </h1>
        {logTotal !== null ? <span className="hh-mono">{plural(logTotal, "ended Round")}</span> : null}
      </div>
      <div className="hh-tray hh-filter-tray" data-density="compact">
        <div className="hh-field">
          <label className="hh-label" htmlFor="log-search">
            Search
          </label>
          <input
            id="log-search"
            className="hh-input"
            type="search"
            value={searchInput}
            placeholder="Titles, Questions, answers, notes"
            aria-describedby="log-search-hint"
            onChange={(e) => setSearchInput(e.target.value)}
          />
          <p className="hh-hint" id="log-search-hint">
            Full-text over Round titles and context, Question prompts, options, free-text answers, notes and redirect messages. Attachment contents
            are not indexed.
          </p>
        </div>
        <div role="group" aria-label="Filter by Outcome" className="hh-row">
          {OUTCOMES.map((o) => (
            <button key={o} type="button" className="hh-chip" aria-pressed={outcome === o} onClick={() => setOutcome(outcome === o ? undefined : o)}>
              {OUTCOME_WORDS[o]}
            </button>
          ))}
        </div>
        <ChipGroup label="Type" options={TYPES} value={type} onChange={setType} />
        <ChipGroup label="Delivery" options={DELIVERIES} value={delivery} onChange={setDelivery} />
        <ChipGroup label="Set by" options={SETTERS} value={setBy} onChange={setSetBy} />
        {facets.callsigns.length > 0 ? (
          <div role="group" aria-label="Filter by callsign" className="hh-row">
            {facets.callsigns.map((c) => (
              <button key={c} type="button" className="hh-chip" aria-pressed={callsign === c} onClick={() => setCallsign(callsign === c ? undefined : c)}>
                <Callsign name={c} />
              </button>
            ))}
          </div>
        ) : null}
        {facets.projects.length > 0 ? (
          <div role="group" aria-label="Filter by project" className="hh-row">
            {facets.projects.map((p) => (
              <button key={p} type="button" className="hh-chip" aria-pressed={project === p} title={p} onClick={() => setProject(project === p ? undefined : p)}>
                {projectLabel(p)}
              </button>
            ))}
          </div>
        ) : null}
        <div role="group" aria-label="Filter by date range" className="hh-row">
          {RANGES.map(([r, label]) => (
            <button key={r} type="button" className="hh-chip" aria-pressed={range === r} onClick={() => setRange(r)}>
              {label}
            </button>
          ))}
        </div>
        {range === "custom" ? (
          <div className="hh-field-pair">
            <div className="hh-field">
              <label className="hh-label" htmlFor="log-from">
                From
              </label>
              <input id="log-from" className="hh-input hh-mono" type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
            </div>
            <div className="hh-field">
              <label className="hh-label" htmlFor="log-to">
                To
              </label>
              <input id="log-to" className="hh-input hh-mono" type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} />
            </div>
          </div>
        ) : null}
        <div className="hh-filter-tray-actions">
          {view === "list" ? (
            <span className="hh-mono-sm" role="status">
              {result === null
                ? "Loading…"
                : total
                  ? `Showing ${firstShown}–${firstShown + shown.length - 1} of ${total}`
                  : "No Rounds match · Clear filters"}
            </span>
          ) : null}
          {hasFilters ? (
            <button type="button" className="hh-button" data-variant="ghost" data-size="sm" onClick={clearFilters}>
              Clear filters
            </button>
          ) : null}
          <a className="hh-button" data-size="sm" href={logExportUrl(filter)}>
            <Icon name="file" /> Export JSON
          </a>
          <span className="hh-mono-sm">hermes-log-{localDay(new Date().toISOString())}.json · the whole filtered log, every page</span>
        </div>
      </div>
      <div className="hh-tabs" role="tablist" aria-label="Answered log views">
        {(["list", "calendar"] as const).map((t) => (
          <button
            key={t}
            ref={(el) => {
              tabs.current[t] = el;
            }}
            type="button"
            className="hh-tab"
            role="tab"
            id={`log-tab-${t}`}
            aria-selected={view === t}
            aria-controls={`log-panel-${t}`}
            tabIndex={view === t ? 0 : -1}
            onClick={() => setView(t)}
            onKeyDown={onTabKey}
          >
            {t === "list" ? "List" : "Calendar"}
          </button>
        ))}
      </div>
      <div className="hh-tab-panel hh-stack" role="tabpanel" id={`log-panel-${view}`} aria-labelledby={`log-tab-${view}`}>
        {view === "calendar" ? (
          <LogCalendar filter={filter} selected={selectedDay} onPick={showDay} />
        ) : (
          <>
            {error ? (
              <p className="hh-error" role="alert">
                <span className="hh-badge" data-tone="destructive">
                  Error
                </span>{" "}
                {error}
              </p>
            ) : null}
            {result !== null && shown.length === 0 ? (
              hasFilters ? (
                <div className="hh-empty-state">
                  <h2 className="hh-heading-md" ref={resultsHeading} tabIndex={-1}>
                    No Rounds match
                  </h2>
                  <p className="hh-body-sm">Nothing in the log fits these filters and this search.</p>
                  <button type="button" className="hh-button" onClick={clearFilters}>
                    <Icon name="x" /> Clear filters
                  </button>
                </div>
              ) : (
                <div className="hh-empty-state">
                  <h2 className="hh-heading-md">No answered Rounds yet.</h2>
                </div>
              )
            ) : q !== undefined ? (
              <section className="hh-stack" aria-labelledby="log-s-h">
                <h2 className="hh-heading-md" id="log-s-h" ref={resultsHeading} tabIndex={-1}>
                  Search results · “{q}” <span className="hh-mono">· {total}</span>
                </h2>
                <p className="hh-body-sm">Ranked by relevance, not by day. Filters still combine with search.</p>
                <LogTable label={`Search results for ${q}`} entries={shown} />
              </section>
            ) : (
              groupByDay(shown).map(([day, dayEntries], i) => (
                <section key={day} className="hh-stack" aria-label={dayHeading(day)}>
                  <h2 className="hh-heading-md" ref={i === 0 ? resultsHeading : undefined} tabIndex={i === 0 ? -1 : undefined}>
                    {dayHeading(day)} <span className="hh-mono">· {dayEntries.length}</span>
                  </h2>
                  <LogTable label={dayHeading(day)} entries={dayEntries} />
                </section>
              ))
            )}
            {pages > 1 ? (
              <nav className="hh-row" aria-label="Answered log pages">
                <button type="button" className="hh-button" data-size="sm" disabled={page === 0} onClick={() => goToPage(page - 1)}>
                  <Icon name="arrow-left" /> Previous
                </button>
                <span className="hh-mono-sm">
                  Page {page + 1} of {pages}
                </span>
                <button type="button" className="hh-button" data-size="sm" disabled={page >= pages - 1} onClick={() => goToPage(page + 1)}>
                  Next <Icon name="arrow-right" />
                </button>
              </nav>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
