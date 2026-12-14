# Mimi

Mimi is an agent harness you open in any folder, like `pi` or `claude`. Each
folder is a workspace with its own agents, models and MCP servers, kept in
files. Pi (`@earendil-works/pi-coding-agent`) runs the agents; mimi adds
accounts and encrypted credentials, routing with fallback, `localOnly`, and a
shared run history for the CLI and the API.

Cost principle: **manual (0 tokens) → script (0 tokens) → agent (tokens)**.

## Layout

```text
apps/
  cli/        # mimi: TUI, -p, account, secret, migrate
  api/        # Hono API over the same core (localhost, optional token)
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

`bin/mimi` starts Bun from mimi's own folder and passes the workspace as
`--cwd`, so a workspace's `.env` is never loaded into mimi's process.

## First steps

```bash
mimi secret init                       # post-quantum age identity, protected by a passphrase
mimi account add nvidia --provider nvidia --auth secret:nvidia
mimi secret set nvidia                 # value is read hidden (or from a pipe); there is no `get`
mimi account add claude --provider anthropic --auth pi-login   # uses `pi auth login anthropic`
mimi account check --ping

cd ~/tesis && mimi                     # Pi's TUI, agent `default`
mimi --agent dev -p "Resume el README"  # one answer and exit
mimi runs                              # this folder's history
```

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
├── sessions/              # Pi session files of the CLI
└── mimi.db                # history (runs, messages, tool calls, usage, secret access)

<workspace>/
├── AGENTS.md              # your instructions; Pi loads them
├── .pi/mcp.json           # MCP servers (loaded only if you trust the folder)
└── .mimi/
    ├── config.json        # { "agent": "dev", "localOnly": true, "accounts": { "nvidia": "nvidia-u" } }
    ├── agents/<name>.md   # replaces the global agent of the same name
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

An agent (`agents/<name>.md`):

```markdown
---
model: nvidia-u/minimaxai/minimax-m3.1-flash
fallback: [ollama/llama3.1, claude/claude-sonnet-5-5]
tools: [read, grep, bash]     # omitted: Pi's defaults
mcp: [reaper]                 # omitted: every server of mcp.json
localOnly: false
---
Prompt, appended to Pi's system prompt.
```

## Routing

The first usable model of `model → fallback…` wins. A candidate is skipped when
its account is missing, paused, has no credential, does not know the model, is
local and not answering, or is not local while the workspace or agent is
`localOnly`. The run stores the choice and every skip in `routingReason`. Cloud
errors during a run (429, outages) do not fail over yet.

`localOnly` can be dropped only by the user: after a `localOnly` run, the next
run without it needs `--confirm-local-only-off` (CLI) or `confirmLocalOnlyOff`
(API), because the agent can write to `.mimi/`.

## Trust

A folder with project resources (`.pi/mcp.json`, settings, skills) is asked
about once and remembered in Pi's own `~/.pi/agent/trust.json`, shared with
`pi`. Without a terminal nothing is asked or saved: the folder stays untrusted.
Your personal Pi extensions and global skills never load in mimi.

## API

```bash
MIMI_PASSPHRASE=… MIMI_API_TOKEN=… bun run --cwd apps/api start
```

Listens on `127.0.0.1:7777` (`MIMI_API_HOST`, `PORT`). `GET /docs` serves
Swagger UI. A workspace must have been opened once with `mimi`. See
`docs/api.md`.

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
