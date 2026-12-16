/**
 * What a Handoff copies (sparks spec: What a Handoff copies). One module for the Hub and the Command Center:
 * the Command Center builds the text it writes to the clipboard, the Hub the markdown it returns, by the same rules.
 */

/** The agents a Spark can be handed off to as a ready-to-paste command, in the Handoff menu's order. */
export const SPARK_AGENTS = ["claude", "codex", "omp"] as const;
export type SparkAgent = (typeof SPARK_AGENTS)[number];

/** A random number in [0, 1); injectable so tests can force a delimiter. */
export type RandomSource = () => number;

const cryptoRandom: RandomSource = () => crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32;

/**
 * `# <title>`, the note, then `Project: <root>`, joined by one blank line; empty parts are left out. The note
 * loses its trailing whitespace and leading blank lines (a command substitution would drop trailing newlines,
 * so the agent command could not carry them byte for byte); the first line's indentation stays.
 */
export function sparkMarkdown(spark: { title: string; note: string; project: string | null }): string {
  const note = spark.note.replace(/^\s*\n/, "").trimEnd();
  const parts = [`# ${spark.title}`];
  if (note) parts.push(note);
  if (spark.project) parts.push(`Project: ${spark.project}`);
  return parts.join("\n\n");
}

/**
 * `claude|codex|omp "$(cat <<'SPARK_xxxxxx' … )"`: the markdown as the first message of an interactive session,
 * with no `cd` and no flags. The quoted delimiter keeps `$`, backticks, quotes and backslashes literal in zsh and
 * bash; it is `SPARK_` plus 6 random lowercase base-36 characters, redrawn while a line of the markdown equals it.
 */
export function agentCommand(agent: SparkAgent, markdown: string, random: RandomSource = cryptoRandom): string {
  const lines = new Set(markdown.split("\n"));
  let delimiter: string;
  do {
    delimiter = "SPARK_";
    for (let i = 0; i < 6; i++) delimiter += Math.floor(random() * 36).toString(36);
  } while (lines.has(delimiter));
  return `${agent} "$(cat <<'${delimiter}'\n${markdown}\n${delimiter}\n)"`;
}
