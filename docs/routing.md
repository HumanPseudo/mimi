# Model routing

Routing is data, not code. `agent_model_policies` maps an agent and a
`task_scope` to a provider account and model. The API records the selected
policy and a human-readable reason on every run.

## Selection order

Given a requested `taskScope`:

1. Exact scope match, lowest `priority` first.
2. If no exact match and the scope is not `default`, fall back to the
   `default` scope.
3. If still empty, use the first enabled policy.
4. If the agent has no enabled policy, run without a model override.

Only policies whose account is `active` and model is `is_active` are loaded.
Agent tool rows also replace role tool rows; that rule is independent of model
routing.

The reason stored in `runs.routing_reason` is one of:

- `matched taskScope=<scope> priority=<n>`
- `fallback to taskScope=default for requested=<scope>`
- `fallback to first enabled policy (scope=<scope>)`
- `no model policy configured`

`GET /runs/:id` and `GET /runs/:id/chain` return that reason, so a reviewer can
tell whether the intended model actually handled the work.

## NIST SP 800-115 loop

The security seed defines three scopes for `agent_sec`:

| Scope | Priority | Account | Model | Purpose |
| --- | --- | --- | --- | --- |
| `nist_planning` | 1 | `acct_openai_api` | `gpt-4.1-mini` | Large model turns an authorized phase into atomic instructions |
| `nist_execution` | 1 | `acct_ollama_local` | `llama3.1-abliterated` | Local model executes commands inside Matchlock |
| `nist_review` | 1 | `acct_openai_api` | `gpt-4.1-mini` | Large model audits evidence against the instruction |

Design intent:

- Planning benefits from a large context and strong decomposition.
- Execution must not send lab traffic or raw results to a cloud provider.
- Review is read-only analysis of persisted messages and tool calls.
- Each stage is a separate run with its own `taskScope` and `routingReason`.
  Link them with `parentRunId`, then read the whole chain through the API.

## Adding a route

```sql
INSERT INTO agent_model_policies (
  id, agent_id, provider_account_id, model_id,
  priority, task_scope, mode, enabled, notes
) VALUES (
  'amp_sec_nist_report', 'agent_sec', 'acct_openai_api', 'model_gpt41_mini',
  1, 'nist_report', 'primary', 1, 'Large model writes the final report'
);
```

Rules of thumb:

- Keys live in environment variables; `provider_accounts.auth_ref` stores only
  a reference such as `env:OPENAI_API_KEY`.
- Use `priority` to express fallback order, not to hide a broken primary.
  A lower-priority policy is not retried automatically after a runtime error.
- Keep one scope per intent. Do not overload `default` with security execution.
- Verify the model reports `supports_tools = 1` before expecting tool calls.

## Claude (Anthropic)

`prov_anthropic` / `acct_anthropic_api` seed Claude Opus 5.5, Sonnet 5.5 and
Haiku 5.5. The harness passes no key for Anthropic: it uses Pi's catalog entry
for the model and whatever credentials Pi has configured (`pi auth login
anthropic`). A model key missing from Pi's catalog fails with
`unknown_pi_model:anthropic/<key>`. Every seeded agent gets an opt-in route:
request `taskScope: "claude"` to use Claude Opus 5.5. Existing scopes are
unchanged; point any of them at `model_claude_*` with an `INSERT` like the one
in *Adding a route*.
