# Copilot agent SDK for Sparks Brainstorms

Question ([#69](https://github.com/jazhou-adobe/hermes-hub/issues/69), part of [#68](https://github.com/jazhou-adobe/hermes-hub/issues/68)): Which agent SDK lets the Hub run a GitHub Copilot agent with a chosen model, and what does it need?

Researched 2026-12-15. Sources: the published npm packages (unpacked and read), the installed Copilot CLI's `--help`, and GitHub changelog posts.

## Summary

- **SDK:** the first-party **Copilot SDK** reached GA on 2026-06-02. The npm package is `@github/copilot-sdk` (latest `1.0.34`, MIT). GitHub is renaming it to **Microsoft Copilot SDK**, and `@microsoft/copilot-sdk` (latest `2.0.13`, MIT) is published as well. Existing names keep working "during the transition" ([GA][ga], [rename][rename], `npm view`).
- **How it runs:** the SDK is "programmatic control of GitHub Copilot CLI via JSON-RPC". It launches a bundled Copilot runtime as a child process. The runtime comes from a per-platform optional npm package (macOS, Linux, Linux musl, and Windows, each on x64 and arm64), so no separate `copilot` install is needed. `COPILOT_CLI_PATH` can point it at an existing install instead (SDK README).
- **Bun:** the SDK declares Node `^20.19.0 || >=22.12.0`. Under Bun its code (`getNodeExecPath`) launches the runtime with **`node` from PATH**, so a Bun Hub still needs Node installed. Bun is not documented as supported. **Unverified:** whether it works end to end under Bun.
- **Auth:** uses the Human's logged-in Copilot user by default (`useLoggedInUser: true`). Alternatives are an explicit `gitHubToken`, a rotating `gitHubTokenProvider`, the env tokens `COPILOT_GITHUB_TOKEN` > `GH_TOKEN` > `GITHUB_TOKEN`, or BYOK through `provider`, which needs no GitHub auth. Every Copilot plan can use it, including Copilot Free for personal use ([GA][ga]).
- **Model by name:** set `createSession({ model: "<id>" })`. You can switch mid-session with `session.setModel(id)`, or let Copilot pick with `"auto"`. `client.listModels()` returns `ModelInfo` with `id`, `name`, `capabilities`, `policy.state` (`enabled|disabled|unconfigured`), `billing.multiplier`, and `supportedReasoningEfforts`. The available ids depend on the account and its policy.
- **Sessions:** sessions are multi-turn (`send` / `sendAndWait`). `streaming: true` emits `assistant.message_delta` and `assistant.reasoning` delta events. Other session APIs are `resumeSession(id)`, `listSessions`, `deleteSession`, `abort()`, and `disconnect()`.
- **Custom tools:** `defineTool(name, { description, parameters: zod, handler, skipPermission? })` runs the handler inside the Hub process. There is also a built-in `ask_user` path (`onUserInputRequest`, which takes a question, choices, and allowFreeform) and an elicitation variant. Either can carry the Hub's structured Questions.
- **Built-in tools and permissions:** the agent has file, shell, URL, and MCP tools. The `availableTools` and `excludedTools` filters (`builtin:*`, `custom:*`, and so on) control which tools the model sees. `onPermissionRequest` decides each call (`approve-once`, `reject`, …). Setting `availableTools` to only custom tools gives a "no file or shell" agent. `workingDirectory` can be set per session.
- **Cost:** model `billing.multiplier` and quota snapshots (`premium_interactions`, usage-based flag) are exposed via RPC types. Plan-level premium-request rules are on GitHub's billing docs (not re-verified here).
- **Comparison:** Claude Agent SDK (`@anthropic-ai/claude-agent-sdk` 0.3.347, proprietary licence, API key) and OpenAI Agents SDK (`@openai/agents` 0.23.2, MIT, Bun officially supported) have the same seams: auth, model by name, in-process tools, and tool allow/deny.

## Findings

### 1. Package, maturity, licence

- The public preview was announced 2026-04-02 and GA followed on 2026-06-02. The GA post describes it as "Available to all existing GitHub Copilot subscribers, including Copilot Free for personal use, and to non-Copilot users via BYOK." It ships in six languages, and the Node package is `@github/copilot-sdk` ([GA][ga], [preview][preview]).
- Announced 2026-10-28: "GitHub Copilot SDK is becoming Microsoft Copilot SDK". The repo is moving to the Microsoft org in phases, and "No immediate changes are required" ([rename][rename]). The v2.0.0 release is at [microsoft/copilot-sdk][v2].
- `npm view @github/copilot-sdk`: version `1.0.34`, licence MIT, repo `github/copilot-agent-runtime`, `copilotCliVersion` `1.0.112`. `npm view @microsoft/copilot-sdk`: latest `2.0.13`, prerelease `2.0.14-preview.2`, licence MIT.
- Use of Copilot itself is governed by the GitHub Terms ([GA][ga] footer links the GitHub Terms of Service). The SDK code is MIT (README "License").

### 2. Runtime and Bun

- From the README Prerequisites: "Node.js ^20.19.0 or >=22.12.0". The runtime ships in "an optional `@github/copilot-sdk-<platform>` package … starting the SDK performs no runtime download. Set `COPILOT_CLI_PATH` to use an existing installation instead." There are 8 platform packages: darwin, linux, and win32 on x64 and arm64, plus linuxmusl on x64 and arm64 (`npm view … optionalDependencies`).
- The SDK supports three connection modes: a managed child process (the default), `RuntimeConnection.forUri(url)` to attach to an already-running runtime, and `RuntimeConnection.forInProcess()` (FFI, **experimental**). The SDK depends on `koffi` (FFI), `vscode-jsonrpc`, and `zod` (README "CopilotClient constructor", `package.json`).
- `dist/client.js`: `function getNodeExecPath(){ if (process.versions.bun) return "node"; return process.execPath; }`. Under Bun, the runtime is therefore spawned with `node` from PATH.
- The Copilot CLI installed on this Mac is version 1.0.91 (`copilot --version`). It is not required by the SDK.

### 3. Authentication

- Client options (README "CopilotClient constructor"):
  - `gitHubToken?`: takes priority over other auth methods.
  - `useLoggedInUser?`: defaults to true, and to false when a token is given. It cannot be combined with `forUri`.
- Session option: `gitHubTokenProvider` for rotating tokens. Each token must have more than one hour left after validation.
- `copilot help environment`: `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, and `GITHUB_TOKEN` (in that order of precedence) override stored credentials. `copilot login` stores the Human's login under `COPILOT_HOME` (default `~/.copilot`). Setting `COPILOT_PROVIDER_BASE_URL`, `_TYPE` (openai/azure/anthropic), and `_API_KEY` enables BYOK, where "GitHub authentication is not required."
- GitHub Apps and server-to-server auth are GA as of 2026-12-03 ([s2s][s2s]).
- Org/enterprise policy: `ModelInfo.policy.state` reports whether a model is `enabled`, `disabled`, or `unconfigured` for the account. With `enableManagedSettings`, `approveAll` throws and `managedApprovalRequired` is set on requests (README "Permission Handling"). **Unverified:** the exact admin settings that gate CLI and SDK use for Business/Enterprise seats.

### 4. Choosing a model

- `SessionConfig.model` takes ids such as "gpt-5" or "claude-sonnet-4.5" and is required with BYOK. `reasoningEffort` accepts `low|medium|high|xhigh|max`. `model: "auto"` with `capi.autoTier` lets Copilot route the request (README "createSession").
- `session.setModel(model)` switches models mid-session. `client.listModels()` and `client.rpc.models.list()` return `ModelInfo[]` (`dist/types.d.ts`).
- CLI equivalent: `--model <model>` ("use 'auto' to let Copilot pick") or the `COPILOT_MODEL` env var (`copilot --help`).
- Accounting:
  - `ModelBilling.multiplier` is the "Billing cost multiplier relative to the base rate".
  - RPC types expose quota snapshots with a `premium_interactions` entry and a flag "Whether the account is on usage-based (token/AI-credit) billing rather than a fixed premium-request quota" (`dist/generated/rpc.d.ts`).
  - Under Auto on Free/Student, the resolved model is what gets tokenized.

### 5. Sessions, streaming, cancel

- Methods: `createSession`, `resumeSession(id, config)` (handlers and tools must be re-supplied), `listSessions`, `deleteSession`, `session.send` / `sendAndWait(timeout)`, `session.abort()`, `getEvents()`, `disconnect()`. Sessions also support `await using`.
- Events: `user.message`, `assistant.message`, `assistant.message_delta`, `tool.execution_start` / `_complete`, among others. With `streaming: true`, deltas arrive incrementally, and the final `assistant.message` is always sent (README "Streaming", "Event Types").
- Structured output is in **preview** (README).
- `infiniteSessions` provides automatic context compaction.

### 6. Custom tools and asking the Human

- `defineTool` takes Zod parameters and an async handler that runs in the host process ("let the CLI call back into your process"). Setting `skipPermission: true` skips the permission prompt.
- Tools can be swapped at runtime with `session.setTools()`. Built-ins (for example `edit_file`) can be overridden.
- A tool without `handler` is declaration-only and is resolved through pending tool-call RPCs (README "Tools", "createSession").
- Asking the Human:
  - `onUserInputRequest(request)` enables `ask_user`. The request has `question`, `choices?`, and `allowFreeform`, and the handler returns `{ answer, wasFreeform }`.
  - `askUserVariant: "elicitation"` together with `onElicitationRequest` asks for structured forms (README "User Input Requests", "Elicitation Requests").

### 7. Built-in tools, permissions, working directory

- Built-in tools include file edit, shell, grep, URL fetch, and MCP ([GA][ga]; `copilot help permissions`).
- `availableTools` and `excludedTools` accept `builtin:*`, `builtin:<name>`, `mcp:*`, and `custom:*` patterns. `excludedTools` always wins (`dist/types.d.ts`). This controls which tools the model sees, so `availableTools: ["custom:*"]` hides file and shell tools.
- Permission control:
  - `onPermissionRequest` runs before each tool execution and returns `approve-once`, `approve-for-session`, `approve-for-location`, `approve-permanently`, `reject`, `user-not-available`, or `no-result`.
  - Without a handler, permission requests stay pending as events (README "Permission Handling").
- CLI flag equivalents: `--available-tools`, `--excluded-tools`, `--allow-tool`, and `--deny-tool` with patterns `shell(cmd:*)`, `write(path)`, `url(domain)`, and `<mcp>(tool)`. Deny rules beat allow rules (`copilot help permissions`).
- Working directory:
  - `workingDirectory` can be set on the client (runtime process cwd) and on each session.
  - `trustWorkingDirectory: "session"|"user"` controls whether the directory is trusted.
  - Per `copilot help environment`, trusting a directory loads its skills, plugins, MCP servers, and hooks.

### 8. Other SDKs at the same seams

| Seam | Copilot SDK | Claude Agent SDK | OpenAI Agents SDK |
|---|---|---|---|
| Package / licence | `@github/copilot-sdk` 1.0.34 / `@microsoft/copilot-sdk` 2.0.13, MIT | `@anthropic-ai/claude-agent-sdk` 0.3.347, "SEE LICENSE IN README.md" (Anthropic terms) | `@openai/agents` 0.23.2, MIT |
| Runtime | spawns bundled runtime (per-platform optional pkg); needs Node | spawns bundled Claude Code binary from per-platform optional pkg; `engines.node >=18.14` ([quickstart][cq]) | in-process library; README lists Node 22+, Deno, **Bun**, Cloudflare Workers |
| Auth | Human's Copilot login, GitHub token, or BYOK | `ANTHROPIC_API_KEY` (or Bedrock/Vertex/Foundry) read from env ([quickstart][cq]) | `OPENAI_API_KEY` (or custom model provider) |
| Model by name | `model`, `setModel`, `listModels()` | `model` option ([TS ref][cts]) | `new Agent({ model })` |
| Custom tools | `defineTool` (zod), `ask_user` / elicitation | `createSdkMcpServer` + `tool()` in-process MCP ([TS ref][cts]) | `tool({ parameters: zod, execute })` |
| Permissions | `availableTools` / `excludedTools`, `onPermissionRequest` | `allowedTools` / `disallowedTools`, `permissionMode`, `canUseTool`, `cwd` ([TS ref][cts]) | no file or shell tools unless added; sandbox clients are opt-in |

The OpenAI and Claude rows come from `npm view` and the package READMEs, plus the Claude docs linked above. Their details were not read as deeply as the Copilot SDK's.

## Open points / unverified

- The SDK was not run under Bun. Its code path implies `node` must be on PATH.
- Exact Business/Enterprise policy toggles for SDK/CLI use, and per-plan premium-request allowances. These need the GitHub billing docs.
- The concrete model ids for the Human's account are only knowable by calling `listModels()` while logged in. That call was not made, to avoid spending quota or logging in.
- During the GitHub→Microsoft rename, which package name to depend on (`@github/…` 1.x vs `@microsoft/…` 2.x) is an open question. The 2.0.0 release notes describe breaking changes.

## Sources

- `npm pack @github/copilot-sdk@1.0.34`: `README.md`, `package.json`, `dist/client.js`, `dist/types.d.ts`, `dist/generated/rpc.d.ts`
- `npm view @github/copilot-sdk`, `npm view @microsoft/copilot-sdk`, `npm view @anthropic-ai/claude-agent-sdk`, `npm view @openai/agents` (incl. readme)
- `copilot --version`, `copilot --help`, `copilot help environment`, `copilot help permissions` (CLI 1.0.91)
- [ga]: https://github.blog/changelog/2026-06-02-copilot-sdk-is-now-generally-available
- [preview]: https://github.blog/changelog/2026-04-02-copilot-sdk-in-public-preview
- [rename]: https://blog.github.com/changelog/2026-10-28-github-copilot-sdk-is-becoming-microsoft-copilot-sdk/
- [v2]: https://github.com/microsoft/copilot-sdk/releases/tag/v2.0.0
- [s2s]: https://blog.github.com/changelog/2026-12-04-github-copilot-server-to-server-authentication-is-now-generally-available
- [cts]: https://code.claude.com/docs/en/agent-sdk/typescript
- [cq]: https://code.claude.com/docs/en/agent-sdk/quickstart

[ga]: https://github.blog/changelog/2026-06-02-copilot-sdk-is-now-generally-available
[preview]: https://github.blog/changelog/2026-04-02-copilot-sdk-in-public-preview
[rename]: https://blog.github.com/changelog/2026-10-28-github-copilot-sdk-is-becoming-microsoft-copilot-sdk/
[v2]: https://github.com/microsoft/copilot-sdk/releases/tag/v2.0.0
[s2s]: https://blog.github.com/changelog/2026-12-04-github-copilot-server-to-server-authentication-is-now-generally-available
[cts]: https://code.claude.com/docs/en/agent-sdk/typescript
[cq]: https://code.claude.com/docs/en/agent-sdk/quickstart
