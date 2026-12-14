PRAGMA foreign_keys = ON;

-- Base tools (names must match Pi tool names: read, bash, grep, edit, etc.)
INSERT OR IGNORE INTO tools (id, name, description, created_at) VALUES
  ('tool_read',   'read',   'Read files in the workspace',             strftime('%s','now')*1000),
  ('tool_bash',   'bash',   'Run shell commands',                      strftime('%s','now')*1000),
  ('tool_grep',   'grep',   'Search file contents by pattern',         strftime('%s','now')*1000),
  ('tool_edit',   'edit',   'Edit files',                              strftime('%s','now')*1000),
  ('tool_nmap',   'nmap',   'Port and service scanning',               strftime('%s','now')*1000),
  ('tool_ffmpeg', 'ffmpeg', 'Audio and video processing',              strftime('%s','now')*1000),
  ('tool_git',    'git',    'Version control operations',              strftime('%s','now')*1000);

-- Roles
INSERT OR IGNORE INTO roles (id, name, description, token_budget, memory_scope, created_at, updated_at) VALUES
  ('role_dev',    'Developer',      'Software development tasks', 80000,  'dev',      strftime('%s','now')*1000, strftime('%s','now')*1000),
  ('role_sec',    'Security',       'Security analysis tasks',    120000, 'security', strftime('%s','now')*1000, strftime('%s','now')*1000),
  ('role_devops', 'DevOps',         'Infrastructure and ops tasks',60000,  'devops',   strftime('%s','now')*1000, strftime('%s','now')*1000),
  ('role_audio',  'Audio Engineer', 'Audio processing tasks',      50000,  'audio',    strftime('%s','now')*1000, strftime('%s','now')*1000),
  ('role_video',  'Video Editor',   'Video processing tasks',      50000,  'video',    strftime('%s','now')*1000, strftime('%s','now')*1000);

-- System prompts
UPDATE roles SET system_prompt = 'You are a software development assistant. Prefer small, verifiable changes.' WHERE id = 'role_dev';
UPDATE roles SET system_prompt = 'You are a cybersecurity analyst operating only inside an authorized lab. Document findings with evidence and stay strictly within the target scope.' WHERE id = 'role_sec';
UPDATE roles SET system_prompt = 'You are a DevOps engineer. Prefer idempotent automation.' WHERE id = 'role_devops';
UPDATE roles SET system_prompt = 'You are an audio engineer. Use ffmpeg for all processing.' WHERE id = 'role_audio';
UPDATE roles SET system_prompt = 'You are a video editor. Optimize renders and document parameters.' WHERE id = 'role_video';

-- Role -> tool assignments (template)
INSERT OR IGNORE INTO role_tools (role_id, tool_id) VALUES
  ('role_dev',    'tool_read'),
  ('role_dev',    'tool_bash'),
  ('role_dev',    'tool_grep'),
  ('role_dev',    'tool_edit'),
  ('role_dev',    'tool_git'),
  ('role_sec',    'tool_read'),
  ('role_sec',    'tool_bash'),
  ('role_sec',    'tool_grep'),
  ('role_sec',    'tool_nmap'),
  ('role_devops', 'tool_read'),
  ('role_devops', 'tool_bash'),
  ('role_devops', 'tool_git'),
  ('role_audio',  'tool_read'),
  ('role_audio',  'tool_bash'),
  ('role_audio',  'tool_ffmpeg'),
  ('role_video',  'tool_read'),
  ('role_video',  'tool_bash'),
  ('role_video',  'tool_ffmpeg');

-- Agents (one default agent per role)
INSERT OR IGNORE INTO agents (id, role_id, name, status, created_at, updated_at) VALUES
  ('agent_dev',    'role_dev',    'Dev Agent',    'active', strftime('%s','now')*1000, strftime('%s','now')*1000),
  ('agent_sec',    'role_sec',    'Security Agent','active', strftime('%s','now')*1000, strftime('%s','now')*1000),
  ('agent_devops', 'role_devops', 'DevOps Agent', 'active', strftime('%s','now')*1000, strftime('%s','now')*1000),
  ('agent_audio',  'role_audio',  'Audio Agent',  'active', strftime('%s','now')*1000, strftime('%s','now')*1000),
  ('agent_video',  'role_video',  'Video Agent',  'active', strftime('%s','now')*1000, strftime('%s','now')*1000);

