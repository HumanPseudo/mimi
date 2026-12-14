# API reference

Base URL: `http://localhost:7777` by default. All bodies are JSON.

## `GET /`

Health check.

```text
Mimi Harness Running
```

## `GET /agents/tree`

Read-only role → agent hierarchy with effective config, model policies, and
tools. Secret references are never returned.

```json
{
  "ok": true,
  "count": { "roles": 5, "agents": 5 },
  "tree": [
    {
      "role": { "id": "role_sec", "name": "Security" },
      "agents": [
        {
          "id": "agent_sec",
          "name": "Security Agent",
          "status": "active",
          "effective": { "systemPrompt": "...", "memoryScope": "security", "tokenBudget": 120000 },
          "overrides": { "systemPrompt": null, "memoryScope": null, "tokenBudget": null },
          "modelRouting": [
            {
              "taskScope": "nist_planning",
              "priority": 1,
              "mode": "primary",
              "account": { "id": "acct_openai_api", "name": "OpenAI API" },
              "provider": { "id": "prov_openai", "kind": "cloud" },
              "model": { "key": "gpt-4.1-mini", "supportsTools": true }
            }
          ],
          "tools": [{ "name": "bash", "enabled": true, "approvalMode": "never", "source": "role" }],
          "toolSource": "role"
        }
      ]
    }
  ]
}
```

## `POST /test-session`

Runs a one-off Pi session for a role. No `runs` row is created. Useful for
checking provider credentials and tool availability.

Request:

```json
{ "roleId": "role_sec", "input": "List the files in the current directory." }
```

`roleId` defaults to the first role by name; `input` defaults to the same file
listing prompt. Response:

```json
{ "ok": true, "roleId": "role_sec", "allowedTools": ["bash", "grep", "nmap", "read"], "result": "..." }
```

## `GET /runs`

Returns the 50 most recent runs, newest first. `?project=<name>` filters by project.

```json
{ "ok": true, "runs": [{ "id": "run_...", "status": "done", "routingReason": "..." }] }
```

## `GET /runs/:id`

Returns one run with its full evidence.

```json
{
  "ok": true,
  "run": {
    "id": "run_...",
    "agentId": "agent_sec",
    "roleId": "role_sec",
    "status": "done",
    "input": "...",
    "output": "...",
    "routingReason": "matched taskScope=nist_execution priority=1",
    "targetScope": "192.168.56.0/24 (local lab)",
    "parentRunId": "run_...",
    "metaJson": "{\"taskScope\":\"nist_execution\",\"sandbox\":{\"vmId\":\"vm-...\",\"allowHosts\":[\"192.168.56.10\"]}}"
  },
  "messages": [{ "seq": 1, "role": "user", "content": "..." }],
  "toolCalls": [{ "toolName": "bash", "argsJson": "{\"command\":\"nmap ...\"}", "status": "ok" }],
  "usageEvents": [{ "billingUnit": "local_compute", "status": "ok" }],
  "state": { "phase": "done", "checkpointJson": "{\"stage\":\"done\"}" }
}
```

`404 run_not_found` when the id does not exist.

## `GET /runs/:id/chain`

Walks up to the root run, collects all descendants (star or chain topology), and
orders them `nist_planning` → `nist_execution` → `nist_review` → other scopes,
then by `startedAt`. Every run includes `taskScope` and `toolCalls`.

```json
{
  "ok": true,
  "rootRunId": "run_planner",
  "requestedRunId": "run_reviewer",
  "count": 3,
  "runs": [
    {
      "id": "run_planner",
      "taskScope": "nist_planning",
      "parentRunId": null,
      "routingReason": "matched taskScope=nist_planning priority=1",
      "toolCalls": []
    },
    {
      "id": "run_executor",
      "taskScope": "nist_execution",
      "parentRunId": "run_planner",
      "toolCalls": [{ "toolName": "bash", "status": "ok" }]
    },
    {
      "id": "run_reviewer",
      "taskScope": "nist_review",
      "parentRunId": "run_executor",
      "toolCalls": []
    }
  ]
}
```

`404 run_not_found` when the requested id does not exist.

## `POST /runs`

Creates and executes a run synchronously. The run row is written before model
execution, so failures are still auditable.

### Request

