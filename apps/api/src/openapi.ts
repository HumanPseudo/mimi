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

export const openapi = {
  openapi: "3.1.0",
  info: { title: "Mimi Harness API", version: "0.1.0", description: "Agents, model routing and auditable runs. See docs/api.md." },
  paths: {
    "/": {
      get: {
        summary: "Health check",
        responses: { 200: { description: "Mimi Harness Running", content: { "text/plain": { schema: { type: "string" } } } } },
      },
    },
    "/agents/tree": {
      get: { summary: "Role → agents hierarchy with effective config, routing and tools", tags: ["agents"], responses: { 200: ok("Tree") } },
    },
    "/test-session": {
      post: {
        summary: "One-off Pi session for a role (no run row)",
        tags: ["agents"],
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  roleId: { type: "string", example: "role_dev" },
                  input: { type: "string", example: "List the files in the current directory." },
                },
              },
            },
          },
        },
        responses: { 200: ok("Session result"), 404: error("Role not found", ["No role found"]) },
      },
    },
    "/runs": {
      get: {
        summary: "50 most recent runs",
        tags: ["runs"],
        parameters: [{ name: "project", in: "query", required: false, schema: { type: "string" }, example: "tesis" }],
        responses: { 200: ok("Runs") },
      },
      post: {
        summary: "Create and execute a run (synchronous)",
        tags: ["runs"],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/RunRequest" } } },
        },
        responses: {
          201: ok("Run finished; includes run and selected policy"),
          400: error("Invalid request", [
            "agentId_required",
            "project_invalid",
            "project_config_invalid",
            "projects_root_not_configured",
            "sandbox_with_project_unsupported",
            "parent_project_mismatch",
            "input_required",
            "sandbox_invalid",
            "target_scope_required",
            "sandbox_allow_hosts_required",
            "sandbox_allow_host_forbidden",
            "sandbox_allow_host_too_broad",
            "sandbox_allow_host_invalid",
            "sandbox_allow_host_out_of_scope:<host>",
            "sandbox_private_targets_require_allow_private_ips",
            "sandbox_requires_bash_tool",
          ]),
          404: error("Unknown agent, parent run or project", ["agent_not_found", "parent_run_not_found", "project_not_found"]),
          409: error("Agent not active, or localOnly project without a local route", [
            "agent_not_active",
            "project_local_only_no_local_model",
            "project_local_only_downgrade",
          ]),
          413: error("Input over 20,000 characters", ["input_too_large"]),
          500: error("Model or sandbox failed (body includes runId and message), or the project folder is unreadable", [
            "run_failed",
            "project_unreadable",
          ]),
        },
      },
    },
    "/runs/{id}": {
      get: {
        summary: "One run with messages, tool calls, usage and state",
        tags: ["runs"],
        parameters: [runId],
        responses: { 200: ok("Run evidence"), 404: error("Not found", ["run_not_found"]) },
      },
    },
    "/runs/{id}/chain": {
      get: {
        summary: "Planner → executor → reviewer chain from any member",
        tags: ["runs"],
        parameters: [runId],
        responses: { 200: ok("Chain"), 404: error("Not found", ["run_not_found"]) },
      },
    },
  },
  components: {
    schemas: {
      RunRequest: {
        type: "object",
        required: ["input"],
        properties: {
          project: {
            type: "string",
            example: "tesis",
            description: "Folder under MIMI_PROJECTS_ROOT. Its .mimi/config.json may supply agentId, defaultTaskScope and localOnly.",
          },
          agentId: { type: "string", example: "agent_dev", description: "Required unless the project config sets it" },
          confirmLocalOnlyOff: {
            type: "boolean",
            description: "Needed when the project's last run was localOnly and its config no longer is",
          },
          input: { type: "string", maxLength: 20000, example: "Responde solo: ok" },
          taskScope: { type: "string", default: "default", example: "claude" },
          title: { type: "string" },
          targetScope: {
            oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }],
            description: "Required when sandbox is present",
          },
          parentRunId: { type: "string" },
          sandbox: {
            type: ["object", "null"],
            required: ["allowHosts"],
            properties: {
              image: { type: "string", example: "mi-lab-tools:latest" },
              allowHosts: { type: "array", items: { type: "string" }, minItems: 1, example: ["192.168.56.10"] },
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
