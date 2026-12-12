# Mimi

Mimi is a personal agent dashboard backend for managing role-based AI agents, model routing, and usage tracking.

It is built around a Bun + Hono API, Drizzle ORM with SQLite, and a Pi adapter for running tool-enabled agent sessions.

## What this repository provides

- **Role templates** (`roles`, `role_tools`): reusable defaults for prompts, memory scope, token budgets, and allowed tools.
- **Agents** (`agents`, `agent_tools`): role-scoped agents with per-agent overrides and approval settings.
- **Model routing** (`providers`, `provider_accounts`, `ai_models`, `agent_model_policies`): route work across local models and paid APIs by task scope and priority.
- **Run tracking** (`runs`, `messages`, `tool_calls`, `run_state`): store execution data, tool usage, and resumable state.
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
  harness-db-model.md # Database model reference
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
- `GET /agents/tree` — role → agents hierarchy (read-only). Includes agent id/status/maxSteps, role config, effective config (agent override or role default), model routing (provider/account/model, task scope/priority/mode), and effective tools (agent overrides or inherited role tools). Secret refs (`auth_ref`) are never returned.
- `POST /test-session` — runs a test Pi session for a role (`{ "roleId"?: string }`).

Example:

```bash
curl http://localhost:7777/agents/tree
```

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
