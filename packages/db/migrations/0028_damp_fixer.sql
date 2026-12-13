CREATE TABLE `lesson_triggers` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`lesson_id` text NOT NULL,
	`kind` text NOT NULL,
	`pattern` text NOT NULL,
	`timing` text NOT NULL,
	`status` text NOT NULL,
	`author` text NOT NULL,
	`revision` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`lesson_id`) REFERENCES `lessons`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `lesson_triggers_user_idx` ON `lesson_triggers` (`user_id`);--> statement-breakpoint
CREATE INDEX `lesson_triggers_lesson_status_idx` ON `lesson_triggers` (`lesson_id`,`status`);