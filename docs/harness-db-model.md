# Database Model — Agent Dashboard

Data model for a personal dashboard (single user) that manages agents by role, runs them with Pi, and tracks usage/cost across API accounts, subscriptions, and local models.

## Schema

```mermaid
erDiagram
    ROLES ||--o{ AGENTS : has
    ROLES ||--o{ ROLE_TOOLS : template
    TOOLS ||--o{ ROLE_TOOLS : includes
    AGENTS ||--o{ AGENT_TOOLS : uses
    TOOLS ||--o{ AGENT_TOOLS : allows

    PROVIDERS ||--o{ PROVIDER_ACCOUNTS : has
    PROVIDERS ||--o{ AI_MODELS : offers

    AGENTS ||--o{ AGENT_MODEL_POLICIES : routes
    PROVIDER_ACCOUNTS ||--o{ AGENT_MODEL_POLICIES : account
    AI_MODELS ||--o{ AGENT_MODEL_POLICIES : model

    AGENTS ||--o{ RUNS : executes
    ROLES ||--o{ RUNS : context
    PROVIDER_ACCOUNTS ||--o{ RUNS : account_used
    AI_MODELS ||--o{ RUNS : model_used

    RUNS ||--o{ RUNS : parent
    RUNS ||--|| RUN_STATE : state
    RUNS ||--o{ MESSAGES : logs
    RUNS ||--o{ TOOL_CALLS : logs
    AGENTS ||--o{ TOOL_CALLS : invokes
    TOOLS ||--o{ TOOL_CALLS : tool
    RUNS ||--o{ APPROVAL_REQUESTS : requests
    TOOL_CALLS ||--o{ APPROVAL_REQUESTS : references

    RUNS ||--o{ USAGE_EVENTS : usage
    AGENTS ||--o{ USAGE_EVENTS : agent
    ROLES ||--o{ USAGE_EVENTS : role
    PROVIDER_ACCOUNTS ||--o{ USAGE_EVENTS : account
    AI_MODELS ||--o{ USAGE_EVENTS : model

    ROLES ||--o{ BUDGETS : limit
    AGENTS ||--o{ BUDGETS : limit
    PROVIDER_ACCOUNTS ||--o{ BUDGETS : limit

    ROLES {
        text id PK
        text name "NOT NULL UNIQUE"
        text description "nullable"
        text system_prompt "nullable (role default)"
        integer token_budget "nullable (role default)"
        text memory_scope "nullable"
        text color "nullable (UI)"
        integer created_at "ms"
        integer updated_at "ms"
    }

    AGENTS {
        text id PK
        text role_id FK "NOT NULL -> roles.id"
        text name "NOT NULL"
        text status "active|paused|archived"
        text system_prompt "nullable (override; null = inherit role)"
        integer token_budget "nullable (override; null = inherit role)"
        text memory_scope "nullable (override; null = inherit role)"
        integer max_steps "nullable"
        integer created_at "ms"
        integer updated_at "ms"
    }

    TOOLS {
        text id PK
        text name "NOT NULL UNIQUE"
        text description "nullable"
        text input_schema_json "nullable"
        integer created_at "ms"
    }

    ROLE_TOOLS {
        text role_id PK "-> roles.id"
        text tool_id PK "-> tools.id"
    }

    AGENT_TOOLS {
        text agent_id PK "-> agents.id"
        text tool_id PK "-> tools.id"
        integer enabled "bool default true"
        text approval_mode "never|on_risky|always"
    }

    PROVIDERS {
        text id PK
        text name "NOT NULL (openai, anthropic, ollama...)"
        text kind "cloud|local"
        text base_url "nullable"
        integer created_at "ms"
    }

    PROVIDER_ACCOUNTS {
        text id PK
        text provider_id FK "NOT NULL -> providers.id"
        text name "NOT NULL (e.g. OpenAI API, Claude Pro, Ollama Local)"
        text billing_type "api_tokens|subscription|hybrid|free"
        text auth_ref "nullable (env/secret ref; never store key)"
        text status "active|exhausted|disabled"
        integer monthly_cost_micro "nullable (plan cost)"
        integer reset_day "nullable (1-31, monthly reset anchor)"
        text meta_json "nullable (plan quotas/limits)"
        integer created_at "ms"
    }

    AI_MODELS {
        text id PK
        text provider_id FK "NOT NULL -> providers.id"
        text model_key "NOT NULL (provider model id)"
        text display_name "NOT NULL"
        integer is_uncensored "bool default false"
        text tags_json "nullable (e.g. coding,cyber)"
        integer input_cost_per_1m_micro "nullable"
        integer output_cost_per_1m_micro "nullable"
        integer context_window "nullable"
        integer supports_tools "bool default true"
        integer is_active "bool default true"
    }

    AGENT_MODEL_POLICIES {
        text id PK
        text agent_id FK "NOT NULL -> agents.id"
        text provider_account_id FK "NOT NULL -> provider_accounts.id"
        text model_id FK "NOT NULL -> ai_models.id"
        integer priority "NOT NULL (1 = first)"
        text task_scope "default|sensitive|review|coding|cheap|quality|nist_planning|nist_execution|nist_review"
        text mode "primary|fallback|only"
        integer enabled "bool default true"
        text notes "nullable"
    }

    RUNS {
        text id PK
        text agent_id FK "NOT NULL -> agents.id"
        text role_id FK "NOT NULL -> roles.id (snapshot)"
        text status "queued|running|waiting_approval|done|failed|cancelled"
        text title "nullable"
        text input "nullable"
        text output "nullable"
        text provider_account_id FK "nullable -> provider_accounts.id"
        text model_id FK "nullable -> ai_models.id"
        text routing_reason "nullable"
        text target_scope "nullable (authorized systems; required with sandbox)"
        text parent_run_id FK "nullable -> runs.id (planner/executor/reviewer chain)"
        integer started_at "ms NOT NULL"
        integer ended_at "ms"
        text error "nullable"
        text meta_json "nullable (taskScope, sandbox info, effective config)"
    }

    RUN_STATE {
        text run_id PK "-> runs.id"
        text phase "nullable (runtime cursor)"
        integer last_message_seq "nullable"
        text checkpoint_json "nullable (serialized runtime state)"
        integer updated_at "ms NOT NULL"
    }

    MESSAGES {
        text id PK
        text run_id FK "NOT NULL -> runs.id"
        integer seq "NOT NULL (unique per run)"
        text role "system|user|assistant|tool"
        text content "text"
        text content_json "nullable"
        integer created_at "ms NOT NULL"
    }

    TOOL_CALLS {
        text id PK
        text run_id FK "NOT NULL -> runs.id"
        text agent_id FK "NOT NULL -> agents.id"
        text tool_id FK "nullable -> tools.id"
        text tool_name "NOT NULL (snapshot)"
        text args_json "nullable"
        text result_json "nullable"
        text status "pending|running|ok|error|blocked|cancelled"
        text error "nullable"
        integer started_at "ms"
        integer duration_ms "nullable"
    }

    APPROVAL_REQUESTS {
        text id PK
        text run_id FK "NOT NULL -> runs.id"
        text agent_id FK "NOT NULL -> agents.id"
        text tool_call_id FK "nullable -> tool_calls.id"
        text kind "tool_call|model_routing|budget_override"
        text status "pending|approved|rejected|edited"
        text summary "NOT NULL"
        text payload_json "nullable (args, model, estimated cost)"
        text resolution_note "nullable"
        integer requested_at "ms NOT NULL"
        integer resolved_at "ms"
    }

    USAGE_EVENTS {
        text id PK
        text run_id FK "nullable -> runs.id"
        text agent_id FK "nullable -> agents.id"
        text role_id FK "nullable -> roles.id"
        text provider_account_id FK "NOT NULL -> provider_accounts.id"
        text model_id FK "nullable -> ai_models.id"
        text request_id "nullable (provider request id)"
        text billing_unit "token|request|subscription_quota|local_compute"
        integer input_tokens "default 0"
        integer output_tokens "default 0"
        integer total_tokens "default 0"
        integer cost_micro "nullable (0 for local)"
        integer input_cost_per_1m_micro_snapshot "nullable"
        integer output_cost_per_1m_micro_snapshot "nullable"
        integer latency_ms "nullable"
        text status "ok|error"
        integer measured_at "ms NOT NULL"
        text meta_json "nullable"
    }

    BUDGETS {
        text id PK
        text scope_type "global|role|agent|provider_account"
        text scope_id "nullable (id by scope)"
        text period "daily|monthly|total"
        integer limit_tokens "nullable"
        integer limit_cost_micro "nullable"
        integer limit_requests "nullable"
        text action_on_limit "warn|block|require_approval"
        integer is_active "bool default true"
    }
```

