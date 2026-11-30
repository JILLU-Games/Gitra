CREATE TABLE `storage_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`provider` text NOT NULL,
	`access_mode` text NOT NULL,
	`endpoint_url` text NOT NULL,
	`region` text DEFAULT 'auto' NOT NULL,
	`bucket` text NOT NULL,
	`base_prefix` text DEFAULT '' NOT NULL,
	`public_base_url` text DEFAULT '' NOT NULL,
	`force_path_style` integer DEFAULT true NOT NULL,
	`access_key_id_enc` text DEFAULT '' NOT NULL,
	`secret_access_key_enc` text DEFAULT '' NOT NULL,
	`access_key_preview` text DEFAULT '' NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`last_status` text DEFAULT 'untested' NOT NULL,
	`last_checked_at` integer,
	`last_latency_ms` integer,
	`last_error` text DEFAULT '' NOT NULL,
	`created_by` text DEFAULT 'admin' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "chk_storage_accounts_provider" CHECK("provider" IN ('r2','s3','s3-compatible')),
	CONSTRAINT "chk_storage_accounts_access_mode" CHECK("access_mode" IN ('private','public','public-write')),
	CONSTRAINT "chk_storage_accounts_last_status" CHECK("last_status" IN ('untested','connected','error'))
);
--> statement-breakpoint
CREATE INDEX `idx_storage_accounts_enabled_updated` ON `storage_accounts` (`enabled`,`updated_at`);