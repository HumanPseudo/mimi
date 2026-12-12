CREATE TABLE `agents` (
	`id` text PRIMARY KEY NOT NULL,
	`role_id` text NOT NULL,
	`name` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`system_prompt` text,
	`token_budget` integer,
	`memory_scope` text,
	`max_steps` integer,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `agents_role_id_idx` ON `agents` (`role_id`);--> statement-breakpoint
CREATE TABLE `agent_tools` (
	`agent_id` text NOT NULL,
	`tool_id` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`approval_mode` text DEFAULT 'never' NOT NULL,
	PRIMARY KEY(`agent_id`, `tool_id`),
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`tool_id`) REFERENCES `tools`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `providers` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`base_url` text,
	`created_at` integer
);
--> statement-breakpoint
CREATE TABLE `provider_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`provider_id` text NOT NULL,
	`name` text NOT NULL,
	`billing_type` text NOT NULL,
	`auth_ref` text,
	`status` text DEFAULT 'active' NOT NULL,
	`monthly_cost_micro` integer,
	`reset_day` integer,
	`meta_json` text,
	`created_at` integer,
	FOREIGN KEY (`provider_id`) REFERENCES `providers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `provider_accounts_provider_name_idx` ON `provider_accounts` (`provider_id`,`name`);--> statement-breakpoint
CREATE TABLE `ai_models` (
	`id` text PRIMARY KEY NOT NULL,
	`provider_id` text NOT NULL,
	`model_key` text NOT NULL,
	`display_name` text NOT NULL,
	`is_uncensored` integer DEFAULT false NOT NULL,
	`tags_json` text,
	`input_cost_per_1m_micro` integer,
	`output_cost_per_1m_micro` integer,
	`context_window` integer,
	`supports_tools` integer DEFAULT true NOT NULL,
	`is_active` integer DEFAULT true NOT NULL,
	FOREIGN KEY (`provider_id`) REFERENCES `providers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_models_provider_model_key_idx` ON `ai_models` (`provider_id`,`model_key`);--> statement-breakpoint
CREATE TABLE `agent_model_policies` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`provider_account_id` text NOT NULL,
	`model_id` text NOT NULL,
	`priority` integer NOT NULL,
	`task_scope` text DEFAULT 'default' NOT NULL,
	`mode` text DEFAULT 'primary' NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`notes` text,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`provider_account_id`) REFERENCES `provider_accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`model_id`) REFERENCES `ai_models`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_model_policies_unique_idx` ON `agent_model_policies` (`agent_id`,`task_scope`,`priority`,`provider_account_id`,`model_id`);--> statement-breakpoint
CREATE TABLE `runs` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`role_id` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`title` text,
	`input` text,
	`output` text,
	`provider_account_id` text,
	`model_id` text,
	`routing_reason` text,
	`started_at` integer NOT NULL,
	`ended_at` integer,
	`error` text,
	`meta_json` text,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`provider_account_id`) REFERENCES `provider_accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`model_id`) REFERENCES `ai_models`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `runs_agent_started_idx` ON `runs` (`agent_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `runs_status_idx` ON `runs` (`status`);--> statement-breakpoint
CREATE TABLE `run_state` (
	`run_id` text PRIMARY KEY NOT NULL,
	`phase` text,
	`last_message_seq` integer,
	`checkpoint_json` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `messages` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`seq` integer NOT NULL,
	`role` text NOT NULL,
	`content` text,
	`content_json` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `messages_run_seq_idx` ON `messages` (`run_id`,`seq`);--> statement-breakpoint
CREATE TABLE `tool_calls` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`tool_id` text,
	`tool_name` text NOT NULL,
	`args_json` text,
	`result_json` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`error` text,
	`started_at` integer,
	`duration_ms` integer,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`tool_id`) REFERENCES `tools`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `tool_calls_run_id_idx` ON `tool_calls` (`run_id`);--> statement-breakpoint
CREATE TABLE `approval_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`tool_call_id` text,
	`kind` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`summary` text NOT NULL,
	`payload_json` text,
	`resolution_note` text,
	`requested_at` integer NOT NULL,
	`resolved_at` integer,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`tool_call_id`) REFERENCES `tool_calls`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `approval_requests_run_status_idx` ON `approval_requests` (`run_id`,`status`);--> statement-breakpoint
CREATE TABLE `usage_events` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text,
	`agent_id` text,
	`role_id` text,
	`provider_account_id` text NOT NULL,
	`model_id` text,
	`request_id` text,
	`billing_unit` text NOT NULL,
	`input_tokens` integer DEFAULT 0 NOT NULL,
	`output_tokens` integer DEFAULT 0 NOT NULL,
	`total_tokens` integer DEFAULT 0 NOT NULL,
	`cost_micro` integer,
	`input_cost_per_1m_micro_snapshot` integer,
	`output_cost_per_1m_micro_snapshot` integer,
	`latency_ms` integer,
	`status` text DEFAULT 'ok' NOT NULL,
	`measured_at` integer NOT NULL,
	`meta_json` text,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`provider_account_id`) REFERENCES `provider_accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`model_id`) REFERENCES `ai_models`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `usage_events_account_measured_idx` ON `usage_events` (`provider_account_id`,`measured_at`);--> statement-breakpoint
