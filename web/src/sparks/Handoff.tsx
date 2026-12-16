import { Fragment, useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { SparkView } from "../../../src/hub/engine.ts";
import { agentCommand, sparkMarkdown, SPARK_AGENTS, type SparkAgent } from "../../../src/spark-handoff.ts";
import { recordHandoff } from "../api.ts";
import { dayTime } from "../format.ts";
import { Icon } from "../icons.tsx";
import { handoffToast } from "../store.ts";
import { AGENT_LABEL, handoffFormWord, projectFolder } from "./status.tsx";

/** One Handoff menu item: an agent command or markdown (sparks spec: Handoffs). */
type Choice = { form: "markdown"; agent: null } | { form: "agent_command"; agent: SparkAgent };
/** A menu item with exactly the text it copies. */
interface Item {
  choice: Choice;
  text: string;
}

/** The agent this browser copied a command for last: it leads the Handoff menu, marked "Last used". */
const LAST_AGENT_KEY = "hermes-hub.spark-last-agent";

/** Builds the items from the Spark on screen: the last-used agent first, then Claude Code, Codex, omp, then markdown. */
function menuItems(spark: SparkView, last: SparkAgent | null): Item[] {
  const markdown = sparkMarkdown(spark);
  const agents = last ? [last, ...SPARK_AGENTS.filter((a) => a !== last)] : SPARK_AGENTS;
  return [
    ...agents.map((agent): Item => ({ choice: { form: "agent_command", agent }, text: agentCommand(agent, markdown) })),
    { choice: { form: "markdown", agent: null }, text: markdown },
  ];
}

/** The word typing a letter jumps by: the agent's name or "markdown" (every label starts with "Copy"). */
const typeaheadWord = (choice: Choice) => (choice.agent ? AGENT_LABEL[choice.agent] : "markdown").toLowerCase();

/**
 * The Handoff menu button (APG menu button) with a preview of exactly what the highlighted item copies, and the
 * copy-by-hand dialog for when the clipboard is unavailable or refused. The text is built here from the Spark on
 * screen and written to the clipboard inside the click; the Handoff is posted after. `onSpark` takes the Spark
 * the Hub returns.
 */
export function HandoffMenu({ spark, onSpark }: { spark: SparkView; onSpark: (spark: SparkView) => void }) {
  /** Open: the items (each copy's delimiter is drawn when the menu opens, so the preview is the copy) and the highlighted one. */
  const [menu, setMenu] = useState<{ items: Item[]; at: number; last: SparkAgent | null } | null>(null);
  /** The copy-by-hand dialog's text, and whether its Handoff is recorded yet. */
  const [byHand, setByHand] = useState<(Item & { recorded: "pending" | "yes" | "no" }) | null>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const open = menu !== null;
  const highlighted = menu?.at;
  const byHandText = byHand?.text;

  // Focus follows the highlighted item.
  useEffect(() => {
    if (highlighted === undefined) return;
    list.current?.querySelectorAll<HTMLElement>("[role=menuitem]")[highlighted]?.focus();
  }, [highlighted]);

  // An edit (here or elsewhere) while the menu is open: the items and the preview follow the Spark on screen.
  useEffect(() => {
    setMenu((m) => m && { ...m, items: menuItems(spark, m.last) });
  }, [spark.title, spark.note, spark.project]);

  // A click outside closes the menu (non-modal), leaving focus where the click put it.
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!anchor.current?.contains(e.target as Node)) setMenu(null);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  // The copy-by-hand dialog opens with the text selected, ready for ⌘C.
  useEffect(() => {
    if (byHandText === undefined) return;
    if (!dialog.current?.open) dialog.current?.showModal();
    field.current?.focus();
    field.current?.select();
  }, [byHandText]);

  function openMenu(at: "first" | "last") {
    const saved = localStorage.getItem(LAST_AGENT_KEY);
    const last = SPARK_AGENTS.find((a) => a === saved) ?? null;
    const items = menuItems(spark, last);
    setMenu({ items, at: at === "first" ? 0 : items.length - 1, last });
  }

  function closeMenu() {
    setMenu(null);
    button.current?.focus();
  }

  /** Posts the Handoff. A copy that reached the clipboard says so in a toast, with Retry when it was not recorded. */
  async function record(choice: Choice, copied: boolean): Promise<boolean> {
    try {
      const result = await recordHandoff(spark.id, choice.agent ? { form: "agent_command", agent: choice.agent } : { form: "markdown" });
      onSpark(result.spark);
      if (copied) handoffToast(`${handoffFormWord(choice)} copied · Handoff recorded`);
      return true;
    } catch {
      if (copied) handoffToast("Copied, but the Handoff was not recorded", () => void record(choice, true));
      return false;
    }
  }

  /** Shows the copy-by-hand dialog, which records the Handoff as a copy does. */
  function recordByHand(item: Item) {
    setByHand({ ...item, recorded: "pending" });
    void record(item.choice, false).then((ok) => setByHand((b) => (b?.text === item.text ? { ...b, recorded: ok ? "yes" : "no" } : b)));
  }

  function choose(item: Item) {
    // Written before anything else in the click: Safari drops clipboard access after an await (sparks spec).
    let written: Promise<void>;
    try {
      written = navigator.clipboard ? navigator.clipboard.writeText(item.text) : Promise.reject(new Error("no clipboard here"));
    } catch (err) {
      written = Promise.reject(err);
    }
    if (item.choice.agent) localStorage.setItem(LAST_AGENT_KEY, item.choice.agent);
    closeMenu();
    written.then(
      () => void record(item.choice, true),
      () => recordByHand(item),
    );
  }

  function closeByHand() {
    dialog.current?.close();
    setByHand(null);
    button.current?.focus();
  }

  function menuKeys(e: KeyboardEvent<HTMLDivElement>) {
    if (!menu) return;
    const n = menu.items.length;
    let at: number | null = null;
    if (e.key === "ArrowDown") at = (menu.at + 1) % n;
    else if (e.key === "ArrowUp") at = (menu.at - 1 + n) % n;
    else if (e.key === "Home") at = 0;
    else if (e.key === "End") at = n - 1;
    else if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      closeMenu();
      return;
    } else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const key = e.key.toLowerCase();
      for (let step = 1; step <= n && at === null; step++) {
        const i = (menu.at + step) % n;
        if (typeaheadWord(menu.items[i]!.choice).startsWith(key)) at = i;
      }
      if (at === null) return;
    } else return;
    e.preventDefault();
    e.stopPropagation();
    setMenu({ ...menu, at });
  }

  const shown = menu ? menu.items[menu.at] : undefined;
  const firstMarkdown = menu ? menu.items.findIndex((i) => i.choice.form === "markdown") : -1;

  return (
    <>
      <div className="hh-menu-anchor" ref={anchor}>
        <button
          ref={button}
          type="button"
          className="hh-button"
          data-variant="primary"
          id="handoff-btn"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={open ? "handoff-menu" : undefined}
          onClick={() => (open ? setMenu(null) : openMenu("first"))}
          onKeyDown={(e) => {
            if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
            e.preventDefault();
            openMenu(e.key === "ArrowDown" ? "first" : "last");
          }}
        >
          <Icon name="send" /> Handoff <Icon name="chevron-down" />
        </button>
        {menu && shown ? (
          <div className="hh-spark-handoff-drop">
            <div className="hh-menu" role="menu" id="handoff-menu" aria-labelledby="handoff-btn" ref={list} onKeyDown={menuKeys}>
              {menu.items.map((item, i) => (
                <Fragment key={item.choice.agent ?? "markdown"}>
                  {i === firstMarkdown ? <hr className="hh-divider" /> : null}
                  <button
                    type="button"
                    role="menuitem"
                    tabIndex={i === menu.at ? 0 : -1}
                    onFocus={() => setMenu((m) => (m && m.at !== i ? { ...m, at: i } : m))}
                    onMouseEnter={(e) => e.currentTarget.focus()}
                    onClick={() => choose(item)}
                  >
                    {item.choice.agent ? (
                      <>
                        <Icon name="copy" /> Copy {AGENT_LABEL[item.choice.agent]} command
                        {item.choice.agent === menu.last ? (
                          <>
                            {" "}
                            <span className="hh-badge">Last used</span>
                          </>
                        ) : null}
                      </>
                    ) : (
                      <>
                        <Icon name="markdown" /> Copy as markdown
                      </>
                    )}
                  </button>
                </Fragment>
              ))}
            </div>
            <div className="hh-popover hh-stack hh-spark-copy-text" role="group" aria-labelledby="handoff-preview-h">
              <p className="hh-label" id="handoff-preview-h">
                Copies · {handoffFormWord(shown.choice)}
              </p>
              <div className="hh-prose">
                <pre>
                  <code id="handoff-preview">{shown.text}</code>
                </pre>
              </div>
              <p className="hh-hint">
                {shown.choice.agent ? (
                  <>
                    Paste it in a terminal. No <code className="hh-mono-sm">cd</code>, no flags: the project path is in the text.
                  </>
                ) : (
                  "Paste it wherever the work should start."
                )}{" "}
                Each copy records a Handoff.
              </p>
            </div>
          </div>
        ) : null}
      </div>
      <dialog
        ref={dialog}
        className="hh-dialog"
        aria-labelledby="handoff-hand-h"
        aria-describedby="handoff-hand-d"
        onCancel={(e) => {
          e.preventDefault();
          closeByHand();
        }}
      >
        {byHand ? (
          <>
            <div className="hh-overlay-head">
              <h2 className="hh-heading-md" id="handoff-hand-h">
                Copy the {handoffFormWord(byHand.choice)}
              </h2>
              <button type="button" className="hh-icon-button" data-variant="ghost" aria-label="Close" onClick={closeByHand}>
                <Icon name="x" />
              </button>
            </div>
            <div className="hh-overlay-body hh-stack">
              <div className="hh-field">
                <label className="hh-label" htmlFor="handoff-hand-text">
                  {handoffFormWord(byHand.choice)}
                </label>
                <textarea ref={field} className="hh-textarea hh-mono" id="handoff-hand-text" rows={12} readOnly value={byHand.text} aria-describedby="handoff-hand-d" />
                <p className="hh-hint" id="handoff-hand-d">
                  This browser can't write the clipboard here. Copy it with ⌘C (or Ctrl+C).
                </p>
              </div>
              {byHand.recorded === "no" ? (
                <p className="hh-error" role="alert">
                  The Handoff was not recorded.{" "}
                  <button
                    type="button"
                    className="hh-button"
                    data-size="sm"
                    onClick={() => recordByHand(byHand)}
                  >
                    <Icon name="refresh" /> Retry
                  </button>
                </p>
              ) : (
                <p className="hh-body-sm" role="status">
                  {byHand.recorded === "yes" ? "Handoff recorded." : "Recording the Handoff…"}
                </p>
              )}
            </div>
            <div className="hh-overlay-foot">
              <button type="button" className="hh-button" data-variant="primary" onClick={closeByHand}>
                <Icon name="check" /> Done
              </button>
            </div>
          </>
        ) : null}
      </dialog>
    </>
  );
}