-- Providers
INSERT OR IGNORE INTO providers (id, name, kind, base_url, created_at) VALUES
  ('prov_ollama', 'Ollama', 'local', 'http://127.0.0.1:11434', strftime('%s','now')*1000),
  ('prov_openai', 'OpenAI', 'cloud', 'https://api.openai.com/v1', strftime('%s','now')*1000);

-- Provider accounts (auth_ref points to env/secret name, never store raw keys)
INSERT OR IGNORE INTO provider_accounts (id, provider_id, name, billing_type, auth_ref, status, monthly_cost_micro, reset_day, meta_json, created_at) VALUES
  ('acct_ollama_local', 'prov_ollama', 'Ollama Local', 'free',       NULL,               'active', 0,    NULL, '{"note":"local runtime"}', strftime('%s','now')*1000),
  ('acct_openai_api',   'prov_openai', 'OpenAI API',   'api_tokens', 'env:OPENAI_API_KEY','active', NULL, 1,    '{"plan":"payg"}',          strftime('%s','now')*1000);

-- Models
INSERT OR IGNORE INTO ai_models (
  id, provider_id, model_key, display_name, is_uncensored, tags_json,
  input_cost_per_1m_micro, output_cost_per_1m_micro, context_window, supports_tools, is_active
) VALUES
  ('model_llama31_abliterated', 'prov_ollama', 'llama3.1-abliterated', 'Llama 3.1 Abliterated (local)', 1, '["cyber","sensitive","local"]', 0, 0, 8192, 1, 1),
  ('model_gpt41_mini',          'prov_openai', 'gpt-4.1-mini',         'GPT-4.1 Mini',                   0, '["general","review","coding"]', 400000, 1600000, 128000, 1, 1);

-- Routing policies (Security agent: local abliterated for sensitive, paid for review/fallback)
INSERT OR IGNORE INTO agent_model_policies (
  id, agent_id, provider_account_id, model_id, priority, task_scope, mode, enabled, notes
) VALUES
  ('amp_sec_sensitive_local', 'agent_sec', 'acct_ollama_local', 'model_llama31_abliterated', 1, 'sensitive', 'primary',  1, 'Use local uncensored model for sensitive/offsec analysis'),
  ('amp_sec_review_paid',    'agent_sec', 'acct_openai_api',   'model_gpt41_mini',          1, 'review',    'primary',  1, 'Use paid model for report/review output'),
  ('amp_sec_default_paid',   'agent_sec', 'acct_openai_api',   'model_gpt41_mini',          2, 'default',   'fallback', 1, 'Fallback when local model is unavailable');

-- Budgets (examples)
INSERT OR IGNORE INTO budgets (id, scope_type, scope_id, period, limit_tokens, limit_cost_micro, limit_requests, action_on_limit, is_active) VALUES
  ('budget_global_monthly', 'global', NULL,         'monthly', 2000000, 20000000, NULL, 'warn',             1),
  ('budget_openai_monthly', 'provider_account', 'acct_openai_api', 'monthly', NULL, 15000000, NULL, 'require_approval', 1),
  ('budget_sec_agent',      'agent',  'agent_sec',  'monthly', NULL,    5000000,  NULL, 'warn',             1);

-- NVIDIA (free tier, OpenAI-compatible). Key is read from env; auth_ref is a reference only.
INSERT OR IGNORE INTO providers (id, name, kind, base_url, created_at) VALUES
  ('prov_nvidia', 'NVIDIA', 'cloud', 'https://integrate.api.nvidia.com/v1', strftime('%s','now')*1000);

