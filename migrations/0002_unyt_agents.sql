CREATE TABLE `unyt_agents` (
	`agent_key` text PRIMARY KEY NOT NULL,
	`did` text NOT NULL,
	`session` text,
	`provision` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `unyt_agents_did_idx` ON `unyt_agents` (`did`);