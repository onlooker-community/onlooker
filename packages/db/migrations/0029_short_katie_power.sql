CREATE TABLE `session_tool_marks` (
	`user_id` text NOT NULL,
	`machine_id` text NOT NULL,
	`session_id` text NOT NULL,
	`seq` integer NOT NULL,
	`at` text NOT NULL,
	`tool` text NOT NULL,
	`program` text,
	`fingerprint` text NOT NULL,
	`failed` integer NOT NULL,
	PRIMARY KEY(`machine_id`, `seq`, `session_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`machine_id`,`session_id`) REFERENCES `session_summaries`(`machine_id`,`session_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `session_tools` (
	`user_id` text NOT NULL,
	`machine_id` text NOT NULL,
	`session_id` text NOT NULL,
	`tool` text NOT NULL,
	`calls` integer NOT NULL,
	`failed` integer NOT NULL,
	PRIMARY KEY(`machine_id`, `session_id`, `tool`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`machine_id`,`session_id`) REFERENCES `session_summaries`(`machine_id`,`session_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `session_tool_marks_session_idx` ON `session_tool_marks` (`machine_id`,`session_id`);--> statement-breakpoint
CREATE INDEX `session_tools_session_idx` ON `session_tools` (`machine_id`,`session_id`);