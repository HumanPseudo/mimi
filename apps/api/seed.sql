-- Herramientas base (nombres deben coincidir con los tools de Pi: read, bash, grep, edit, etc.)
INSERT INTO tools (id, name, description) VALUES
  ('tool_read',   'read',   'Leer archivos del workspace'),
  ('tool_bash',   'bash',   'Ejecutar comandos de shell'),
  ('tool_grep',   'grep',   'Buscar patrones en archivos'),
  ('tool_edit',   'edit',   'Editar archivos'),
  ('tool_nmap',   'nmap',   'Escaneo de puertos y servicios'),
  ('tool_ffmpeg', 'ffmpeg', 'Procesamiento de audio y video'),
  ('tool_git',    'git',    'Operaciones de control de versiones');

-- Roles
INSERT INTO roles (id, name, token_budget, memory_scope) VALUES
  ('role_dev',    'Developer',      80000,  'dev'),
  ('role_sec',    'Security',      120000,  'security'),
  ('role_devops', 'DevOps',         60000,  'devops'),
  ('role_audio',  'Audio Engineer', 50000,  'audio'),
  ('role_video',  'Video Editor',   50000,  'video');

-- System prompts
UPDATE roles SET system_prompt = 'Eres un asistente de desarrollo. Prioriza cambios mínimos y verificables.' WHERE id = 'role_dev';
UPDATE roles SET system_prompt = 'Eres un analista de ciberseguridad. Documenta hallazgos con evidencia.' WHERE id = 'role_sec';
UPDATE roles SET system_prompt = 'Eres un ingeniero DevOps. Prefiere automatización idempotente.' WHERE id = 'role_devops';
UPDATE roles SET system_prompt = 'Eres un ingeniero de audio. Usa ffmpeg para todo procesamiento.' WHERE id = 'role_audio';
UPDATE roles SET system_prompt = 'Eres un editor de video. Optimiza renders y documenta parámetros.' WHERE id = 'role_video';

-- Asociación rol → herramientas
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
