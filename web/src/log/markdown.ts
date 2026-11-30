import type { LogEntry } from "../../../src/hub/engine.ts";
import type { AnyAnswer, Attachment, DesignFeedback, Outcome, Question, QuestionAnswer, Verdict } from "../../../src/schema/types.ts";

/** The Outcome in words (answered-log spec). */
export const OUTCOME_WORDS: Record<Outcome, string> = {
  answered: "Answered",
  dismissed: "Dismissed",
  redirected: "Redirected",
  expired: "Expired",
  cancelled: "Cancelled",
};

/** A Question's value in words, from its Answer. */
export function formatAnswerValue(q: Question, qa: QuestionAnswer | undefined): string {
  if (!qa || qa.value === null) return "—";
  const v = qa.value;
  if ("text" in v) return v.text;
  if ("decision" in v) {
    const word = v.decision === "approve" ? "Approved" : "Rejected";
    return v.edited ? `${word} (edited)` : word;
  }
  if ("selected" in v) {
    if (q.kind === "single" && typeof v.selected === "string") {
      return q.options.find((o) => o.id === v.selected)?.label ?? v.selected;
    }
    if (q.kind === "multi" && Array.isArray(v.selected)) {
      const labels = v.selected.map((id) => q.options.find((o) => o.id === id)?.label ?? id);
      const other = "other" in v && v.other ? [v.other] : [];
      return [...labels, ...other].join(", ");
    }
  }
  if ("other" in v) return v.other ?? "—";
  return "—";
}

/** Who set a Question's value: You, Policy, or "Suggested by ADVISOR" (command-center spec). */
export function formatSetter(qa: QuestionAnswer | undefined): string {
  if (!qa || qa.set_by === "none") return "Not answered";
  if (qa.set_by === "policy") return "Policy";
  return qa.suggested_by ? `Suggested by ${qa.suggested_by}` : "You";
}

function verdictWord(v: Verdict): string {
  return v === "approve" ? "Approved" : v === "reject" ? "Rejected" : "Not reviewed";
}

/** A page × state's Verdict, with the Revision it was set in when carried forward. */
function scopeVerdict(s: DesignFeedback["scopes"][number], n: number): string {
  if (s.verdict === null) return s.changed ? "Not reviewed (changed)" : "Not reviewed";
  return s.verdict_revision !== null && s.verdict_revision !== n ? `${verdictWord(s.verdict)} in Rev ${s.verdict_revision}` : verdictWord(s.verdict);
}

/** The overall Verdict and its note, for one line. */
export function revisionSummary(answer: AnyAnswer): string | null {
  if (answer.schema !== "hermes.answer/v2") return null;
  if (!answer.design) return "Not sent";
  const { verdict, note } = answer.design.overall;
  const word = verdict === null ? "No overall verdict (changes requested)" : verdictWord(verdict);
  return note ? `${word} — ${note}` : word;
}

/**
 * A Revision's log lines (answered-log spec: Revisions in the log): the overall Verdict, each
 * page × state Verdict, the Pick and a score summary; feedback never sent reads "Not sent".
 */
export function revisionLines(answer: AnyAnswer): { label: string; text: string }[] | null {
  if (answer.schema !== "hermes.answer/v2") return null;
  const d = answer.design;
  if (!d) return [{ label: "Feedback", text: "Not sent" }];
  const lines = [{ label: "Overall", text: revisionSummary(answer)! }];
  for (const s of d.scopes) lines.push({ label: `${s.page} · ${s.state}`, text: scopeVerdict(s, d.revision) });
  lines.push({ label: "Pick", text: pickWords(d.pick) });
  const scores = scoreSummary(d);
  lines.push({ label: "Scores", text: scores.length ? scores.join("; ") : "Not sent" });
  const open = d.comments.filter((c) => c.status === "open").length;
  if (d.comments.length) lines.push({ label: "Comments", text: `${d.comments.length} sent · ${open} open` });
  return lines;
}

function pickWords(pick: DesignFeedback["pick"]): string {
  if (!pick) return "Not sent";
  return "variant" in pick ? pick.variant : `Mix of ${pick.mix.join(" + ")} — ${pick.note}`;
}