```json
{
  "agentId": "agent_sec",
  "input": "Run a service scan against 192.168.56.10.",
  "taskScope": "nist_execution",
  "targetScope": "192.168.56.0/24 (local lab)",
  "parentRunId": "run_optional_parent",
  "title": "service discovery",
  "sandbox": {
    "image": "mi-lab-tools:latest",
    "allowHosts": ["192.168.56.10"],
    "allowPrivateIps": true,
    "cpus": 2,
    "memoryMb": 1024,
    "workingDir": "/workspace",
    "timeoutSeconds": 900,
    "dnsServers": ["1.1.1.1"]
  }
}
```

| Field | Required | Notes |
| --- | --- | --- |
| `project` | no | Folder under `MIMI_PROJECTS_ROOT`; sets the working directory and loads its `AGENTS.md` and `.mimi/config.json` |
| `agentId` | yes, unless the project config sets it | Must exist and be `active` |
| `input` | yes | Trimmed, max 20,000 characters |
| `taskScope` | no | Defaults to the project's `defaultTaskScope`, then `default`; drives model routing |
| `targetScope` | with `sandbox` | String or string array; stored on the run |
| `parentRunId` | no | Must reference an existing run. The child inherits the parent's `project`; a different one is rejected |
| `confirmLocalOnlyOff` | no | Required when the project's last run was `localOnly` and its config no longer is |
| `sandbox` | no | `null`/`false` disables the microVM |
| `sandbox.image` | no | Defaults to `MIMI_SANDBOX_IMAGE` or `mi-lab-tools:latest` |
| `sandbox.allowHosts` | yes, with `sandbox` | Non-empty; wildcards restricted |
| `sandbox.cpus` / `memoryMb` | no | Defaults 2 / 1024 MB |
| `sandbox.timeoutSeconds` | no | Default 900 seconds |

### Success

`201` with the stored run and the selected policy:

```json
{
  "ok": true,
  "run": { "id": "run_...", "status": "done", "output": "..." },
  "selected": {
    "taskScope": "nist_execution",
    "priority": 1,
    "mode": "primary",
    "providerName": "Ollama",
    "modelKey": "llama3.1-abliterated",
    "routingReason": "matched taskScope=nist_execution priority=1"
  }
}
```

### Errors

| Status | Error | Cause |
| --- | --- | --- |
| 400 | `agentId_required` | Missing or empty `agentId` (and no project default) |
| 400 | `project_invalid` | Name is not a single folder name (no `/`, no leading `.`) |
| 400 | `project_config_invalid` | `.mimi/config.json` is not valid JSON or has wrong types |
| 400 | `projects_root_not_configured` | `MIMI_PROJECTS_ROOT` is unset |
| 400 | `sandbox_with_project_unsupported` | `sandbox` and `project` together |
| 404 | `project_not_found` | No such folder under the root |
| 409 | `project_local_only_no_local_model` | `localOnly` project and the agent has no local route |
| 409 | `project_local_only_downgrade` | Config dropped `localOnly` after a `localOnly` run; resend with `confirmLocalOnlyOff: true` |
| 400 | `parent_project_mismatch` | `project` differs from the parent run's project |
| 500 | `project_unreadable` | The project folder exists but cannot be read (detail is logged server-side) |
| 400 | `input_required` | Missing or empty `input` |
| 413 | `input_too_large` | More than 20,000 characters |
| 400 | `target_scope_required` | `sandbox` supplied without `targetScope` |
| 400 | `sandbox_allow_hosts_required` | Missing or empty `allowHosts` |
| 400 | `sandbox_allow_host_forbidden` | Global wildcard such as `*` |
| 400 | `sandbox_allow_host_too_broad` | Pattern such as `10.*` or `192.168.*` |
| 400 | `sandbox_allow_host_invalid` | URLs, ports, whitespace, or bad syntax |
| 400 | `sandbox_allow_host_out_of_scope:<host>` | Host not named in `targetScope` |
| 400 | `sandbox_private_targets_require_allow_private_ips` | Private target with private IPs disabled |
| 400 | `sandbox_requires_bash_tool` | Agent has no enabled `bash` tool |
| 404 | `parent_run_not_found` | Unknown `parentRunId` |
| 404 | `agent_not_found` | Unknown `agentId` |
| 409 | `agent_not_active` | Agent is paused or archived |
| 500 | `run_failed` | Model or sandbox failed; body includes `runId` and safe `message` |

`provider_auth_not_configured` means the selected account's `env:` reference is
unset. Inspect `runs.error` on the returned `runId` for the full cause.
