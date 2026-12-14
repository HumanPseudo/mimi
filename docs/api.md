# API reference

Base URL: `http://127.0.0.1:7777`. All bodies are JSON. With `MIMI_API_TOKEN`
set, every route except `/`, `/docs` and `/openapi.json` needs
`Authorization: Bearer <token>` (401 `unauthorized` otherwise).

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
`usageEvents` (tokens and cost per model response, by account).

## `GET /runs/:id/chain`

The root of the run's chain and every descendant, oldest first, each with its
`toolCalls`.

## `POST /runs`

Runs an agent once, synchronously.

```json
{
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
| 201 | run finished (`ok: true`, `run`, `routingReason`) |
| 400 | `input_required`, `workspace_required`, `parent_workspace_mismatch`, `target_scope_required`, `target_scope_outside_parent:<t>`, `allow_host_outside_parent:<h>`, `sandbox_invalid`, `sandbox_allow_host_out_of_scope:<h>`, `config_invalid` |
| 404 | `workspace_not_registered`, `parent_run_not_found`, `agent_not_found` |
| 409 | `no_model_available`, `no_local_model_available`, `agent_without_model`, `local_only_downgrade`, `vault_locked`; `detail` lists each skipped model and why |
| 413 | `input_too_large` |
| 500 | `run_failed` (`runId`) |
| 502 | the model answered with an error; the run is stored as `failed` |
