# API reference

Base URL: `http://127.0.0.1:7777`. All bodies are JSON. Every route except the
dashboard's static files (`/`, `/app.js`, `/style.css`), `/docs` and
`/openapi.json` needs `Authorization: Bearer <token>` (401 `unauthorized`
otherwise). The token is `MIMI_API_TOKEN`; without it the API makes a new one at
each start and prints the dashboard link with it (`…/#token=…`). Either way the
token leaves the environment, so the agent's `bash` cannot call the API.

The API shares `~/.mimi` and `~/.mimi/mimi.db` with the CLI. Start it with
`MIMI_PASSPHRASE` when agents use `secret:` accounts; the passphrase and the
`env:` keys leave the environment at startup.

## `GET /workspaces`

Workspaces registered by `mimi`, most recently opened first.

## `GET /agents?workspace=<id|path>`

Agents of the workspace (`.mimi/agents/`) and global ones (`~/.mimi/agents/`),
without their prompt text (`promptChars` instead). 404 `workspace_not_registered`.

## `GET /runs[?workspace=<id|path>]`

The 50 most recent runs. Each run has `source` (`cli` | `api`), `agent`,
`account`, `model`, `routingReason`, `localOnly`, `status`, `input`, `output`,
`parentRunId`, `targetScope` and `metaJson` (routing skips, trust, sandbox).

## `GET /runs/:id`

The run with `messages` (one per finished message, in order), `toolCalls` and
`usageEvents` (tokens and cost per model response, by account). `resumable` is
true when the run is not live and its saved Pi session can continue.

## `GET /runs/:id/chain`

The root of the run's chain and every descendant, oldest first, each with its
`toolCalls`.

## `POST /runs`

Opens a session with the agent and sends the first message. By default it
answers 202 `{ runId, routingReason }` as soon as the session is open; the turn
continues in the background. Follow it with `GET /runs/:id/events`, send more
messages with `POST /runs/:id/messages`. With `"wait": true` it answers when the
turn ends (201, or 502 if the model failed) and closes the session: use it from
scripts and chains.

```json
{
  "wait": false,
  "workspace": "/home/me/tesis",
  "agent": "dev",
  "input": "Resume el README.",
  "title": "optional",
  "parentRunId": "run_…",
  "targetScope": "192.168.56.0/24",
  "confirmLocalOnlyOff": false,
  "sandbox": { "image": "mi-lab-tools:latest", "allowHosts": ["192.168.56.10"] }
}
```

- `workspace`: id or path; optional with `parentRunId` (the child stays in the
  parent's workspace).
- `agent`: defaults to the workspace's `agent`, then `default`.
- A child inherits `targetScope` when it omits it, and may only narrow it. When
  the parent had a sandbox, the child's `allowHosts` must be among the parent's.
- `sandbox` requires `targetScope`; every allowed host must be inside it.

| Status | `error` |
|---|---|
| 202 | started (`runId`, `routingReason`) |
| 201 | with `wait`: run finished (`ok: true`, `run`, `routingReason`) |
| 400 | `input_required`, `workspace_required`, `parent_workspace_mismatch`, `target_scope_required`, `target_scope_outside_parent:<t>`, `allow_host_outside_parent:<h>`, `sandbox_invalid`, `sandbox_allow_host_out_of_scope:<h>`, `config_invalid` |
| 404 | `workspace_not_registered`, `parent_run_not_found`, `agent_not_found` |
| 409 | `no_model_available`, `no_local_model_available`, `agent_without_model`, `local_only_downgrade`, `vault_locked`, `budget_exceeded`; `detail` lists each skipped model and why (accounts over their limit included), or the budget |
| 413 | `input_too_large` |
| 502 | with `wait`: the model answered with an error; the run is stored as `failed` |

## Live runs: chat, scripts and indexing

A chat started by `POST /runs` stays open in the API process for more messages,
and closes after 30 minutes without any (`MIMI_CHAT_IDLE_MS`). Each turn sets
the run's `status`: `running`, then `done`, `failed` or `cancelled`; another
message makes it `running` again. Stopping the API marks what is running as
`cancelled`. `GET /runs/:id` includes `live: { kind, busy }` while it is open;
`kind` is `chat`, `skill` or `index`.

A chat's Pi session is saved in `~/.mimi/sessions/`, so a closed chat (idle, or
the API restarted) continues in the same run with the whole conversation. Runs
that are still `running`, use a sandbox, or never got a saved session cannot.

- `POST /runs/:id/messages` `{ "input": "…", "confirmLocalOnlyOff"?: true }`:
  202, reopening a closed chat first; 409 `run_busy` during a turn, 409
  `run_not_resumable` when it cannot continue, and the errors of `POST /runs`.
- `POST /runs/:id/resume` `{ "confirmLocalOnlyOff"?: true }`: reopens a closed
  chat without a message, so a client can follow `events` before sending.
- `POST /runs/:id/cancel`: stops the current turn (the chat stays open) or kills
  a skill's script and everything it started.
