# Architecture

```mermaid
flowchart LR
  CLI[apps/cli<br/>mimi] --> Core
  Web[apps/web<br/>dashboard] --> API
  API[apps/api<br/>Hono · live runs] --> Core
  subgraph Core[packages/core]
    WS[workspace<br/>.mimi/config.json] --> Open[openSession]
    Agents[agents<br/>*.md] --> Open
    Acc[accounts<br/>accounts.json → models.json] --> Route[routing<br/>model → fallback]
    Route --> Open
    Sec[secrets<br/>age PQ vault] --> Keys[deliverKeys<br/>setRuntimeApiKey]
    Keys --> Open
    Open --> Hist[history<br/>mimi.db]
  end
  Open --> Pi[Pi AgentSessionRuntime<br/>TUI · print · prompt]
  Open --> Box[packages/sandbox<br/>Matchlock]
```

`openSession` (packages/core/src/session.ts) is the single path for the CLI
and the API:

1. Load the workspace (the folder, D1), `~/.mimi/accounts.json` and the agent
   (`.mimi/agents/<name>.md` over `~/.mimi/agents/<name>.md`).
2. Move `env:` keys out of the process environment; register the workspace.
3. Refuse a `localOnly` downgrade the user did not confirm.
4. Regenerate `~/.mimi/models.json`, create Pi's `ModelRuntime`, probe local
   endpoints, and pick the first usable model of the agent's chain.
   The agent is registered as a Pi virtual model (`mimi/<agent>`) whose
   `route()` walks the chain again for every request: an account over its
   limit, or one that failed with 429/5xx/network on Pi's automatic retry
   (then set aside for five minutes), hands over to the next model mid-run,
   noted in `routingReason`. Before each turn, the workspace budget is checked.
5. Hand Pi the keys in memory. A `secret:` account unlocks the vault once, with
   the passphrase.
6. Resolve project trust with Pi's trust store (ask once, only with a terminal).
7. Build the Pi runtime: no personal extensions or global skills, the MCP
   extension filtered to the agent's `mcp:` list, the agent prompt appended to
   Pi's system prompt, the agent's tools (or only the sandboxed `bash`).
   mimi's own extensions: limits, middlewares, skill proposals, the context
   protocol (`/init`, `propose_context`, the `exclude` guard; reviewer = the
   `reviewer` agent's model) and the RAG (`search`, input passages, auto-index).
8. Every Pi session is one run: `/new`, `/resume` and `/fork` close the run and
   open another. Finished messages, tool calls and usage are written as they happen.

The API keeps a chat's session open between messages (`apps/api/src/live.ts`)
and streams its events; the history is still written by `openSession`.

Configuration lives in files and is validated with the zod schemas of
`packages/shared`. The dashboard writes them through `config-files.ts`: hash
locking against concurrent edits, the same validation, and the previous
content kept in `.history/`; SQLite keeps only what happened (`workspaces`, `runs`,
`messages`, `tool_calls`, `usage_events`, `secret_access_log`).
