/**
 * What a Handoff copies (sparks spec; issue #81): the markdown and agent-command builders the Hub and the
 * Command Center share. Each agent command is run through zsh with the agent swapped for a function that
 * prints its first argument, proving the pasted command hands the agent the markdown byte for byte.
 */
import { describe, expect, test } from "bun:test";
import { agentCommand, sparkMarkdown, SPARK_AGENTS } from "../src/spark-handoff.ts";

const HUB = "/Users/me/projects/hermes-hub";

/** A random source that yields `values` in order (each in [0, 1)), then fails. */
function draws(...values: number[]): () => number {
  return () => {
    const next = values.shift();
    if (next === undefined) throw new Error("drew more than expected");
    return next;
  };
}
/** Six draws that pick base-36 digit `d` each time: `SPARK_dddddd`. */
const six = (d: number) => Array<number>(6).fill((d + 0.5) / 36);

describe("sparkMarkdown", () => {
  test("title, note and Project line, joined by one blank line", () => {
    expect(sparkMarkdown({ title: "Group Feed Rounds by project", note: "One column per project.\n\n- keep order", project: HUB })).toBe(
      "# Group Feed Rounds by project\n\nOne column per project.\n\n- keep order\n\nProject: /Users/me/projects/hermes-hub",
    );
  });

  test("an empty note is left out", () => {
    expect(sparkMarkdown({ title: "Weekly mileage chart", note: "", project: HUB })).toBe("# Weekly mileage chart\n\nProject: /Users/me/projects/hermes-hub");
  });

  test("no project leaves out the Project line", () => {
    expect(sparkMarkdown({ title: "Weekly mileage chart", note: "Bars per week.", project: null })).toBe("# Weekly mileage chart\n\nBars per week.");
    expect(sparkMarkdown({ title: "Just a title", note: "", project: null })).toBe("# Just a title");
  });

  test("a note of only blank lines is empty; trailing whitespace and leading blank lines go, indentation stays", () => {
    expect(sparkMarkdown({ title: "T", note: " \n\n\t\n", project: null })).toBe("# T");
    expect(sparkMarkdown({ title: "T", note: "\n\n    code first\nthen text\n\n", project: null })).toBe("# T\n\n    code first\nthen text");
  });
});

describe("agentCommand", () => {
  test("the agent, then the markdown in a quoted heredoc inside a command substitution; no cd, no flags", () => {
    expect(agentCommand("claude", "# Title\n\nNote", draws(...six(10)))).toBe("claude \"$(cat <<'SPARK_aaaaaa'\n# Title\n\nNote\nSPARK_aaaaaa\n)\"");
    expect(agentCommand("codex", "# T", draws(...six(0)))).toBe("codex \"$(cat <<'SPARK_000000'\n# T\nSPARK_000000\n)\"");
    expect(agentCommand("omp", "# T", draws(...six(35)))).toBe("omp \"$(cat <<'SPARK_zzzzzz'\n# T\nSPARK_zzzzzz\n)\"");
  });

  test("the delimiter is SPARK_ plus 6 lowercase base-36 characters, fresh per copy", () => {
    const delimiters = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const delimiter = /<<'(SPARK_[0-9a-z]+)'/.exec(agentCommand("claude", "# T"))![1]!;
      expect(delimiter).toMatch(/^SPARK_[0-9a-z]{6}$/);
      delimiters.add(delimiter);
    }
    expect(delimiters.size).toBeGreaterThan(45);
  });

  test("a delimiter equal to a line of the markdown is redrawn; one merely inside a line is not", () => {
    const markdown = sparkMarkdown({ title: "Heredocs", note: "SPARK_aaaaaa\nnot SPARK_bbbbbb alone", project: null });
    expect(agentCommand("claude", markdown, draws(...six(10), ...six(11)))).toBe(
      "claude \"$(cat <<'SPARK_bbbbbb'\n# Heredocs\n\nSPARK_aaaaaa\nnot SPARK_bbbbbb alone\nSPARK_bbbbbb\n)\"",
    );
  });
});

const zsh = Bun.which("zsh");
const TRICKY = [
  "Cost is $HOME and ${PATH} and $(whoami) and `date`",
  "Quotes: 'single' \"double\" \\\"escaped\\\" and a lone ' and \"",
  "Backslashes: C:\\new\\table \\\\ \\n \\$ \\` and a trailing \\",
  "Parens ( ) )) \"$(\" and EOF and SPARK_ and !! and !$ and #!/bin/sh",
  "Non-ASCII: café · naïve · 日本語 · 🚀 · — · “curly”",
  "SPARK_000000",
  "\ttab-indented line and trailing spaces   ",
].join("\n");

describe.skipIf(!zsh)("agentCommand through zsh", () => {
  const cases: [string, { title: string; note: string; project: string | null }][] = [
    ["title only", { title: "Just a title", note: "", project: null }],
    ["empty note with a project", { title: "Weekly mileage chart", note: "", project: HUB }],
    ["a note of $, backticks, quotes, backslashes, a SPARK_ line and non-ASCII, no project", { title: "Héllo `$x` \"q\" 'q' \\", note: TRICKY, project: null }],
    ["the same note with a project and a trailing newline", { title: "Tricky", note: `${TRICKY}\n`, project: HUB }],
  ];
  for (const agent of SPARK_AGENTS) {
    for (const [name, spark] of cases) {
      test(`${agent}: ${name} comes back byte for byte`, () => {
        const markdown = sparkMarkdown(spark);
        // The first draw collides with the note's SPARK_000000 line, forcing a redraw.
        const command = agentCommand(agent, markdown, name.includes("SPARK_") ? draws(...six(0), ...six(1)) : undefined);
        const run = Bun.spawnSync([zsh!, "-f", "-c", `${agent}() { printf %s "$1"; }\n${command}`]);
        expect(run.stderr.toString()).toBe("");
        expect(run.exitCode).toBe(0);
        expect(Buffer.from(run.stdout).equals(Buffer.from(markdown, "utf8"))).toBe(true);
      });
    }
  }
});
