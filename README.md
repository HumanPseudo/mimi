# Mimi

Mimi is a personal agent dashboard backend for managing role-based AI agents, model routing, and usage tracking.

It is built around a Bun + Hono API, Drizzle ORM with SQLite, and a Pi adapter for running tool-enabled agent sessions.

## What this repository provides

- **Role templates** (`roles`, `role_tools`): reusable defaults for prompts, memory scope, token budgets, and allowed tools.
- **Agents** (`agents`, `agent_tools`): role-scoped agents with per-agent overrides and approval settings.
- **Model routing** (`providers`, `provider_accounts`, `ai_models`, `agent_model_policies`): route work across local models and paid APIs by task scope and priority.
- **Run tracking** (`runs`, `messages`, `tool_calls`, `run_state`): store execution data, tool usage, resumable state, declared target scope, and parent/child run chains.
- **Sandboxed execution** (Matchlock microVM): run authorized lab commands in a disposable Kali image with a strict network allow-list.
- **Human-in-the-loop** (`approval_requests`): approval records for sensitive tool calls, routing changes, or budget overrides.
- **Usage and budgets** (`usage_events`, `budgets`): token/cost/request tracking and limits by scope.
- **RAG schema** (`knowledge_*`, `retrieval_*`): source/document/chunk/retrieval tables for context retrieval with provenance.
- **Fine-tuning capture schema** (`training_*`): timestamped sample, dataset, and export tables for improving small local models.

## Repository layout

```text
apps/
  api/                # Hono API + Drizzle schema/migrations/seed
packages/
  pi-adapter/         # Pi session adapter
  shared/             # Shared types/schemas
docs/
  api.md              # Endpoint reference and error codes
  architecture.md     # Components and request lifecycle
  harness-db-model.md # Database model reference
  routing.md          # Model routing and NIST scopes
  pentest-lab.md      # Authorized lab workflow and sandbox rules
  adr/                # Architecture decisions
Dockerfile            # Kali rolling lab image (nmap, nikto, gobuster, sqlmap, dirb, whatweb)
```

## Quick start

```bash
bun install
cp apps/api/.env.example apps/api/.env
bun run --cwd apps/api db:migrate
bun run --cwd apps/api db:seed
bun run dev:api
```

The API listens on `PORT` (default `7777`) and uses `DATABASE_URL` from `apps/api/.env` (default `./harness.db`, resolved relative to `apps/api/`).

### Database scripts (`apps/api`)

- `bun run db:migrate` — apply SQL migrations from `apps/api/drizzle` (safe to re-run).
- `bun run db:seed` — apply `apps/api/seed.sql` (idempotent inserts).
- `bun run db:reset` — **destructive/local only**: requires `CONFIRM_RESET=1`, refuses `:memory:` and paths outside `apps/api/`, then recreates the DB + migrate + seed.

Example reset:

```bash
CONFIRM_RESET=1 bun run --cwd apps/api db:reset
```

## API

- `GET /` — health text.
- `GET /docs` — Swagger UI; `GET /openapi.json` — the OpenAPI 3.1 spec (`apps/api/src/openapi.ts`).
- `GET /agents/tree` — role → agents hierarchy (read-only). Includes agent id/status/maxSteps, role config, effective config (agent override or role default), model routing (provider/account/model, task scope/priority/mode), and effective tools (agent overrides or inherited role tools). Secret refs (`auth_ref`) are never returned.
- `POST /test-session` — runs a test Pi session for a role (`{ "roleId"?: string }`).
- `GET /runs` — recent runs (`?project=<name>` to filter).
- `GET /runs/:id` — one run with messages, tool calls, usage, and state.
- `GET /runs/:id/chain` — planner → executor → reviewer chain from any member.
- `POST /runs` — create and execute a run, optionally inside a Matchlock sandbox.

See `docs/api.md` for request/response schemas and error codes.

Example:

```bash
curl http://localhost:7777/agents/tree
```

## Projects

Point the harness at any folder: set `MIMI_PROJECTS_ROOT`, put (or symlink) each
project under it, and pass `"project": "<folder>"` to `POST /runs`.

- The agent works with the project folder as its working directory, and Pi loads its `AGENTS.md`.
- `AGENTS.md` is yours. The agent is told to write its notes to `.mimi/notes.md`; promote what is useful.
- Optional `.mimi/config.json`: `{ "agentId": "agent_dev", "defaultTaskScope": "claude", "localOnly": true }`.
  With `localOnly`, only `local` providers can serve the run (409 if the agent has none).
- Runs ignore your personal Pi extensions and skills; only the project's own skills load. Auth still comes from Pi.
- A project is organisation, not isolation: host `bash`/`edit` can leave the folder. `sandbox` with `project` is rejected for now.

## Sandboxed lab work

Build the Kali image and verify Matchlock:

```bash
docker build -t mi-lab-tools:latest .   # or: matchlock build -t mi-lab-tools:latest .
matchlock diagnose
bun run --cwd apps/api sandbox:smoke
```

If the Docker CLI targets a rootless socket that is not running, use
`DOCKER_HOST=unix:///var/run/docker.sock` for a system daemon.

Then require a scope and allow-list on the run:

```bash
curl -sS -X POST http://localhost:7777/runs \
  -H 'content-type: application/json' \
  -d '{
    "agentId": "agent_sec",
    "taskScope": "nist_execution",
    "targetScope": "192.168.56.0/24 (local lab)",
    "input": "Scan 192.168.56.10 for open services.",
    "sandbox": { "image": "mi-lab-tools:latest", "allowHosts": ["192.168.56.10"] }
  }'
```

Global wildcards are rejected, and every host must appear in `targetScope`.
Use this only against systems you own or are authorized to test. Read
`docs/pentest-lab.md` before running the planner/executor/reviewer loop.

## Database

The API uses SQLite (`DATABASE_URL`, defaults to `./harness.db`) with Drizzle schema definitions in `apps/api/src/db/schemas`.

Migrations live in `apps/api/drizzle`. The seed file (`apps/api/seed.sql`) includes:
- base tools and role templates
- one default agent per role
- sample provider accounts/models (local Ollama + OpenAI API)
- routing policy examples
- budget examples

## Extend the schema (add a new table)

Example: add a `run_notes` table to store manual notes attached to a run.

### 1. Create a schema file

Create `apps/api/src/db/schemas/run-notes.ts`:

```ts
import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";
import { runs } from "./runs";

export const runNotes = sqliteTable(
  "run_notes",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => runs.id),
    content: text("content").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
  },
  (table) => [index("run_notes_run_id_idx").on(table.runId)],
);
```

### 2. Export the schema

Add the export to `apps/api/src/db/schema.ts`:

```ts
export * from "./schemas/run-notes";
```

### 3. Generate a migration

```bash
cd apps/api
bunx drizzle-kit generate --name add_run_notes
```

This creates a new SQL migration in `apps/api/drizzle/` and updates the Drizzle meta files.

### 4. (Optional) Add seed data

If the table needs initial data, add `INSERT` statements to `apps/api/seed.sql`.

### 5. Use the table in the API

Import it from `apps/api/src/db/schema.ts` and query it with Drizzle:

```ts
import { db } from "./db";
import { runNotes } from "./db/schema";

await db.insert(runNotes).values({
  id: "note_1",
  runId: "run_1",
  content: "Reviewed output before approval.",
  createdAt: new Date(),
});
```

For the full schema, see `docs/harness-db-model.md`.