- `DELETE /runs/:id/live`: closes the chat now.
- `GET /runs/:id/events`: server-sent events, each `data:` a JSON object:
  `status` (`status`, `busy`, `error`; the first one also has `log`, a skill's
  output so far), `thinking`, `text` (the assistant's text so far), `message`
  (`role`, `text`, `toolName`), `tool_start` (`name`, `args`), `tool_end`,
  `approval` (`id`, `toolName`, `args`, `reason`: a tool call waits for
  `POST /approvals/:id`), `output` (skills) and `closed`. Everything is redacted like the history. For
  a run that is not live: one `status` event, then the stream ends.

A turn stopped by a limit ends `failed` with the reason in `error`: the
workspace budget ran out, or every account of the chain is over its limit.
When only the current account is over, or a request fails with a rate limit,
a server error or a dropped connection, the turn continues on the next model of
the chain and `routingReason` notes the switch; `account` and `model` name the
model that answered last. A provider error that ends the turn is in `error`.

## Approvals

Tool calls that the `approvals` middleware holds (listed tools, destructive MCP
tools) wait in a session opened by the API until someone decides, or until
`timeoutSec` (default 300), which denies them. Cancelling the run or stopping the
API also denies them.

- `GET /approvals[?status=pending|approved|denied|expired][&runId=]`: the 100
  most recent, newest first. `GET /runs/:id` includes the run's `approvals`.
- `POST /approvals/:id` `{ "approve": true }`: 409 `approval_not_pending` when
  it was already decided or expired.

## Spend and budgets

- `GET /usage[?month=2026-12]`: the month's spend (`costUsd`, `tokens`,
  `requests`, `errors`) per account with its `limits`, and per workspace with
  its `budget`. Tokens are input plus output.
- `PUT /workspaces/:id/budget` `{ "monthlyUsd": 5, "monthlyTokens": null }`:
  empty or null means no limit; both empty removes the budget.

## Documents (RAG)

- `GET /rag?workspace=` → `{ configured, status }`; `status` has `indexed`,
  `files`, `failed` (path and error), `chunks`, `embedded`, `embed` and
  `indexedAt`.
- `POST /rag/index` `{ workspace, full? }`: 202 `{ runId }`, a live run of kind
  `index` whose `output` events are the progress; 409 `rag_not_configured`.
- `GET /rag/search?workspace=&q=&mode=&topK=` → `{ mode, note, hits }`, each hit
  with `path`, `page`, `heading`, `text`, `score` and `citation`. `mode` defaults
  to `rag.json`'s; `note` explains a fallback to `grep`. 409 `rag_not_indexed`.

`rag.json` itself is edited as the file kind `rag`.

## Chains

`GET /chains?workspace=` lists the chains of the folder and the global ones,
with `shape` (`planner → preparer → executor`) and `missing` agents; files that
do not parse go in `invalid` (`name`, `scope`, `error`) instead of failing the list.

`POST /chains/:name/runs` `{ workspace, input, wait?, confirmLocalOnlyOff?, pauses?: "ask" | "all" | "skip" }`
runs a chain. Without `wait`: `202 { rootRunId }` once the first step's run
exists; follow it with `GET /runs/:id/chain`. When the chain ends, that root
run's `metaJson.chainEnd` holds `{ status, error, steps, at }` (`steps` reached;
a redone step counts once). A step after the first that cannot open (no account
left) ends the chain as `failed`, with the reason. With `wait`: `201` (or `502`)
`{ status, error, output, rootRunId, steps: [{ agent, runId, route, status, error, checks, outputChars }] }`.
Approvals of its steps wait in Approvals.

A step with `pause` waits for a decision (an hour, then the chain is cancelled):
`GET /chains/pauses[?workspace=]` (404 for a workspace that is not registered) lists them (`runId`, `chain`, `step`/`total`,
`agent`, `nextAgent`, `output`, `checks`), and `POST /chains/pauses/:runId`
`{ action: "continue" | "cancel" | "edit", output? | "redo", feedback? }` decides.

Errors: `chain_not_found` (404),
`chain_invalid`, `agent_not_found` with the missing agents (422). A chain with a
`sandbox` step fails with `lab_required` here: it runs from the lab.

## Lab

`GET /lab?workspace=`: `lab` (the `lab` of `.mimi/config.json`, or null),
`problems` (why it cannot launch, in words), `share` (`files`, `bytes`, `left`
out as sensitive or personal, `truncated`), `chain` (`shape`, `missing`,
`sandboxed` agents) or `chainError`, `environment` (`matchlock` path, `kvm`,
`image` found, or null when it could not be checked), `lastLaunch` (`runId`,
`at`, `targetScope`, `allowHosts`) and `changedSinceLastLaunch`.

`POST /lab/chain` `{ workspace }`: writes `.mimi/chains/lab.md` (201; 409
`chain_exists`).

`POST /lab/runs` `{ workspace, input, pauses?, confirmLocalOnlyOff? }`: runs the
`lab` chain with the declared scope on every step and the microVM on its
`sandbox` steps; `202 { rootRunId }`, then as `POST /chains/:name/runs`. The
root run's `metaJson.labLaunch` keeps the scope and hosts it used; a sandboxed
run's `metaJson.evidence` lists the files that came back (`dir`, `files`).
Errors: `lab_invalid` with `detail` (422), `chain_not_found` (404),
`agent_not_found` (422).

