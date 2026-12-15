# Mimi

Mimi is an agent harness you open in any folder, like `pi` or `claude`. Each
folder is a workspace with its own agents, models and MCP servers, kept in
files. Pi (`@earendil-works/pi-coding-agent`) runs the agents; mimi adds
accounts and encrypted credentials, routing with fallback, `localOnly`, and a
shared run history for the CLI, the API and its dashboard.

Cost principle: **manual (0 tokens) → script (0 tokens) → agent (tokens)**.

## Layout

```text
apps/
  cli/        # mimi: TUI, -p, account, secret, migrate
  api/        # Hono API over the same core (localhost, token); serves the dashboard
  web/        # dashboard: plain HTML and JS, no build
packages/
  core/       # workspace, accounts, secrets, agents, routing, session, history
  shared/     # zod schemas of every config file
  sandbox/    # Matchlock microVM for the authorized lab
docs/         # api.md, architecture.md, pentest-lab.md, adr/
```

## Install

```bash
bun install
ln -s "$PWD/apps/cli/bin/mimi" ~/.local/bin/mimi   # needs `bun` in PATH, or MIMI_BUN=/path/to/bun
```

`bun run check` runs the typecheck, the dashboard's syntax and imports check
and the tests, as CI does on every push and pull request.

`bin/mimi` starts Bun from mimi's own folder and passes the workspace as
`--cwd`, so a workspace's `.env` is never loaded into mimi's process.

## First steps

The quickest way is the dashboard, from any folder:

```bash
cd ~/tesis && mimi dashboard           # opens the browser on this folder; Ctrl+C closes it
```

Opening `mimi` in a terminal also opens the dashboard on that folder, so the
TUI and the browser work side by side (`--no-dashboard` to skip it).

Its first screen, Empezar, takes you through the passphrase, an account (a
provider of Pi's catalog or any OpenAI-compatible endpoint, with its key stored
as a secret) and the model of the `default` agent, picked from a list. This is
done once: accounts, secrets and agents live in `~/.mimi` and serve every
folder. The same from the terminal:

```bash
mimi secret init                       # post-quantum age identity, protected by a passphrase
mimi account add nvidia --provider nvidia --auth secret:nvidia
mimi secret set nvidia                 # value is read hidden (or from a pipe); there is no `get`
mimi account add claude --provider anthropic --auth pi-login   # uses `pi auth login anthropic`
mimi account check --ping

cd ~/tesis && mimi                     # Pi's TUI, agent `default`
mimi --agent dev -p "Resume el README"  # one answer and exit
mimi runs                              # this folder's history
mimi run list-audio stems              # a skill's script, no model (0 tokens)
mimi skill list                        # skills and the agent's pending proposals
mimi usage                             # this month's spend per account and workspace
mimi budget --usd 5                    # monthly budget of this folder
mimi index                             # index the documents of .mimi/rag.json (incremental)
mimi search "garzas 2022"              # what the agent's `search` tool would find
```

## Folder context (`/init`)

What the agent knows about a folder when it starts is the context file Pi loads
(the first of `AGENTS.override.md`, `AGENTS.md`, `CLAUDE.md`) plus those of the
folders above. `/init` in the TUI (or `mimi init`, or Contexto → Lanzar /init in
the dashboard) prepares it, one folder at a time:

