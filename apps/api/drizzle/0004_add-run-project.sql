ALTER TABLE `runs` ADD `project` text;--> statement-breakpoint
CREATE INDEX `runs_project_started_idx` ON `runs` (`project`,`started_at`);