## Model rules

- `roles` are templates. `agents` belong to a role.
- Agent config inheritance: `system_prompt`, `token_budget`, `memory_scope` use the agent value when not null; otherwise inherit the role value.
- Effective tools: if an agent has no `agent_tools` rows, inherit `role_tools`. If it has `agent_tools` rows, those rows define the effective set (`enabled`, `approval_mode`).
- `runs` store snapshots (`role_id`, provider account/model, routing reason) for auditability.
- `runs.target_scope` names the authorized systems. It is required when a run uses a sandbox, and every sandbox allow-list entry must appear inside it.
- `runs.parent_run_id` links a run to the run that produced it. The chain endpoint walks to the root and returns all descendants, ordered planning → execution → review.
- `runs.meta_json` records the requested `taskScope`, effective agent config, selected policy id, target/parent scope, and the sandbox image, allow-list, limits, working directory, and VM id.
- `agent_model_policies` select provider account + model by `task_scope`, `priority`, and `mode`. The selected account and model must belong to the same provider.
- `usage_events` are the source of truth for token/cost usage. Money values use `*_micro`.
- Human-in-the-loop: approval decisions are stored in `approval_requests`; execution state is stored in `runs`/`tool_calls`. Use `run_state` for pause/resume.

## RAG

```mermaid
erDiagram
    ROLES ||--o{ KNOWLEDGE_SOURCES : scopes
    AGENTS ||--o{ KNOWLEDGE_SOURCES : owns
    KNOWLEDGE_SOURCES ||--o{ KNOWLEDGE_DOCUMENTS : contains
    KNOWLEDGE_DOCUMENTS ||--o{ KNOWLEDGE_CHUNKS : splits
    AI_MODELS ||--o{ KNOWLEDGE_EMBEDDINGS : embeds_with
    KNOWLEDGE_CHUNKS ||--o{ KNOWLEDGE_EMBEDDINGS : has
    RUNS ||--o{ RETRIEVALS : queries
    RETRIEVALS ||--o{ RETRIEVAL_HITS : returns
    KNOWLEDGE_CHUNKS ||--o{ RETRIEVAL_HITS : matches

    KNOWLEDGE_SOURCES {
        text id PK
        text scope_type "global|role|agent"
        text scope_id "nullable"
        text name "NOT NULL"
        text source_type "file|dir|url|note|manual"
        text uri "nullable"
        text status "active|disabled|indexed|error"
        integer created_at "ms"
        integer updated_at "ms"
    }

    KNOWLEDGE_DOCUMENTS {
        text id PK
        text source_id FK "NOT NULL -> knowledge_sources.id"
        text title "nullable"
        text uri "nullable"
        text content_hash "NOT NULL"
        text mime_type "nullable"
        integer version "default 1"
        integer created_at "ms"
        integer updated_at "ms"
    }

    KNOWLEDGE_CHUNKS {
        text id PK
        text document_id FK "NOT NULL -> knowledge_documents.id"
        integer chunk_index "NOT NULL"
        text content "NOT NULL"
        text chunk_hash "NOT NULL"
        integer token_count "nullable"
        text meta_json "nullable (path, section, line range)"
        integer created_at "ms"
    }

    KNOWLEDGE_EMBEDDINGS {
        text chunk_id "PK/FK -> knowledge_chunks.id"
        text model_id "PK/FK -> ai_models.id"
        integer dimensions "NOT NULL"
        blob vector "nullable (serialized vector)"
        integer created_at "ms"
    }

    RETRIEVALS {
        text id PK
        text run_id FK "nullable -> runs.id"
        text agent_id FK "nullable -> agents.id"
        text query_text "NOT NULL"
        integer top_k "default 5"
        text filters_json "nullable (scope/role/agent)"
        integer created_at "ms"
    }

    RETRIEVAL_HITS {
        text retrieval_id PK "-> retrievals.id"
        text chunk_id PK "-> knowledge_chunks.id"
        integer rank "NOT NULL"
        real score "NOT NULL"
        text citation_json "nullable (uri/title/snippet)"
    }
```