1. **Inventory, no model:** files (what git tracks, or a walk of the tree),
   manifests and their commands, git origin (your commits or someone else's),
   the context in place and the inherited one, documents, Reaper projects
   (tempo, tracks, FX from the `.RPP`; audio is never read) and the files that
   must not be opened: keys, `.env`, personal documents and the `exclude` of
   `.mimi/config.json`. Written to `.mimi/cache/inventory.json`.
2. **Template** (`lab`, `dev`, `audio`, suggested from the inventory): agents by
   role (in `lab`, `executor` and `reviewer` are local and `localOnly`), skills
   (`audio` gets a backup of the `.RPP`), `rag.json` in `grep` mode and
   `.mimi/config.json`. Only files that do not exist are proposed.
3. **Draft.** An empty folder gets a short interview and an `AGENTS.md`
   skeleton. Otherwise the agent reads a few key files (at most 15; sensitive
   ones are blocked), cites every claim as `` `path:line` `` and calls
   `propose_context`. With a context file already there it only proposes the
   sections that are missing, appended at the end.
4. **Check:** cited files and lines exist, commands are declared by a manifest
   or exist as scripts, no key or known secret, a reasonable size. Then the
   `reviewer` agent's model (local only, under `localOnly`) reviews the draft
   against the cited lines once; the agent fixes what holds and proposes again.
5. **Approval.** The TUI asks; otherwise the proposal waits in
   `.mimi/context-proposal/` (edit `context.md` there if you like):

```bash
mimi init dev                          # the TUI starting with /init dev
mimi context show                      # the pending proposal, its check and review
mimi context approve                   # write it (and the template files that are missing)
mimi context check                     # drift: does the context still match the folder?
```

Nothing in mimi reads a path listed in `.mimi/config.json` `exclude` (file
tools, `bash` commands that name it, the RAG).

Coming from the old database: `mimi migrate apps/api/harness.db` writes
`~/.mimi/accounts.json` and `~/.mimi/agents/*.md` (it never overwrites) and
offers to encrypt the keys it finds in the environment or the `.env` beside it.

## Files

```text
~/.mimi/
├── accounts.json          # accounts, no secrets
├── models.json            # generated from accounts.json for Pi
├── identity.age           # age identity (ML-KEM-768 + X25519), encrypted with the passphrase
├── recipient.txt          # public key: encrypting needs no passphrase
├── secrets/<name>.age     # one secret per file
├── agents/<name>.md       # global agents
├── middlewares/<name>.ts  # your own middlewares
├── steps/<name>/SKILL.md  # global skills for `mimi run`
├── skills/<name>/         # skill library: a folder uses only the ones it enables
├── sessions/              # Pi session files (CLI and dashboard chats, so they can continue)
└── mimi.db                # history (runs, messages, tool calls, usage, secret access)

<workspace>/
├── AGENTS.md              # your instructions; Pi loads them
├── .pi/mcp.json           # MCP servers (loaded only if you trust the folder)
├── .pi/skills/<name>/     # SKILL.md (+ scripts): Pi loads them; `mimi run` runs them
└── .mimi/
    ├── config.json        # { "agent": "dev", "localOnly": true, "accounts": { "nvidia": "nvidia-u" }, "skills": ["wrangler"] }
    ├── agents/<name>.md   # replaces the global agent of the same name
    ├── proposals/<name>/  # skills the agent proposed, waiting for `mimi skill approve`
    └── notes.md           # the agent's notes; promote what is useful to AGENTS.md
```

An account (`accounts.json`):

```json
{
  "nvidia-u": { "provider": "nvidia", "auth": "env:NVIDIA_API_KEY", "baseUrl": "https://integrate.api.nvidia.com/v1", "models": ["minimaxai/minimax-m3.1-flash"] },
  "claude":   { "provider": "anthropic", "auth": "pi-login" },
  "ollama":   { "provider": "ollama", "auth": "none", "baseUrl": "http://127.0.0.1:11434/v1", "models": ["llama3.1"] }
}
```

- `auth`: `secret:<name>`, `env:<VAR>`, `pi-login` or `none`. Keys reach Pi in
  memory (`setRuntimeApiKey`); `env:` variables are removed from the process
  environment first, so `bash`, MCP servers and `!` commands never see them.
- With `baseUrl` an account is its own Pi provider (several per provider are
  fine). Without it, it uses Pi's built-in provider and catalog: one per provider.
- Local = `baseUrl` on `localhost`, `127.0.0.1` or `::1`. `"paused": true` takes
  an account out of routing.
- A local model should declare its real context, as the server was started
  (`llama-server -c 16384`): `"models": [{ "id": "llama3.1", "contextWindow": 16384 }]`.
  Without it Pi assumes a large window and does not compact in time; automatic
  document passages take at most 20% of it.

An agent (`agents/<name>.md`):

```markdown
---
model: nvidia-u/minimaxai/minimax-m3.1-flash
fallback: [ollama/llama3.1, claude/claude-sonnet-5-5]
tools: [read, grep, bash]     # omitted: Pi's defaults
mcp: [reaper]                 # omitted: every server of mcp.json
localOnly: false
middlewares: [approvals, trim-results]   # replaces the workspace's list
description: Revisa cambios     # shown to the agents that can delegate to it
receives: Qué revisar           # what it gets as input
returns: Problemas con archivo:línea, o OK   # what its final answer must hold
delegates: [reviewer]           # agents it may hand work to (`delegate` tool)
---
Prompt, appended to Pi's system prompt.
```

`receives`, `returns` and the `delegates` (with their descriptions and what
they return) go into the agent's system prompt. With `delegates`, the agent gets
a `delegate` tool: the other agent runs a self-contained task as a **child run**
(`parentRunId`, `GET /runs/:id/chain`) with its own routing (chain, fallback,
keys, limits, budget), inherits `localOnly`, the target scope and the sandbox,
and its final answer comes back with mimi's check of it. No cycles, at most
three levels down, and a `localOnly` agent never answers to a cloud one (D10).
Its approval prompts wait for the dashboard (API) or are blocked (terminal).

Roles: `/init` drafts are reviewed by the `context-reviewer` role, which is
`roles["context-reviewer"]` of `.mimi/config.json`, else the agent named
`context-reviewer`, else `reviewer`. The review is a child run too. It gets
the draft and the lines it cites, so it has 8 model turns: then its tools go
away and it must answer with what it checked (two turns later it is stopped,
and the draft goes on as not reviewed).

Every final answer gets a procedural check (0 tokens): characters of a script
the conversation does not use (a model mixing in Chinese, say), cited files or
`path:line` that do not exist, and a last turn whose tool calls all failed (a
tool the agent does not have, a denied or blocked call): the run is `done` but
may have done nothing. The TUI warns, `-p` prints it on stderr, the API
sends a `checks` event, and the run keeps it in `metaJson.outputChecks`.

## Chains of agents

Each agent works alone (`mimi --agent planner -p "…"` only plans) and as a step
of a chain set by hand in `~/.mimi/chains/<name>.md` (or `.mimi/chains/`, which
wins in that folder). Each step's final answer is the next step's input:

```markdown
---
description: Ciberseguridad: plan con NVIDIA, preparación con Opus, ejecución local
steps:
  - {agent: planner, model: nvidia/minimaxai/minimax-m3.1-flash, pause: true}   # model only for this chain
  - {agent: preparer, model: claude/claude-opus-4-7, pause: true}
  - {agent: executor, localOnly: true}
---
Shared instructions, given to every step.
```

`pause: true` stops after that step so you review its answer before the next
one gets it: **continue**, **edit** it (in `$VISUAL`/`$EDITOR`; the next step
gets your version), **ask for changes** (the same agent redoes the step with your
comments, as a new run) or **cancel**. `mimi chain … --pause` pauses after every
step, `--no-pause` never; without a terminal, a chain that pauses stops there.
Each decision is kept in the step's run (`metaJson.review`).

A step can also set `fallback`, `delegates`, its own `task` (`{{input}}`,
`{{previous}}`, `{{previous_agent}}`, `{{previous_run}}`), `sandbox: true` (its
bash runs in the workspace's lab microVM, see below) and `next: [dev, devops]`:
the step picks who follows (its answer ends with `Siguiente: <agente>`), so
`planner` can plan and hand the work to whoever it needs. Every step is a run
whose parent is the step before (one tree in the history), with its own
routing; after a local-only step, the next steps are local-only too, unless you
reviewed that step at a pause and continued or edited it: what you read and let
through is the only thing that leaves local-only.

```sh
mimi chains                          # the chains and their shape
mimi chain ciber "audita 10.0.0.5"   # steps on stderr as they end, the last answer on stdout
mimi agents seed [--update]          # starting agents and chains (planner, preparer, executor,
                                     # reviewer, dev, devops, writer; ciber, dev, auto)
```

## Lab

For systems you own or are authorized in writing to test. Laboratorio in the
dashboard declares once per workspace the scope (who authorized what), the only
hosts the microVM may reach (each named in the scope) and the microVM (image,
CPUs, memory, time), as `lab` in `.mimi/config.json`; and launches the `lab`
chain inside them:

1. `executor` (local) works in a Matchlock microVM on a copy of the folder,
   without `exclude`d, sensitive or personal files, `.git` or `.mimi`; you
   approve each bash. Nothing it changes reaches the host, except the regular
   files it leaves in `evidencias/`, which come back to `evidencias/<run>/`.
2. `reviewer` (local) checks those files against its claims and the scope, and
   pauses: you continue, edit, ask for changes or cancel.
3. `writer` (cloud) gets only what you let through.

Every run records the scope; the screen warns when the scope or hosts changed
since the last launch (`.mimi/` is writable by agents). The `lab` template of
`/init` writes the chain, or the screen does. More in `docs/pentest-lab.md`.

`seed` never overwrites without `--update`, which rewrites prompt, tools and
contract but keeps each agent's model, fallback, MCP servers and middlewares (the
old file stays in `~/.mimi/.history`). In the terminal, a step's tool call that
needs approval asks there; from the API it waits in the dashboard.

In the dashboard, **Cadenas** does the same: create and edit a chain file, run it
(pausing where the chain says, after every step or never), decide the pending
pauses, and follow the steps' runs with their warnings and approvals.

## Skills

A skill is Pi's format: `.pi/skills/<name>/SKILL.md` plus files. Add
`metadata.run` to make it runnable without a model:

```markdown
---
name: list-audio
description: Lists the audio files of the folder. Use it to inventory stems.
metadata:
  run: scripts/list.sh
---
```

`mimi run list-audio stems` runs the script in the workspace folder
(`MIMI_SKILL_DIR` points to the skill) and records a run. The agent has a
`propose_skill` tool: in the TUI you approve on the spot; elsewhere the
proposal waits in `.mimi/proposals/` for `mimi skill approve <name>`.

### Library

`~/.mimi/skills/` keeps one copy of every skill for all folders. A folder
uses only the ones it enables: they are listed in `skills` of its
`.mimi/config.json` and nothing is copied, so the rest never reach its
prompt. A skill of the folder's own `.pi/skills` with the same name wins.

```sh
mimi skill import                 # copies the skills of ~/.claude/skills, ~/.config/opencode/skills and ~/.agents/skills
mimi skill library                # the library; ● = enabled in this folder
mimi skill enable wrangler cf-cli # or: disable
```

`import` resolves symlinks and never overwrites a skill already in the
library, so you can edit your copy and import again. Skills of Claude Code
plugins are left out: they depend on Claude Code's own tools.

## Middlewares

Listed in `.mimi/config.json` or the agent (`"middlewares": [...]`, in order;
default `["approvals", "trim-results"]`). Each one is a Pi extension on its hooks.

| Name | Point | Config |
|---|---|---|
| `approvals` | `tool_call` | `tools`: name patterns (`bash`, `mcp__reaper__cut_*`); `mcpDestructive` (default true): servers' `destructiveHint`; `timeoutSec` (default 300). Asks in the TUI; from the dashboard or API the call waits for Aprobar/Denegar (denied at the timeout); in `-p` it is blocked. |
| `trim-results` | `tool_result` | `maxChars` (default 12000): keeps head and tail of huge results |
| `redact` | always, last | masks every key handed to Pi in tool results, messages, model context and history |

Your own: `~/.mimi/middlewares/<name>.ts` with
`export default ({ z }) => ({ name, config: z.object({...}), create: (config) => (pi) => { pi.on(...) } })`.

## MCP

Servers come from `~/.pi/agent/mcp.json` and the trusted folder's
`.pi/mcp.json`. A server without `exposure` is `deferred`: its tools reach the
model through `tool_search` only when needed, which keeps a DAW's dozens of
schemas out of every request. Set `"exposure": "direct"` or `toolExposure` for
the tools you use all the time.

## Routing

The first usable model of `model → fallback…` wins. A candidate is skipped when
its account is missing, paused, has no credential, does not know the model, is
local and not answering, or is not local while the workspace or agent is
`localOnly`, or is over its monthly limit. The run stores the choice and every
skip in `routingReason`.

The agent runs as a Pi virtual model, `mimi/<agent>`, so the chain is walked
again for every request, not only when the session opens. When a request fails
with a rate limit, a server error or a dropped connection, Pi retries it, and
the retry goes to the next model of the chain. The account that failed is set
aside for five minutes, for every session and process (`~/.mimi/cooldown.json`:
a new chat, the CLI or the API do not hit the same 429 again), and then tried
again; `mimi account check` shows it. The switch is noted in `routingReason`
(`claude: límite de peticiones de la cuenta (429); en pausa hasta las 02:15 →
ollama/llama3.1`) and shown in the TUI. A `pi-login` account uses the same login
and limits as `pi` itself: what you use in `pi` counts against them too.
With a single model, or nothing else left, the retry stays on the same model
with Pi's backoff (`retry` in Pi's settings). Choosing a model by hand with
`/model` turns this off for the session.