## Configuration files

The dashboard edits the same files as the CLI and your editor. A file is named
by `kind` plus, depending on the kind, `workspace`, `scope` and `name`:

| `kind` | File |
|---|---|
| `accounts` | `~/.mimi/accounts.json` |
| `agent` | `~/.mimi/agents/<name>.md` (`scope=global`) or `.mimi/agents/<name>.md` |
| `chain` | `~/.mimi/chains/<name>.md` (`scope=global`) or `.mimi/chains/<name>.md` |
| `workspace-config` | `.mimi/config.json` |
| `agents-md` | `AGENTS.md` |
| `notes` | `.mimi/notes.md` |
| `mcp` | `.pi/mcp.json` |
| `skill` | `.pi/skills/<name>/SKILL.md`, or `~/.mimi/steps/<name>/SKILL.md` (`scope=global`) |
| `rag` | `.mimi/rag.json` |

- `GET /files?kind=…` → `{ exists, content, hash }` (`hash` is null when the
  file does not exist).
- `PUT /files` `{ kind, …, content, hash }`: `hash` is the one you read (null
  to create). 409 `config_conflict` (with the current `hash`) when the file
  changed since; 422 `config_invalid` with `detail` when the content fails the
  file's schema: the zod schemas of `packages/shared`, the middleware list, or
  Pi's own `mcp.json` checks. The previous content becomes a version in
  `.mimi/.history/` (workspace files) or `~/.mimi/.history/`; 20 are kept.
- `DELETE /files` `{ kind: "agent", …, hash }`: the agent becomes a version.
- `GET /files/versions?kind=…` and `GET /files/version?kind=…&id=…`: to undo,
  read a version and save it with `PUT`.

Changes apply from the next session.

## `GET /agents/:name/preview?workspace=`

Model, fallback, effective `localOnly`, middlewares, and the text mimi appends
to Pi's system prompt (the agent's prompt and the notes instruction).

## `PUT /agents/:name/model`

`{ scope: "global" | "workspace", workspace?, model, fallback? }` sets the
agent's chain (`account/model` refs) and keeps its prompt and other fields;
creates the agent if it does not exist. 400 `config_invalid` with `detail` for a
bad ref.

## `GET /models`

`models`: every `account/model` your accounts can use (`ref`, `account`, `id`,
`name`, `paused`): an account's own list when it has an endpoint, else Pi's
catalog for its provider. `providers`: Pi's built-in providers with their
number of models, for a new account.

## `GET /accounts`, `POST /accounts`

`GET`: each account with `provider`, `auth`, `baseUrl`, `paused`, `local`, and
`problem`: why its credential is unavailable, or null. Never a key.

`POST` `{ name, provider, baseUrl?, models?, key?, auth? }` adds one. With `key`,
the key is stored as the secret `name` and the account uses `secret:<name>`
(409 `identity_missing` without an identity); without it, `auth` (default
`none`). 409 `account_exists`, 422 with the schema error.

## Secrets and the vault

`GET /secrets` → `{ initialized, unlocked, names }`. `PUT /secrets/:name`
`{ value }` writes or rotates one (409 `identity_missing` before an identity
exists). `DELETE /secrets/:name`. There is no route that returns a value.

`POST /vault/init` `{ passphrase }` creates the identity (422
`passphrase_too_short` under 8 characters, 409 `identity_exists`) and leaves it
unlocked. `POST /vault/unlock` `{ passphrase }` unlocks it for this API process
(422 `passphrase_invalid`). While it is locked, `secret:` accounts are skipped
when routing, with "almacén de secretos bloqueado" in the skip reasons of the
409 `no_model_available`.

## Folder context

- `GET /context?workspace=` → `inventory` (the summary the agent gets: state,
  suggested template, files, git, manifests, inherited context, `doNotOpen`),
  `check` of the context file Pi loads (`ok`, `problems`, `notes`,
  `citations`; null without one) and `proposal` (null when none is pending).
- `/init` runs as a chat: `POST /runs` with `input: "/init [lab|dev|audio]"`.
  With no one to ask, it waits for the draft and leaves a proposal.
- `POST /context/approve` or `/reject` `{ workspace }`: approve writes the text
  (create, or append to the file Pi loads) and the template files that do not
  exist, and returns `written`; 404 `context_proposal_not_found`, 409 when a
  create proposal finds the file already there.

## Skills

- `GET /skills?workspace=` → `skills` (with `folder`, `run`, `scope`) and the
  agent's pending `proposals`. `scope` is `workspace` (`.pi/skills`), `steps`
  (`~/.mimi/steps`) or `library` (`~/.mimi/skills`, enabled in the folder's
  `.mimi/config.json` `skills`; not editable through `/config`).
- `POST /skills/:name/run` `{ workspace, args: [] }`: runs the script with no
  model, like `mimi run`; 202 `{ runId }`, output through the events.
- `POST /proposals/:name/approve` or `/reject` `{ workspace }`.
