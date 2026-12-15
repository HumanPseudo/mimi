// ponytail: hand-written spec; keep in step with docs/api.md and the routes.
// Responses stay loose ("ok" + free-form object); try-it-out shows real bodies.
const ok = (description: string) => ({
  description,
  content: { "application/json": { schema: { type: "object", properties: { ok: { type: "boolean" } } } } },
});

const error = (description: string, codes: string[]) => ({
  description,
  content: {
    "application/json": {
      schema: {
        type: "object",
        properties: { ok: { type: "boolean", example: false }, error: { type: "string", enum: codes } },
      },
    },
  },
});

const runId = { name: "id", in: "path", required: true, schema: { type: "string" }, example: "run_..." };

const workspaceQuery = (required: boolean) => ({
  name: "workspace",
  in: "query",
  required,
  schema: { type: "string" },
  description: "Workspace id or absolute path (registered the first time `mimi` opens there)",
});

const fileParams = [
  { name: "kind", in: "query", required: true, schema: { type: "string", enum: ["accounts", "agent", "workspace-config", "agents-md", "notes", "mcp", "skill", "rag"] } },
  workspaceQuery(false),
  { name: "scope", in: "query", schema: { type: "string", enum: ["workspace", "global"] }, description: "Agents and skills" },
  { name: "name", in: "query", schema: { type: "string" }, description: "Agent name or skill folder" },
];

