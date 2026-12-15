# Handoff prompt limits: prefilled GitHub issue URLs and agent CLI initial prompts

Ticket: [#70](https://github.com/jazhou-adobe/hermes-hub/issues/70) — How long can a prefilled GitHub new-issue URL be, and how do Claude Code, Codex and omp take a long prompt on the command line?

Researched 2026-12-15 on macOS (arm64), claude / codex (npm, Node 22) / omp v19.6.0 installed.

## Summary

- GitHub Docs document `title`, `body`, `labels`, `milestone`, `assignees`, `projects`, `template` (plus issue-form field ids) as `/issues/new` query parameters; invalid params or missing permission → `404`; a URL over "the server limit" → `414 URI Too Long`. **No numeric limit is documented.**
- Measured (logged out, `github.com/cli/cli/issues/new?title=t&body=<n×'a'>`): n ≤ 6800 → `302` (login redirect, normal); n ≈ 7000–7500 → `500`; ≈ 8000–8100 → connection reset; ≥ 8150 → `414 Bad request` page. No truncation observed — GitHub errors rather than trims.
- Practical budget: keep the **whole encoded URL under ~6 KB** (body ≈ 6 KB *after* percent-encoding; markdown with spaces/newlines/non-ASCII can expand 3×). Longer Write-ups need a fallback (truncate + "see full text", or copy-markdown/`gh issue create --body-file`).
- `claude [prompt]`: interactive by default with the positional prompt as first message; `-p/--print` is non-interactive (stdin only documented for `--print`).
- `codex [PROMPT]`: positional "Optional user prompt to start the session" starts the interactive TUI; `codex exec` is the non-interactive variant.
- `omp [MESSAGES...]`: positional messages start interactive; `@file` prefix attaches a file (e.g. `omp @prompt.md "…"`); `-p` is non-interactive.
- macOS `getconf ARG_MAX` = 1048576 (1 MiB, args + environment combined) — a multi-KB prompt as one argument is far below the limit for all three CLIs.
- Safe ready-to-paste zsh form for arbitrary markdown: a quoted heredoc fed into a command substitution, e.g. `claude "$(cat <<'SPARK_EOF' … SPARK_EOF)"`; the quoted delimiter disables `$`, backtick and `\` expansion. The only constraint is that the delimiter line must not appear in the text.

## Findings

### GitHub prefilled new-issue URL

Docs ([Creating an issue → from a URL query](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/creating-an-issue#creating-an-issue-from-a-url-query)) quote: "If you create an invalid URL using query parameters, or if you don't have the proper permissions, the URL will return a `404 Not Found` error page. If you create a URL that exceeds the server limit, the URL will return a `414 URI Too Long` error page." Parameters: `title`, `body`, `labels` (comma list), `milestone`, `assignees`, `projects` (`org/N`), `template` (file in `ISSUE_TEMPLATE` under root, `docs/` or `.github/`); custom issue-form fields by id. Each param needs the corresponding permission (e.g. triage to set labels).

Measurement (command: `curl -s -o /dev/null -w "%{http_code}" "https://github.com/cli/cli/issues/new?title=t&body=$(head -c N /dev/zero | tr '\0' a)"`, read-only, logged out):

| body length N | result |
| --- | --- |
| 4000, 6000, 6500, 6800 | 302 (redirect to login — expected) |
| 7000, 7500 | 500 |
| 8000, 8100, 200000 | connection closed by server (curl 000) |
| 8150, 8192, 8300, 10000–64000 | 414, HTML "Bad request · GitHub" |

Interpretation [INFERENCE]: front-end cap ≈ 8 KB request line; the 7 KB `500` while logged out is likely the login redirect embedding the URL in `return_to`. Logged-in behaviour between 6.8 KB and 8 KB was **not** verified. Browsers allow far longer URLs, so the server is the binding limit.

### Claude Code

`claude --help`: "Usage: claude [options] [command] [prompt] — Claude Code - starts an interactive session by default, use -p/--print for non-interactive output"; `--input-format` "only works with --print". So interactive + initial prompt = `claude "<prompt>"`. Docs: [CLI reference](https://docs.anthropic.com/en/docs/claude-code/cli-reference) (`claude "query"` = start interactive with initial prompt; `cat file | claude -p "query"` = piped, print mode). No file-reference flag for the user prompt; inside the prompt `@path` file mentions are a Claude Code interactive feature [unverified for the initial prompt].

### Codex CLI

`codex --help`: "Usage: codex [OPTIONS] [PROMPT] … [PROMPT] Optional user prompt to start the session"; "If no subcommand is specified, options will be forwarded to the interactive CLI"; `-i/--image <FILE>` attaches images; `exec` = non-interactive. Docs: [openai/codex README](https://github.com/openai/codex) / [Codex CLI docs](https://developers.openai.com/codex/cli). Reading the interactive prompt from stdin: not documented in `--help` [unverified]; `codex exec` accepts `-` for stdin per its help [unverified here].

### omp

`omp --help` (v19.6.0): "ARGUMENTS MESSAGES Messages to send (prefix files with @)"; examples "omp @prompt.md @image.png \"What color is the sky?\"" and "omp -p …" (non-interactive). So omp can take the Write-up as a file: write it to a temp file and run `omp @/path/spark.md` — no quoting concerns at all. Stdin as interactive prompt: not documented [unverified].

### Argument length and quoting (zsh/macOS)

- `getconf ARG_MAX` → `1048576`. Applies to argv+envp total per `execve`; a single argument on macOS has no separate smaller cap (Linux has `MAX_ARG_STRLEN` 128 KiB) [macOS per-arg cap from `sysctl kern.argmax`/XNU, not separately tested].
- Recommended paste form (works in zsh and bash):

```zsh
claude "$(cat <<'SPARK_EOF'
# Write-up
Any `code`, $vars, "quotes", 'apostrophes' and \backslashes stay literal.
SPARK_EOF
)"
```

  Same shape for `codex "$(…)"` and `omp "$(…)"`. Quoted delimiter (`'SPARK_EOF'`) = no expansion. `$(…)` strips trailing newlines only. Pick a delimiter that cannot occur in the text (e.g. include a random suffix). Avoid single-quote-wrapping the text (`'…'`) since embedded `'` must become `'\''`.
- Pasting a very long command into an interactive terminal is subject to terminal/zsh line-editor behaviour (bracketed paste); not a hard limit [unverified for >100 KB].

## Open points / unverified

- Exact GitHub threshold when logged in (between ~6.8 KB and 8 KB); whether issue-form templates change limits.
- Codex/Claude interactive stdin prompt support; Claude `@file` in initial prompt.
- CLI versions change fast; re-check `--help` when implementing.

## Sources

- https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/creating-an-issue#creating-an-issue-from-a-url-query
- `curl` probes against `https://github.com/cli/cli/issues/new` (2026-12-15)
- `claude --help`, `codex --help`, `omp --help` (installed CLIs); https://docs.anthropic.com/en/docs/claude-code/cli-reference ; https://github.com/openai/codex
- `getconf ARG_MAX` on this Mac
