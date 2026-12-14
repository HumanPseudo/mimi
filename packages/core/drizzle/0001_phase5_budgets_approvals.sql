CREATE TABLE `approval_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text,
	`tool_name` text NOT NULL,
	`args_json` text,
	`reason` text,
	`status` text NOT NULL,
	`requested_at` integer NOT NULL,
	`decided_at` integer,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `approval_requests_status_idx` ON `approval_requests` (`status`);--> statement-breakpoint
CREATE TABLE `budgets` (
	`workspace_id` text PRIMARY KEY NOT NULL,
	`monthly_usd` real,
	`monthly_tokens` integer,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action
);
