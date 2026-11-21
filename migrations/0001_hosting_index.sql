CREATE TABLE `index_challenges` (
	`challenge` text PRIMARY KEY NOT NULL,
	`device_key` text NOT NULL,
	`expires_at` integer NOT NULL,
	`used_at` integer
);
--> statement-breakpoint
CREATE TABLE `index_sessions` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`scid` text NOT NULL,
	`device_key` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`key_checked_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `listing_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`listing_id` text NOT NULL,
	`at` integer NOT NULL,
	`from_state` text,
	`to_state` text NOT NULL,
	`reason` text
);
--> statement-breakpoint
CREATE TABLE `listings` (
	`id` text PRIMARY KEY NOT NULL,
	`device_key` text NOT NULL,
	`operator_did` text NOT NULL,
	`draft` text NOT NULL,
	`facts` text,
	`state` text NOT NULL,
	`reason` text,
	`fail_count` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`last_ok_at` integer,
	`last_check_at` integer,
	`key_checked_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `listings_device_key_unique` ON `listings` (`device_key`);--> statement-breakpoint
CREATE INDEX `listings_state` ON `listings` (`state`);--> statement-breakpoint
CREATE INDEX `listings_operator` ON `listings` (`operator_did`);