INSERT OR IGNORE INTO provider_accounts (id, provider_id, name, billing_type, auth_ref, status, monthly_cost_micro, reset_day, meta_json, created_at) VALUES
  ('acct_nvidia_free', 'prov_nvidia', 'NVIDIA Free', 'api_tokens', 'env:NVIDIA_API_KEY', 'active', NULL, 1, '{"plan":"free-tier","note":"rate-limited; verify model keys at build.nvidia.com"}', strftime('%s','now')*1000);

-- Small/free-first models (confirm model_key matches NVIDIA catalog)
INSERT OR IGNORE INTO ai_models (
  id, provider_id, model_key, display_name, is_uncensored, tags_json,
  input_cost_per_1m_micro, output_cost_per_1m_micro, context_window, supports_tools, is_active
) VALUES
  ('model_nv_llama32_1b', 'prov_nvidia', 'meta/llama-3.2-1b-instruct', 'Llama 3.2 1B Instruct (NVIDIA)', 0, '["small","free","cheap","default"]', 0, 0, 131072, 1, 0),
  ('model_nv_llama32_3b', 'prov_nvidia', 'meta/llama-3.2-3b-instruct', 'Llama 3.2 3B Instruct (NVIDIA)', 0, '["small","free","cheap","default"]', 0, 0, 131072, 1, 0),
  ('model_nv_minimax_m31_flash', 'prov_nvidia', 'minimaxai/minimax-m3.1-flash', 'MiniMax M3.1 Flash (NVIDIA)', 0, '["small","free","cheap","default","fast"]', 0, 0, 131072, 0, 1);

-- Routing: prefer small/free NVIDIA for default/cheap; keep paid/local fallbacks.
-- Dev
INSERT OR IGNORE INTO agent_model_policies (id, agent_id, provider_account_id, model_id, priority, task_scope, mode, enabled, notes) VALUES
  ('amp_dev_default_nv',   'agent_dev', 'acct_nvidia_free', 'model_nv_minimax_m31_flash', 1, 'default', 'primary',  1, 'Free small NVIDIA first (verified)'),
  ('amp_dev_default_nv_legacy', 'agent_dev', 'acct_nvidia_free', 'model_nv_llama32_3b', 3, 'default', 'fallback', 0, 'Legacy/EOL NVIDIA model (disabled)'),
  ('amp_dev_cheap_nv',     'agent_dev', 'acct_nvidia_free', 'model_nv_minimax_m31_flash', 1, 'cheap',   'primary',  1, 'Free/cheap NVIDIA first (verified)'),
  ('amp_dev_cheap_nv_legacy', 'agent_dev', 'acct_nvidia_free', 'model_nv_llama32_1b', 3, 'cheap', 'fallback', 0, 'Legacy/EOL NVIDIA model (disabled)'),
  ('amp_dev_default_local','agent_dev', 'acct_ollama_local','model_llama31_abliterated', 2, 'default', 'fallback', 1, 'Local fallback'),
  ('amp_dev_quality_paid', 'agent_dev', 'acct_openai_api',  'model_gpt41_mini',    1, 'quality', 'primary',  1, 'Paid for quality/review');

-- Security (keep sensitive local primary; add free default/cheap)
INSERT OR IGNORE INTO agent_model_policies (id, agent_id, provider_account_id, model_id, priority, task_scope, mode, enabled, notes) VALUES
  ('amp_sec_default_nv', 'agent_sec', 'acct_nvidia_free', 'model_nv_minimax_m31_flash', 1, 'default', 'primary', 1, 'Free small NVIDIA first (verified)'),
  ('amp_sec_default_nv_legacy', 'agent_sec', 'acct_nvidia_free', 'model_nv_llama32_3b', 3, 'default', 'fallback', 0, 'Legacy/EOL NVIDIA model (disabled)'),
  ('amp_sec_cheap_nv',   'agent_sec', 'acct_nvidia_free', 'model_nv_minimax_m31_flash', 1, 'cheap', 'primary', 1, 'Free/cheap NVIDIA first (verified)'),
  ('amp_sec_cheap_nv_legacy', 'agent_sec', 'acct_nvidia_free', 'model_nv_llama32_1b', 3, 'cheap', 'fallback', 0, 'Legacy/EOL NVIDIA model (disabled)');