/** Each criterion's average, per page × state and per variant scores together. */
function scoreSummary(d: DesignFeedback): string[] {
  const by = new Map<string, number[]>();
  for (const s of [...d.scopes.flatMap((x) => x.scores), ...d.variant_scores]) by.set(s.criterion, [...(by.get(s.criterion) ?? []), s.value]);
  return [...by].map(([c, vs]) => `${c} ${+(vs.reduce((a, b) => a + b, 0) / vs.length).toFixed(1)}`);
}

function revisionMarkdown(d: DesignFeedback): string[] {
  const lines: string[] = [];
  const keys = new Map<string, { page: string; state: string }>();
  for (const s of d.scopes) keys.set(`${s.page}\u0000${s.state}`, s);
  for (const c of d.comments) if (!keys.has(`${c.page}\u0000${c.state}`)) keys.set(`${c.page}\u0000${c.state}`, c);
  for (const [key, { page, state }] of keys) {
    lines.push("", `## ${page} · ${state}`);
    const s = d.scopes.find((x) => `${x.page}\u0000${x.state}` === key);
    lines.push(`Verdict: ${s ? scopeVerdict(s, d.revision) : "Page removed"}`);
    for (const sc of s?.scores ?? []) lines.push(`Score ${sc.criterion}: ${sc.value}${sc.note ? ` — ${sc.note}` : ""}`);
    for (const c of d.comments.filter((x) => `${x.page}\u0000${x.state}` === key)) {
      lines.push(`- ${c.id} (${c.status}${c.variant ? `, ${c.variant}` : ""}): ${c.text}`);
      for (const t of c.thread.slice(1)) lines.push(`  - Rev ${t.revision} ${t.by} ${t.action}${t.text ? `: ${t.text}` : ""}`);
    }
  }
  lines.push("", "## Overall verdict", d.overall.verdict === null ? "No overall verdict (changes requested)" : verdictWord(d.overall.verdict));
  if (d.overall.note) lines.push(`Note: ${d.overall.note}`);
  lines.push("", `Pick: ${pickWords(d.pick)}`);
  for (const v of d.variant_scores) lines.push(`Score ${v.variant} ${v.criterion}: ${v.value}${v.note ? ` — ${v.note}` : ""}`);
  return lines;
}

function attachmentBytes(a: Attachment): number {
  const text = a.kind === "image" ? a.data : a.kind === "link" ? a.url : a.content;
  return new TextEncoder().encode(text).length;
}

/** `1.2 KB`-style size, for Attachments and the database size line. */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Copy as Markdown (answered-log spec): title, callsign, project and Outcome with its time; the
 * context; each Question with its answer, setter and note (for a Revision: Verdicts and Comments by
 * page × state, then the overall Verdict, Pick and scores); the Round note or redirect message;
 * links; Attachments as one line each (kind, title, size), without their bodies. */
export function entryMarkdown(entry: LogEntry): string {
  const { round, answer, meta } = entry;
  const lines: string[] = [
    `# ${round.title}`,
    `${meta.callsign} · ${meta.project ?? "no project"} · ${OUTCOME_WORDS[answer.outcome]} · ${answer.decided_at}`,
  ];
  if (round.context) lines.push("", round.context);
  for (const q of round.questions) {
    const qa = answer.schema === "hermes.answer/v1" ? answer.questions[q.id] : undefined;
    lines.push("", `## ${q.prompt}`, `${formatAnswerValue(q, qa)} — ${formatSetter(qa)}`);
    if (qa?.note) lines.push(`Note: ${qa.note}`);
  }
  if (answer.schema === "hermes.answer/v2") {
    if (answer.design) lines.push(...revisionMarkdown(answer.design));
    else lines.push("", "Feedback: Not sent");
  }
  if (answer.outcome === "redirected" && answer.message) lines.push("", `Redirect: ${answer.message}`);
  else if (answer.note) lines.push("", `Note: ${answer.note}`);
  if (round.links?.length) {
    lines.push("", "Links:");
    for (const link of round.links) lines.push(`- [${link.label ?? link.url}](${link.url})`);
  }
  const attachments = [...(round.attachments ?? []), ...round.questions.flatMap((q) => q.attachments ?? [])];
  if (attachments.length) {
    lines.push("", "Attachments:");
    for (const a of attachments) lines.push(`- ${a.kind}: ${a.title ?? "(untitled)"} (${formatBytes(attachmentBytes(a))})`);
  }
  return lines.join("\n");
}
