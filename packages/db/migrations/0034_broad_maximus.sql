CREATE TABLE `session_compactions` (
	`user_id` text NOT NULL,
	`machine_id` text NOT NULL,
	`session_id` text NOT NULL,
	`seq` integer NOT NULL,
	`trigger` text NOT NULL,
	`pre_tokens` integer,
	`post_tokens` integer,
	`duration_ms` integer,
	PRIMARY KEY(`machine_id`, `seq`, `session_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`machine_id`,`session_id`) REFERENCES `session_summaries`(`machine_id`,`session_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `session_context` (
	`user_id` text NOT NULL,
	`machine_id` text NOT NULL,
	`session_id` text NOT NULL,
	`requests` integer NOT NULL,
	`dropped` integer DEFAULT 0 NOT NULL,
	`peak_tokens` integer NOT NULL,
	`prompts_before_first_compaction` integer,
	`compactions_total` integer DEFAULT 0 NOT NULL,
	`b0` integer DEFAULT 0 NOT NULL,
	`b1` integer DEFAULT 0 NOT NULL,
	`b2` integer DEFAULT 0 NOT NULL,
	`b3` integer DEFAULT 0 NOT NULL,
	`b4` integer DEFAULT 0 NOT NULL,
	`b5` integer DEFAULT 0 NOT NULL,
	`b6` integer DEFAULT 0 NOT NULL,
	`b7` integer DEFAULT 0 NOT NULL,
	`b8` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`machine_id`, `session_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`machine_id`,`session_id`) REFERENCES `session_summaries`(`machine_id`,`session_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `session_compactions_session_idx` ON `session_compactions` (`machine_id`,`session_id`);