A model that does not answer is a failure too. When the chain has a cloud
model, a request that has not started answering after `modelTimeoutSec`
(`.mimi/config.json`, default 120) fails without the SDK's own retries, so
the retry goes to the next model (`nvidia: no respondió a tiempo; en pausa
hasta las 11:29 → ollama/llama3.1`) instead of waiting on Pi's five minutes
per attempt. `0` keeps Pi's default; chains of only local models keep it
always, since a CPU model can take long to start.

## Spend, limits and budgets

Every model response records its tokens and cost (from Pi's catalog, or the
`cost` of an account's own models) under the account that answered. An
account can have monthly limits:

```json
"nvidia-u": { "provider": "nvidia", "auth": "secret:nvidia-u", "limits": { "monthlyUsd": 20, "monthlyTokens": 5000000 } }
```

Over a limit, routing skips the account. Every request is routed again, so a
long session switches to the next model of the chain mid-run and notes it in
`routingReason`; with nothing left, the turn stops. A workspace can
have a monthly budget (`mimi budget --usd 5 --tokens 2000000`, `--clear`, or the
dashboard's Gasto screen); it is kept in `mimi.db`, not in `.mimi/`, because the
agent can write the project folder. An exhausted budget refuses new sessions
(`budget_exceeded`) and stops the current turn. `mimi usage [--month 2026-11]`
and the dashboard show spend against limits and budgets.

`localOnly` can be dropped only by the user: after a `localOnly` run, the next
run without it needs `--confirm-local-only-off` (CLI) or `confirmLocalOnlyOff`
(API), because the agent can write to `.mimi/`.

## Documents (RAG)

A folder with `.mimi/rag.json` gives the agent a `search` tool that answers
with file and page, so it can work over many PDFs without pasting them into the
prompt:

```json
{
  "sources": ["refs/**/*.pdf", "notas/**/*.md", "!refs/borradores/**"],
  "extract": { ".docx": "docx-a-texto" },
  "chunk": { "strategy": "page", "maxTokens": 800, "overlap": 100 },
  "embed": { "account": "nvidia", "model": "nvidia/nemotron-3.5-embed-1b", "inputType": true },
  "retrieve": { "mode": "hybrid", "topK": 8 }
}
```

`mimi index` extracts (text files as they are, PDFs with `pdftotext`, or a
skill whose script prints the text), chunks (`markdown-headings`, `page` or
`fixed`) and stores everything in `.mimi/cache/rag.db`. Only changed files are
processed again; changing `chunk` or `extract` rebuilds the index, and changing
the embedding model re-embeds without extracting. `--full` starts over.

`retrieve.mode` is `grep` (full-text search ranked with BM25; no model, no
cost), `vector` or `hybrid` (both lists fused by rank); the last two need
`embed`, which calls the account's OpenAI-compatible `/embeddings`, counts
towards its spend and limits, and is refused for a remote account when the
folder is `localOnly` (search then falls back to `grep` and says so). Switching
modes is an edit of `rag.json` plus `mimi index`.

`"autoIndex": true` reindexes before a run when a source was added, removed or
modified (checked by date, without reading the files). `"inject": "context"`
also searches with each prompt and adds the passages before the run starts,
so the agent sees them without calling `search`. Without either, run
`mimi index` (or Indexar in the dashboard) after adding documents.

## Trust

A folder with project resources (`.pi/mcp.json`, settings, skills) is asked
about once and remembered in Pi's own `~/.pi/agent/trust.json`, shared with
`pi`. Without a terminal nothing is asked or saved: the folder stays untrusted.
Your personal Pi extensions and global skills never load in mimi; library
skills load only in the folders that enable them.

## Dashboard and API

```bash
mimi dashboard [--port 7777]            # registers this folder and opens the browser on it
# or, the API alone:
MIMI_PASSPHRASE=… bun run --cwd apps/api start
# mimi dashboard: http://127.0.0.1:7777/#token=…
```

`mimi dashboard` starts the API on the first free port from 7777 with a new
token and opens `#token=…&ws=…`; Ctrl+C stops both.

`mimi` in a terminal (the TUI, not `-p`) does the same in the background
before the session opens, unless `--no-dashboard`. Every terminal shares one
dashboard: the one running is recorded in `~/.mimi/dashboard.json` (0600, it
holds the token) and reused, and only the browser opens on the new folder. It
outlives the TUI, since another terminal may be using it; `mimi dashboard stop`
ends it. Its output goes to `~/.mimi/dashboard.log`. The vault starts locked at
each start: unlock it in Empezar, Secretos, or in the chat when a message needs
a `secret:` account (the message is sent again). With `bun run`, the token is
new at each start unless you set `MIMI_API_TOKEN`; the browser keeps it. The
API listens on `127.0.0.1` (`MIMI_API_HOST`, `PORT`) and every route needs the
token.

The dashboard has a chat (where held tool calls wait for Aprobar/Denegar), the
run history, the month's spend per account and workspace against their limits
and budgets, the folder's documents (index and search), and an editor for every configuration file. It edits agents (model and fallback from a list of your
accounts' models, and a preview of what mimi adds to the prompt),
`.mimi/config.json`, `AGENTS.md`, `.mimi/notes.md` (promote a selection to
`AGENTS.md`), `.pi/mcp.json`, skills and proposals, accounts (pause, credential
state) and secrets (write and rotate, never read). It saves the same files the
CLI reads, validated with the same schemas; a file changed elsewhere since you
opened it is not overwritten, and the previous content is kept as a version you
can restore. Changes apply from the next session.

A workspace must have been opened once with `mimi` or `mimi dashboard`. `GET /docs` serves Swagger
UI; see `docs/api.md`.

## Sandboxed lab work

```bash
docker build -t mi-lab-tools:latest .   # or: matchlock build -t mi-lab-tools:latest .
matchlock diagnose
bun run --cwd apps/api sandbox:smoke
```

Only against systems you own or are authorized to test; read
`docs/pentest-lab.md`. A sandboxed run requires `targetScope`, every allowed
host must be inside it, and chained runs can only narrow their parent's scope.

## Checks

```bash
bun test
(cd packages/core && ../../node_modules/.bin/tsc --noEmit -p .)
(cd apps/cli && ../../node_modules/.bin/tsc --noEmit -p .)
(cd apps/api && ../../node_modules/.bin/tsc --noEmit -p .)
```
