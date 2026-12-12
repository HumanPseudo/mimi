-- Base tools (names must match Pi tool names: read, bash, grep, edit, etc.)
INSERT INTO tools (id, name, description) VALUES
  ('tool_read',   'read',   'Read files in the workspace'),
  ('tool_bash',   'bash',   'Run shell commands'),
  ('tool_grep',   'grep',   'Search file contents by pattern'),
  ('tool_edit',   'edit',   'Edit files'),
  ('tool_nmap',   'nmap',   'Port and service scanning'),
  ('tool_ffmpeg', 'ffmpeg', 'Audio and video processing'),
  ('tool_git',    'git',    'Version control operations');

-- Roles
INSERT INTO roles (id, name, token_budget, memory_scope) VALUES
  ('role_dev',    'Developer',      80000,  'dev'),
  ('role_sec',    'Security',      120000,  'security'),
  ('role_devops', 'DevOps',         60000,  'devops'),
  ('role_audio',  'Audio Engineer', 50000,  'audio'),
  ('role_video',  'Video Editor',   50000,  'video');

-- System prompts
UPDATE roles SET system_prompt = 'You are a software development assistant. Prefer small, verifiable changes.' WHERE id = 'role_dev';
UPDATE roles SET system_prompt = 'You are a cybersecurity analyst. Document findings with evidence.' WHERE id = 'role_sec';
UPDATE roles SET system_prompt = 'You are a DevOps engineer. Prefer idempotent automation.' WHERE id = 'role_devops';
UPDATE roles SET system_prompt = 'You are an audio engineer. Use ffmpeg for all processing.' WHERE id = 'role_audio';
UPDATE roles SET system_prompt = 'You are a video editor. Optimize renders and document parameters.' WHERE id = 'role_video';

-- Role -> tool assignments
INSERT INTO role_tools (role_id, tool_id) VALUES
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