/**
 * The Handoff history (sparks spec): Copied · Form · Project, newest first, each entry with Show snapshot opening
 * the title, project and note as they were copied in a full-width row under it.
 */
export function HandoffHistory({ spark }: { spark: SparkView }) {
  /** The entries whose snapshot is open, by their place in the (append-only) history. */
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const n = spark.handoffs.length;
  return (
    <section className="hh-shelf hh-stack" aria-labelledby="spark-hist-h">
      <h2 className="hh-heading-md" id="spark-hist-h">
        Handoff history <span className="hh-mono">· {n}</span>
      </h2>
      {n === 0 ? (
        <p className="hh-body-sm">{spark.status === "dropped" ? "Restore the Spark to hand it off." : "No Handoffs yet. Copy the Spark from Handoff to record the first."}</p>
      ) : (
        <>
          <p className="hh-body-sm">Each copy is recorded with the title and note exactly as they were. Records can't be edited.</p>
          <div className="hh-table-wrap" data-density="compact" role="region" tabIndex={0} aria-label="Handoff history, newest first">
            <table className="hh-table">
              <caption className="hh-visually-hidden">Handoff history, newest first</caption>
              <thead>
                <tr>
                  <th scope="col">Copied</th>
                  <th scope="col">Form</th>
                  <th scope="col">Project</th>
                </tr>
              </thead>
              <tbody>
                {spark.handoffs
                  .map((h, i) => ({ h, i }))
                  .reverse()
                  .map(({ h, i }) => (
                    <Fragment key={i}>
                      <tr data-handoff={i}>
                        <td className="hh-mono">
                          <time dateTime={h.at}>{dayTime(h.at)}</time>
                        </td>
                        <td>
                          <Icon name={h.form === "markdown" ? "markdown" : "code"} /> {handoffFormWord(h)}
                        </td>
                        <td className="hh-mono" title={h.project ?? undefined}>
                          {projectFolder(h.project)}
                        </td>
                      </tr>
                      <tr className="hh-spark-snapshot-row">
                        <td colSpan={3}>
                          <details
                            className="hh-detection"
                            onToggle={(e) => {
                              const isOpen = e.currentTarget.open;
                              setOpen((s) => {
                                const next = new Set(s);
                                if (isOpen) next.add(i);
                                else next.delete(i);
                                return next;
                              });
                            }}
                          >
                            <summary className="hh-detection-summary">
                              <Icon name={open.has(i) ? "chevron-down" : "chevron-right"} /> {open.has(i) ? "Hide snapshot" : "Show snapshot"}
                              <span className="hh-visually-hidden">
                                {" "}
                                of the {handoffFormWord(h)} Handoff, {dayTime(h.at)}
                              </span>
                            </summary>
                            <div className="hh-stack hh-spark-copy-text">
                              <dl className="hh-dl">
                                <dt>Title</dt>
                                <dd>{h.title}</dd>
                                <dt>Project</dt>
                                <dd className="hh-mono-sm">{h.project ?? "No project"}</dd>
                                <dt>Note</dt>
                                <dd>
                                  {h.note ? (
                                    <div className="hh-prose">
                                      <pre>
                                        <code>{h.note}</code>
                                      </pre>
                                    </div>
                                  ) : (
                                    "No note"
                                  )}
                                </dd>
                              </dl>
                            </div>
                          </details>
                        </td>
                      </tr>
                    </Fragment>
                  ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
