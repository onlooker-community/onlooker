CREATE TABLE `session_overhead` (
	`user_id` text NOT NULL,
	`machine_id` text NOT NULL,
	`session_id` text NOT NULL,
	`plugin` text NOT NULL,
	`purpose` text NOT NULL,
	`model` text NOT NULL,
	`variant` text DEFAULT '' NOT NULL,
	`calls_ok` integer NOT NULL,
	`calls_failed` integer NOT NULL,
	`calls_timed_out` integer NOT NULL,
	`calls_skipped` integer NOT NULL,
	`unmeasured` integer NOT NULL,
	`input` integer DEFAULT 0 NOT NULL,
	`cache_write_5m` integer DEFAULT 0 NOT NULL,
	`cache_write_1h` integer DEFAULT 0 NOT NULL,
	`cache_read` integer DEFAULT 0 NOT NULL,
	`output` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`machine_id`, `model`, `plugin`, `purpose`, `session_id`, `variant`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`machine_id`,`session_id`) REFERENCES `session_summaries`(`machine_id`,`session_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `session_overhead_session_idx` ON `session_overhead` (`machine_id`,`session_id`);