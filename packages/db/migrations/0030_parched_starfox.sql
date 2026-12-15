CREATE TABLE `branch_status` (
	`user_id` text NOT NULL,
	`machine_id` text NOT NULL,
	`project_key` text NOT NULL,
	`basis` text NOT NULL,
	`branch` text NOT NULL,
	`state` text NOT NULL,
	`merged_at` text,
	`checked_at` text NOT NULL,
	PRIMARY KEY(`branch`, `machine_id`, `project_key`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`machine_id`) REFERENCES `machine_tokens`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `session_git` (
	`user_id` text NOT NULL,
	`machine_id` text NOT NULL,
	`session_id` text NOT NULL,
	`project_key` text NOT NULL,
	`basis` text NOT NULL,
	`branch` text,
	`commits_during` integer,
	`ahead_of_default` integer,
	`head` text,
	PRIMARY KEY(`machine_id`, `session_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`machine_id`,`session_id`) REFERENCES `session_summaries`(`machine_id`,`session_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `branch_status_lookup_idx` ON `branch_status` (`user_id`,`project_key`,`branch`);--> statement-breakpoint
CREATE INDEX `session_git_branch_idx` ON `session_git` (`user_id`,`project_key`,`branch`);