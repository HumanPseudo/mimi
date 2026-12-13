# Architecture

Mimi is a single-user agent harness. It resolves an agent's role, tools, and
model routing from SQLite, runs the agent through Pi, and records every run as
auditable evidence. Security work adds one more boundary: the executor can run
inside a Matchlock microVM with an explicit network allow-list.

## Components

| Layer | Location | Responsibility |
| --- | --- | --- |
| API | `apps/api/src` | Hono routes, request validation, run persistence, chain traversal |
| Database | `apps/api/src/db` + `apps/api/drizzle` | Drizzle schema over SQLite; migrations and seed data |
| Agent runtime | `packages/pi-adapter` | Builds a Pi session from role config and routes prompts |
| Sandbox | `packages/pi-adapter/sandbox.ts` | Matchlock microVM lifecycle, allow-list enforcement, bash operations |
| Lab image | `Dockerfile` | Kali rolling image with nmap, nikto, gobuster, sqlmap, dirb, whatweb |

```mermaid
flowchart LR
    Client[API client] -->|POST /runs| API[Hono API]
    API --> DB[(SQLite)]
    API --> Resolve[resolveAgent<br/>role + tools + policies]
    Resolve --> DB
    Resolve --> Pick[pickModelPolicy<br/>taskScope]
    Pick --> Session[Pi session]
    Session -->|sandbox config| Matchlock[Matchlock microVM]
    Session -->|prompt| Model[Cloud or local model]
    Model -->|bash tool call| Matchlock
    Matchlock -->|allow-listed TCP only| Lab[Authorized lab targets]
    Session -->|messages / tool calls| API
    API --> DB
```

## Request flow

1. `POST /runs` validates `agentId`, `input`, `taskScope`, optional
   `targetScope`, optional `parentRunId`, and optional `sandbox`.
2. `resolveAgent` loads the agent, role defaults/overrides, effective tools, and
   enabled model policies. Agent tool rows replace role tool rows when present.
3. `pickModelPolicy` selects the highest-priority policy for the requested
   `taskScope`, falling back to `default`, then to the first enabled policy.
4. A `runs` row and `run_state` row are written before model execution, so
   failed runs remain visible. The user input is stored as message `seq = 1`.
5. When `sandbox` is supplied, `targetScope` is mandatory and every
   `allowHosts` entry must appear inside it. The adapter starts the microVM and
   replaces the host `bash` tool with a guest-only `bash` tool. Host
   `read`/`grep`/`edit` are disabled for that session.
6. Pi runs the prompt. Session messages, tool calls, and their results are
   persisted to `messages` and `tool_calls`.
7. The run and `run_state` move to `done` or `failed`. A usage event is written
   on both paths. The sandbox is always closed and removed in `finally`.

## Execution boundaries

- **Host tools**: normal runs use Pi's built-in tools against the host working
  directory.
- **Sandboxed runs**: only the custom `bash` tool is exposed. Commands execute
  in the guest at `/workspace`; stdout and stderr stream back to the harness.
- **Network**: Matchlock intercepts TCP. The adapter requires a non-empty
  allow-list, rejects global wildcards (`*`, `*.*`), and refuses private
  targets unless private-IP access is enabled. The seed lab examples use
  scoped patterns such as `192.168.56.*`.
- **Model traffic**: planning and review can use a large cloud model; execution
  uses the local abliterated model so lab commands and results stay local.

## Run chains

`runs.parent_run_id` links a run to the run that produced it. The usual NIST
SP 800-115 topology is a chain:

```text
planner (nist_planning)
└── executor (nist_execution, sandboxed)
    └── reviewer (nist_review)
```

`GET /runs/:id/chain` walks up to the root, collects descendants breadth-first,
and orders them as `nist_planning`, `nist_execution`, `nist_review`, then other
scopes. Each returned run includes its `taskScope`, `routingReason`, and
`toolCalls`. Star topologies (multiple children of one planner) are supported
by the same traversal.

## Deliberate non-goals

The harness does not embed HexStrike or a remote exploitation framework, does
not provide a browser terminal or SSH console, and does not accept work against
systems outside the declared authorized scope. See
`docs/adr/001-no-hexstrike.md`.
