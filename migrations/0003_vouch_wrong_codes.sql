CREATE TABLE `vouch_wrong_codes` (
	`email_hmac` text PRIMARY KEY NOT NULL,
	`window_start` integer NOT NULL,
	`count` integer DEFAULT 0 NOT NULL
);