-- NIST SP 800-115 loop: large model plans/reviews, local executor runs commands.
INSERT OR IGNORE INTO agent_model_policies (id, agent_id, provider_account_id, model_id, priority, task_scope, mode, enabled, notes) VALUES
  ('amp_sec_nist_planning',  'agent_sec', 'acct_openai_api',   'model_gpt41_mini',          1, 'nist_planning',  'primary', 1, 'Large model decomposes the authorized NIST phase into atomic instructions'),
  ('amp_sec_nist_execution', 'agent_sec', 'acct_ollama_local', 'model_llama31_abliterated', 1, 'nist_execution', 'primary', 1, 'Local model executes inside Matchlock; lab traffic never goes to a cloud provider'),
  ('amp_sec_nist_review',    'agent_sec', 'acct_openai_api',   'model_gpt41_mini',          1, 'nist_review',    'primary', 1, 'Large model audits executor tool_calls against the original instruction');

-- DevOps
INSERT OR IGNORE INTO agent_model_policies (id, agent_id, provider_account_id, model_id, priority, task_scope, mode, enabled, notes) VALUES
  ('amp_devops_default_nv',        'agent_devops', 'acct_nvidia_free', 'model_nv_minimax_m31_flash', 1, 'default', 'primary',  1, 'Free small NVIDIA first (verified)'),
  ('amp_devops_default_local',     'agent_devops', 'acct_ollama_local','model_llama31_abliterated', 2, 'default', 'fallback', 1, 'Local fallback'),
  ('amp_devops_default_nv_legacy', 'agent_devops', 'acct_nvidia_free', 'model_nv_llama32_3b',        3, 'default', 'fallback', 0, 'Legacy/EOL NVIDIA model (disabled)'),
  ('amp_devops_cheap_nv',          'agent_devops', 'acct_nvidia_free', 'model_nv_minimax_m31_flash', 1, 'cheap',   'primary',  1, 'Free/cheap NVIDIA first (verified)'),
  ('amp_devops_cheap_nv_legacy',  'agent_devops', 'acct_nvidia_free', 'model_nv_llama32_1b',        3, 'cheap',   'fallback', 0, 'Legacy/EOL NVIDIA model (disabled)');

-- Audio
INSERT OR IGNORE INTO agent_model_policies (id, agent_id, provider_account_id, model_id, priority, task_scope, mode, enabled, notes) VALUES
  ('amp_audio_default_nv',        'agent_audio', 'acct_nvidia_free', 'model_nv_minimax_m31_flash', 1, 'default', 'primary',  1, 'Free small NVIDIA first (verified)'),
  ('amp_audio_default_local',     'agent_audio', 'acct_ollama_local','model_llama31_abliterated', 2, 'default', 'fallback', 1, 'Local fallback'),
  ('amp_audio_default_nv_legacy','agent_audio', 'acct_nvidia_free', 'model_nv_llama32_3b',        3, 'default', 'fallback', 0, 'Legacy/EOL NVIDIA model (disabled)'),
  ('amp_audio_cheap_nv',          'agent_audio', 'acct_nvidia_free', 'model_nv_minimax_m31_flash', 1, 'cheap',   'primary',  1, 'Free/cheap NVIDIA first (verified)'),
  ('amp_audio_cheap_nv_legacy',  'agent_audio', 'acct_nvidia_free', 'model_nv_llama32_1b',        3, 'cheap',   'fallback', 0, 'Legacy/EOL NVIDIA model (disabled)');

