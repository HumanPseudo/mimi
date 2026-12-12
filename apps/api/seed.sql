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
UPDATE roles SET system_prompt = 'You are a cybersecurity analyst. Document findings with evidence.' WHERE id = 'role_sec';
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
