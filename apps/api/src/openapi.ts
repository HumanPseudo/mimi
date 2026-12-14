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

export const openapi = {
  openapi: "3.1.0",
  info: {
    title: "Mimi Harness API",
    version: "0.2.0",
    description: "Workspaces, file-based agents and auditable runs. Listens on 127.0.0.1; with MIMI_API_TOKEN set, send `Authorization: Bearer <token>`. See docs/api.md.",
  },
  components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } } },
  security: [{ bearer: [] }, {}],
  paths: {
    "/": {
      get: {
        summary: "Health check",
        responses: { 200: { description: "Mimi Harness Running", content: { "text/plain": { schema: { type: "string" } } } } },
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
        summary: "Run an agent once in a workspace (synchronous)",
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
          201: ok("Run finished"),
          400: error("Invalid request", ["input_required", "workspace_required", "parent_workspace_mismatch", "target_scope_required", "sandbox_invalid", "config_invalid"]),
          404: error("Not found", ["workspace_not_registered", "parent_run_not_found", "agent_not_found"]),
          409: error("Cannot route", ["no_model_available", "no_local_model_available", "agent_without_model", "local_only_downgrade", "vault_locked"]),
          502: ok("The model returned an error; the run is stored as failed"),
        },
      },
    },
    "/runs/{id}": {
      get: { summary: "Run with messages, tool calls and usage", tags: ["runs"], parameters: [runId], responses: { 200: ok("Run"), 404: error("Not found", ["run_not_found"]) } },
    },
    "/runs/{id}/chain": {
      get: { summary: "Root and descendants of a run's chain, oldest first", tags: ["runs"], parameters: [runId], responses: { 200: ok("Chain"), 404: error("Not found", ["run_not_found"]) } },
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