CREATE INDEX `usage_events_agent_measured_idx` ON `usage_events` (`agent_id`,`measured_at`);--> statement-breakpoint
CREATE TABLE `budgets` (
	`id` text PRIMARY KEY NOT NULL,
	`scope_type` text NOT NULL,
	`scope_id` text,
	`period` text NOT NULL,
	`limit_tokens` integer,
	`limit_cost_micro` integer,
	`limit_requests` integer,
	`action_on_limit` text DEFAULT 'warn' NOT NULL,
	`is_active` integer DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE INDEX `budgets_scope_idx` ON `budgets` (`scope_type`,`scope_id`,`is_active`);--> statement-breakpoint
CREATE TABLE `knowledge_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`scope_type` text NOT NULL,
	`scope_id` text,
	`name` text NOT NULL,
	`source_type` text NOT NULL,
	`uri` text,
	`status` text DEFAULT 'active' NOT NULL,
	`created_at` integer,
	`updated_at` integer
);
--> statement-breakpoint
CREATE TABLE `knowledge_chunks` (
	`id` text PRIMARY KEY NOT NULL,
	`document_id` text NOT NULL,
	`chunk_index` integer NOT NULL,
	`content` text NOT NULL,
	`chunk_hash` text NOT NULL,
	`token_count` integer,
	`meta_json` text,
	`created_at` integer,
	FOREIGN KEY (`document_id`) REFERENCES `knowledge_documents`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `knowledge_documents` (
	`id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`title` text,
	`uri` text,
	`content_hash` text NOT NULL,
	`mime_type` text,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`source_id`) REFERENCES `knowledge_sources`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `knowledge_embeddings` (
	`chunk_id` text NOT NULL,
	`model_id` text NOT NULL,
	`dimensions` integer NOT NULL,
	`vector` blob,
	`created_at` integer,
	PRIMARY KEY(`chunk_id`, `model_id`),
	FOREIGN KEY (`chunk_id`) REFERENCES `knowledge_chunks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`model_id`) REFERENCES `ai_models`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `retrieval_hits` (
	`retrieval_id` text NOT NULL,
	`chunk_id` text NOT NULL,
	`rank` integer NOT NULL,
	`score` real NOT NULL,
	`citation_json` text,
	PRIMARY KEY(`retrieval_id`, `chunk_id`),
	FOREIGN KEY (`retrieval_id`) REFERENCES `retrievals`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`chunk_id`) REFERENCES `knowledge_chunks`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `retrievals` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text,
	`agent_id` text,
	`query_text` text NOT NULL,
	`top_k` integer DEFAULT 5 NOT NULL,
	`filters_json` text,
	`created_at` integer,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `training_dataset_items` (
	`dataset_id` text NOT NULL,
	`sample_id` text NOT NULL,
	`split` text DEFAULT 'train' NOT NULL,
	`created_at` integer,
	PRIMARY KEY(`dataset_id`, `sample_id`),
	FOREIGN KEY (`dataset_id`) REFERENCES `training_datasets`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`sample_id`) REFERENCES `training_samples`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `training_datasets` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`target_model_id` text,
	`status` text DEFAULT 'draft' NOT NULL,
	`filters_json` text,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`target_model_id`) REFERENCES `ai_models`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `training_exports` (
	`id` text PRIMARY KEY NOT NULL,
	`dataset_id` text NOT NULL,
	`format` text NOT NULL,
	`uri` text NOT NULL,
	`row_count` integer,
	`filter_snapshot_json` text,
	`created_at` integer,
	FOREIGN KEY (`dataset_id`) REFERENCES `training_datasets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `training_samples` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text,
	`agent_id` text,
	`role_id` text,
	`source_model_id` text,
	`source_message_id` text,
	`source_tool_call_id` text,
	`task_scope` text,
	`input_json` text NOT NULL,
	`output_json` text NOT NULL,
	`expected_json` text,
	`quality_score` integer,
	`label_status` text DEFAULT 'pending' NOT NULL,
	`redaction_status` text DEFAULT 'none' NOT NULL,
	`notes` text,
	`created_at` integer NOT NULL,
	`reviewed_at` integer,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_model_id`) REFERENCES `ai_models`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_tool_call_id`) REFERENCES `tool_calls`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `roles` ADD `description` text;--> statement-breakpoint
ALTER TABLE `roles` ADD `color` text;--> statement-breakpoint
ALTER TABLE `roles` ADD `created_at` integer;--> statement-breakpoint
ALTER TABLE `roles` ADD `updated_at` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `roles_name_unique` ON `roles` (`name`);--> statement-breakpoint
ALTER TABLE `tools` ADD `input_schema_json` text;--> statement-breakpoint
ALTER TABLE `tools` ADD `created_at` integer;