export const openapi = {
  openapi: "3.1.0",
  info: {
    title: "Mimi Harness API",
    version: "0.5.0",
    description:
      "Workspaces, file-based agents, auditable runs and the dashboard's configuration. Listens on 127.0.0.1 and always needs `Authorization: Bearer <token>`: MIMI_API_TOKEN, or the one printed at startup. See docs/api.md.",
  },
  components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } } },
  security: [{ bearer: [] }],
  paths: {
    "/": {
      get: {
        summary: "The dashboard (apps/web); no token needed for its static files",
        security: [],
        responses: { 200: { description: "HTML", content: { "text/html": { schema: { type: "string" } } } } },
      },
    },
    "/workspaces": {
      get: { summary: "Registered workspaces, most recently opened first", tags: ["workspaces"], responses: { 200: ok("Workspaces") } },
    },
    "/agents": {
      get: {
        summary: "Agents of a workspace (.mimi/agents) and global ones (~/.mimi/agents)",
        tags: ["workspaces"],
        parameters: [workspaceQuery(true)],
        responses: { 200: ok("Agents"), 404: error("Unknown workspace", ["workspace_not_registered"]) },
      },
    },
    "/runs": {
      get: {
        summary: "50 most recent runs, optionally of one workspace",
        tags: ["runs"],
        parameters: [workspaceQuery(false)],
        responses: { 200: ok("Runs"), 404: error("Unknown workspace", ["workspace_not_registered"]) },
      },
      post: {
        summary: "Start a chat run: 202 with runId right away (follow /runs/{id}/events), or 201 at the end with wait=true",
        tags: ["runs"],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["input"],
                properties: {
                  workspace: { type: "string", description: "Id or path; optional when parentRunId is given" },
                  agent: { type: "string", description: "Default: the workspace's `agent`, else `default`", example: "dev" },
                  input: { type: "string", maxLength: 20000, example: "Resume el README." },
                  title: { type: "string" },
                  parentRunId: { type: "string", description: "Chains the run: same workspace; scope and allowHosts can only narrow" },
                  targetScope: { oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }], description: "Inherited from the parent when omitted" },
                  confirmLocalOnlyOff: { type: "boolean", description: "Needed after a localOnly run once localOnly is off" },
                  wait: { type: "boolean", description: "Answer when the turn ends and close the session (scripts, chains)" },
                  sandbox: {
                    type: "object",
                    description: "Matchlock microVM (authorized lab only); requires targetScope",
                    properties: {
                      image: { type: "string", default: "mi-lab-tools:latest" },
                      allowHosts: { type: "array", items: { type: "string" }, description: "Each within targetScope; no wildcards beyond a.b.c.*" },
                      allowPrivateIps: { type: "boolean" },
                      cpus: { type: "number", default: 2 },
                      memoryMb: { type: "number", default: 1024 },
                      workingDir: { type: "string", default: "/workspace" },
                      timeoutSeconds: { type: "number", default: 900 },
                      dnsServers: { type: "array", items: { type: "string" } },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          202: ok("Started: { runId }"),
          201: ok("Run finished (wait=true)"),
          400: error("Invalid request", ["input_required", "workspace_required", "parent_workspace_mismatch", "target_scope_required", "sandbox_invalid", "config_invalid"]),
          404: error("Not found", ["workspace_not_registered", "parent_run_not_found", "agent_not_found"]),
          409: error("Cannot route", ["no_model_available", "no_local_model_available", "agent_without_model", "local_only_downgrade", "vault_locked", "budget_exceeded"]),
          502: ok("The model returned an error; the run is stored as failed"),
        },
      },
    },
    "/runs/{id}": {
      get: { summary: "Run with messages, tool calls and usage", tags: ["runs"], parameters: [runId], responses: { 200: ok("Run"), 404: error("Not found", ["run_not_found"]) } },
    },
    "/runs/{id}/messages": {
      post: {
        summary: "Another message in a live chat",
        tags: ["runs"],
        parameters: [runId],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["input"], properties: { input: { type: "string" } } } } } },
        responses: { 202: ok("Sent"), 404: error("Session closed", ["run_not_live"]), 409: error("A turn is running", ["run_busy"]) },
      },
    },
    "/runs/{id}/cancel": {
      post: { summary: "Stop the current turn (chat) or the script (skill)", tags: ["runs"], parameters: [runId], responses: { 200: ok("Cancelled"), 404: error("Not live", ["run_not_live"]) } },
    },
    "/runs/{id}/live": {
      delete: { summary: "Close a live chat now (otherwise after MIMI_CHAT_IDLE_MS, 30 min)", tags: ["runs"], parameters: [runId], responses: { 200: ok("Closed"), 404: error("Not live", ["run_not_live"]) } },
    },
    "/runs/{id}/events": {
      get: {
        summary: "Server-sent events: status, thinking, text, message, tool_start, tool_end, approval, output, closed",
        tags: ["runs"],
        parameters: [runId],
        responses: { 200: { description: "text/event-stream; one status event when the run is not live", content: { "text/event-stream": { schema: { type: "string" } } } } },
      },
    },
    "/runs/{id}/chain": {
      get: { summary: "Root and descendants of a run's chain, oldest first", tags: ["runs"], parameters: [runId], responses: { 200: ok("Chain"), 404: error("Not found", ["run_not_found"]) } },
    },
    "/files": {
      get: {
        summary: "Read a configuration file with its hash",
        tags: ["config"],
        parameters: fileParams,
        responses: { 200: ok("{ exists, content, hash }") },
      },
      put: {
        summary: "Validate and write; `hash` is the one read (null: create). The previous content becomes a version",
        tags: ["config"],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["kind", "content", "hash"], properties: { kind: { type: "string" }, workspace: { type: "string" }, scope: { type: "string" }, name: { type: "string" }, content: { type: "string" }, hash: { type: ["string", "null"] } } } } } },
        responses: { 200: ok("{ hash }"), 409: error("Changed since read", ["config_conflict"]), 422: error("Fails the file's schema; see detail", ["config_invalid"]) },
      },
      delete: { summary: "Delete an agent (kept as a version)", tags: ["config"], responses: { 200: ok("Deleted"), 409: error("Changed since read", ["config_conflict"]) } },
    },
    "/files/versions": { get: { summary: "Previous versions of a file, newest first", tags: ["config"], parameters: fileParams, responses: { 200: ok("Versions") } } },
    "/files/version": { get: { summary: "Content of one version (save it to restore it)", tags: ["config"], parameters: [...fileParams, { name: "id", in: "query", required: true, schema: { type: "string" } }], responses: { 200: ok("{ content }") } } },
    "/agents/{name}/preview": {
      get: { summary: "Model, fallback, localOnly and the text mimi appends to Pi's system prompt", tags: ["config"], parameters: [{ name: "name", in: "path", required: true, schema: { type: "string" } }, workspaceQuery(true)], responses: { 200: ok("Preview") } },
    },
    "/agents/{name}/model": {
      put: {
        summary: "Set an agent's model and fallback, keeping its prompt; creates it if missing",
        tags: ["config"],
        parameters: [{ name: "name", in: "path", required: true, schema: { type: "string" } }],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["model"], properties: { scope: { type: "string", enum: ["global", "workspace"] }, workspace: { type: "string" }, model: { type: "string" }, fallback: { type: "array", items: { type: "string" } } } } } } },
        responses: { 200: ok("{ hash }"), 400: error("Invalid model ref", ["config_invalid", "model_required"]) },
      },
    },
    "/models": { get: { summary: "account/model refs your accounts can use, and Pi's built-in providers", tags: ["config"], responses: { 200: ok("{ models, providers }") } } },
    "/accounts": {
      get: { summary: "Accounts with their credential state (never a key)", tags: ["config"], responses: { 200: ok("Accounts") } },
      post: {
        summary: "Add an account; a key becomes the secret of the same name",
        tags: ["config"],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["name", "provider"], properties: { name: { type: "string" }, provider: { type: "string" }, baseUrl: { type: "string" }, models: { type: "array", items: { type: "string" } }, key: { type: "string" }, auth: { type: "string" } } } } } },
        responses: { 200: ok("Added"), 409: error("Exists, or no identity for the key", ["account_exists", "identity_missing"]), 422: error("Schema error", ["invalid"]) },
      },
    },
    "/vault/init": {
      post: { summary: "Create the passphrase-protected identity and leave it unlocked", tags: ["config"], requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { passphrase: { type: "string" } } } } } }, responses: { 200: ok("{ initialized, unlocked }"), 409: error("Already exists", ["identity_exists"]), 422: error("Too short", ["passphrase_too_short"]) } },
    },
    "/vault/unlock": {
      post: { summary: "Unlock the vault for this API process", tags: ["config"], requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { passphrase: { type: "string" } } } } } }, responses: { 200: ok("{ initialized, unlocked }"), 422: error("Wrong passphrase", ["passphrase_invalid"]) } },
    },
    "/secrets": { get: { summary: "Secret names and vault state; values are never returned", tags: ["config"], responses: { 200: ok("{ initialized, unlocked, names }") } } },
    "/secrets/{name}": {
      put: { summary: "Write or rotate a secret", tags: ["config"], parameters: [{ name: "name", in: "path", required: true, schema: { type: "string" } }], requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { value: { type: "string" } } } } } }, responses: { 200: ok("Saved"), 409: error("Run `mimi secret init` first", ["identity_missing"]) } },
      delete: { summary: "Remove a secret", tags: ["config"], parameters: [{ name: "name", in: "path", required: true, schema: { type: "string" } }], responses: { 200: ok("Removed") } },
    },
    "/skills": { get: { summary: "Skills (.pi/skills, ~/.mimi/steps, enabled library skills of ~/.mimi/skills) and the agent's pending proposals", tags: ["skills"], parameters: [workspaceQuery(true)], responses: { 200: ok("Skills") } } },
    "/skills/{name}/run": {
      post: { summary: "Run a skill's script with no model; 202 with runId, output through /runs/{id}/events", tags: ["skills"], parameters: [{ name: "name", in: "path", required: true, schema: { type: "string" } }], requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { workspace: { type: "string" }, args: { type: "array", items: { type: "string" } } } } } } }, responses: { 202: ok("Started") } },
    },
    "/approvals": {
      get: {
        summary: "Tool calls held for approval, newest first",
        tags: ["control"],
        parameters: [
          { name: "status", in: "query", schema: { type: "string", enum: ["pending", "approved", "denied", "expired"] } },
          { name: "runId", in: "query", schema: { type: "string" } },
        ],
        responses: { 200: ok("Approvals") },
      },
    },
    "/approvals/{id}": {
      post: {
        summary: "Approve or deny a held tool call",
        tags: ["control"],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["approve"], properties: { approve: { type: "boolean" } } } } } },
        responses: { 200: ok("Decided"), 409: error("Already decided or expired", ["approval_not_pending"]) },
      },
    },
    "/usage": {
      get: {
        summary: "A month's spend per account (with limits) and per workspace (with budget)",
        tags: ["control"],
        parameters: [{ name: "month", in: "query", schema: { type: "string", example: "2026-12" } }],
        responses: { 200: ok("Spend"), 400: error("Bad month", ["month_invalid"]) },
      },
    },
    "/workspaces/{id}/budget": {
      put: {
        summary: "Set a workspace's monthly budget; null or empty is no limit, both empty removes it",
        tags: ["control"],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { monthlyUsd: { type: ["number", "null"] }, monthlyTokens: { type: ["integer", "null"] } } } } } },
        responses: { 200: ok("{ budget }"), 400: error("Invalid", ["budget_invalid"]) },
      },
    },
    "/rag": {
      get: { summary: "Whether the folder has rag.json, and its index status", tags: ["rag"], parameters: [{ name: "workspace", in: "query", required: true, schema: { type: "string" } }], responses: { 200: ok("{ configured, status }") } },
    },
    "/rag/index": {
      post: {
        summary: "Index the folder's documents (incremental; full starts over). A live run of kind index",
        tags: ["rag"],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["workspace"], properties: { workspace: { type: "string" }, full: { type: "boolean" } } } } } },
        responses: { 202: ok("{ runId }"), 409: error("No rag.json", ["rag_not_configured"]) },
      },
    },
    "/rag/search": {
      get: {
        summary: "Search the index as the agent's search tool does",
        tags: ["rag"],
        parameters: [
          { name: "workspace", in: "query", required: true, schema: { type: "string" } },
          { name: "q", in: "query", required: true, schema: { type: "string" } },
          { name: "mode", in: "query", schema: { type: "string", enum: ["grep", "vector", "hybrid"] } },
          { name: "topK", in: "query", schema: { type: "integer", minimum: 1, maximum: 50 } },
        ],
        responses: { 200: ok("{ mode, note, hits }"), 400: error("Invalid", ["q_required", "mode_invalid"]), 409: error("Not indexed yet", ["rag_not_indexed"]) },
      },
    },
    "/context": {
      get: { summary: "Folder context: inventory (no model), check of the context file Pi loads, and /init's pending proposal. Start /init with POST /runs, input \"/init [lab|dev|audio]\"", tags: ["context"], parameters: [workspaceQuery(true)], responses: { 200: ok("Context") } },
    },
    "/context/{action}": {
      post: { summary: "Approve (write the context and the template files that do not exist) or reject /init's proposal", tags: ["context"], parameters: [{ name: "action", in: "path", required: true, schema: { type: "string", enum: ["approve", "reject"] } }], requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { workspace: { type: "string" } } } } } }, responses: { 200: ok("Done; written lists the files"), 404: error("No proposal", ["context_proposal_not_found"]), 409: error("The target exists for a create proposal", ["conflict"]) } },
    },
    "/proposals/{name}/{action}": {
      post: { summary: "Approve (move to .pi/skills) or reject a proposal", tags: ["skills"], parameters: [{ name: "name", in: "path", required: true, schema: { type: "string" } }, { name: "action", in: "path", required: true, schema: { type: "string", enum: ["approve", "reject"] } }], responses: { 200: ok("Done") } },
    },
  },
};

// ponytail: Swagger UI from the jsDelivr CDN, no dependency. Pinned with SRI because the
// page runs on the API origin. Bump: new version + recompute sha384. Self-host for offline use.
export const swaggerHtml = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Mimi API</title>
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.36.0/swagger-ui.css"
        integrity="sha384-z/AtSaOHGn5MJ5auAHXUypohywlIWLBZo1jeGmhdpVIbCnFhxAH92cwdV41oyINc" crossorigin="anonymous" />
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.36.0/swagger-ui-bundle.js"
          integrity="sha384-fUpRgC19yPykTqzdrUbdAg8NTiu16NEKf9U12J+IJWCg8/1mEI8f2+PEIz60Wyd+" crossorigin="anonymous"></script>
  <script>SwaggerUIBundle({ url: "/openapi.json", dom_id: "#swagger-ui" });</script>
</body>
</html>`;
