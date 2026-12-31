CREATE TABLE `vouch_checks` (
	`email_hmac` text NOT NULL,
	`did` text NOT NULL,
	`code_hash` text NOT NULL,
	`tries` integer DEFAULT 0 NOT NULL,
	`expires_at` integer NOT NULL,
	PRIMARY KEY(`email_hmac`, `did`)
);
--> statement-breakpoint
CREATE TABLE `vouch_sends` (
	`email_hmac` text PRIMARY KEY NOT NULL,
	`window_start` integer NOT NULL,
	`count` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `vouch_tokens` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`email_hmac` text NOT NULL,
	`did` text NOT NULL,
	`expires_at` integer NOT NULL,
	`note` text,
	`redeemed_at` integer
);
--> statement-breakpoint
CREATE INDEX `vouch_tokens_did_idx` ON `vouch_tokens` (`did`);--> statement-breakpoint
CREATE TABLE `vouches` (
	`email_hmac` text PRIMARY KEY NOT NULL,
	`did` text NOT NULL,
	`note` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `vouches_did_idx` ON `vouches` (`did`);