## Fine-tuning data capture

```mermaid
erDiagram
    RUNS ||--o{ TRAINING_SAMPLES : captures
    AGENTS ||--o{ TRAINING_SAMPLES : source_agent
    AI_MODELS ||--o{ TRAINING_SAMPLES : teacher_model
    MESSAGES ||--o{ TRAINING_SAMPLES : source_message
    TOOL_CALLS ||--o{ TRAINING_SAMPLES : source_tool_call
    TRAINING_DATASETS ||--o{ TRAINING_DATASET_ITEMS : contains
    TRAINING_SAMPLES ||--o{ TRAINING_DATASET_ITEMS : includes
    TRAINING_DATASETS ||--o{ TRAINING_EXPORTS : exports

    TRAINING_SAMPLES {
        text id PK
        text run_id FK "nullable -> runs.id"
        text agent_id FK "nullable -> agents.id"
        text role_id FK "nullable -> roles.id"
        text source_model_id FK "nullable -> ai_models.id"
        text source_message_id FK "nullable -> messages.id"
        text source_tool_call_id FK "nullable -> tool_calls.id"
        text task_scope "nullable (sensitive/review/coding/...)"
        text input_json "NOT NULL (messages/context)"
        text output_json "NOT NULL (model output/tool result)"
        text expected_json "nullable (human-corrected output)"
        integer quality_score "nullable (1-5)"
        text label_status "pending|approved|rejected"
        text redaction_status "none|required|redacted"
        text notes "nullable"
        integer created_at "ms"
        integer reviewed_at "ms"
    }

    TRAINING_DATASETS {
        text id PK
        text name "NOT NULL"
        text kind "sft|distillation|dpo|eval"
        text target_model_id FK "nullable -> ai_models.id"
        text status "draft|ready|exported|archived"
        text filters_json "nullable (role/agent/date/score)"
        integer created_at "ms"
        integer updated_at "ms"
    }

    TRAINING_DATASET_ITEMS {
        text dataset_id "PK/FK -> training_datasets.id"
        text sample_id "PK/FK -> training_samples.id"
        text split "train|val|test"
        integer created_at "ms"
    }

    TRAINING_EXPORTS {
        text id PK
        text dataset_id FK "NOT NULL -> training_datasets.id"
        text format "jsonl|parquet|csv"
        text uri "NOT NULL (file path/export location)"
        integer row_count "nullable"
        text filter_snapshot_json "nullable"
        integer created_at "ms"
    }
```