-- Video
INSERT OR IGNORE INTO agent_model_policies (id, agent_id, provider_account_id, model_id, priority, task_scope, mode, enabled, notes) VALUES
  ('amp_video_default_nv',        'agent_video', 'acct_nvidia_free', 'model_nv_minimax_m31_flash', 1, 'default', 'primary',  1, 'Free small NVIDIA first (verified)'),
  ('amp_video_default_local',     'agent_video', 'acct_ollama_local','model_llama31_abliterated', 2, 'default', 'fallback', 1, 'Local fallback'),
  ('amp_video_default_nv_legacy','agent_video', 'acct_nvidia_free', 'model_nv_llama32_3b',        3, 'default', 'fallback', 0, 'Legacy/EOL NVIDIA model (disabled)'),
  ('amp_video_cheap_nv',          'agent_video', 'acct_nvidia_free', 'model_nv_minimax_m31_flash', 1, 'cheap',   'primary',  1, 'Free/cheap NVIDIA first (verified)'),
  ('amp_video_cheap_nv_legacy',  'agent_video', 'acct_nvidia_free', 'model_nv_llama32_1b',        3, 'cheap',   'fallback', 0, 'Legacy/EOL NVIDIA model (disabled)');

-- Anthropic (Claude). Runs through Pi's catalog and Pi's own credentials (no key in the harness).
INSERT OR IGNORE INTO providers (id, name, kind, base_url, created_at) VALUES
  ('prov_anthropic', 'Anthropic', 'cloud', 'https://api.anthropic.com', strftime('%s','now')*1000);

INSERT OR IGNORE INTO provider_accounts (id, provider_id, name, billing_type, auth_ref, status, monthly_cost_micro, reset_day, meta_json, created_at) VALUES
  ('acct_anthropic_api', 'prov_anthropic', 'Anthropic API', 'api_tokens', NULL, 'active', NULL, 1, '{"plan":"payg"}', strftime('%s','now')*1000);

INSERT OR IGNORE INTO ai_models (
  id, provider_id, model_key, display_name, is_uncensored, tags_json,
  input_cost_per_1m_micro, output_cost_per_1m_micro, context_window, supports_tools, is_active
) VALUES
  ('model_claude_opus_55',   'prov_anthropic', 'claude-opus-5-5',   'Claude Opus 5.5',   0, '["quality","review","coding","planning"]', 4000000, 20000000, 1000000, 1, 1),
  ('model_claude_sonnet_55', 'prov_anthropic', 'claude-sonnet-5-5', 'Claude Sonnet 5.5', 0, '["general","coding"]',                      2000000, 10000000, 1000000, 1, 1),
  ('model_claude_haiku_55',  'prov_anthropic', 'claude-haiku-5-5',  'Claude Haiku 5.5',  0, '["small","cheap","fast"]',                  100000,  500000,   1000000, 1, 1);

-- Claude as an opt-in route (task_scope 'claude'); existing routes are unchanged.
INSERT OR IGNORE INTO agent_model_policies (id, agent_id, provider_account_id, model_id, priority, task_scope, mode, enabled, notes) VALUES
  ('amp_dev_claude',    'agent_dev',    'acct_anthropic_api', 'model_claude_opus_55', 1, 'claude', 'primary', 1, 'Claude Opus 5.5 on request'),
  ('amp_sec_claude',    'agent_sec',    'acct_anthropic_api', 'model_claude_opus_55', 1, 'claude', 'primary', 1, 'Claude Opus 5.5 on request'),
  ('amp_devops_claude', 'agent_devops', 'acct_anthropic_api', 'model_claude_opus_55', 1, 'claude', 'primary', 1, 'Claude Opus 5.5 on request'),
  ('amp_audio_claude',  'agent_audio',  'acct_anthropic_api', 'model_claude_opus_55', 1, 'claude', 'primary', 1, 'Claude Opus 5.5 on request'),
  ('amp_video_claude',  'agent_video',  'acct_anthropic_api', 'model_claude_opus_55', 1, 'claude', 'primary', 1, 'Claude Opus 5.5 on request');
