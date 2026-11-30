import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

import type {
  StorageAccessMode,
  StorageAccountStatus,
  StorageProvider,
} from "@/shared/storage/accounts";

/**
 * External R2 / S3 / S3-compatible bucket connections managed from Admin Workspace.
 * Secrets (`access_key_id_enc`, `secret_access_key_enc`) are stored encrypted via
 * `src/worker/storage/crypto.ts` and are never returned directly to browser clients.
 */
export const storageAccounts = sqliteTable(
  "storage_accounts",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    provider: text("provider").notNull().$type<StorageProvider>(),
    accessMode: text("access_mode").notNull().$type<StorageAccessMode>(),
    endpointUrl: text("endpoint_url").notNull(),
    region: text("region").notNull().default("auto"),
    bucket: text("bucket").notNull(),
    basePrefix: text("base_prefix").notNull().default(""),
    publicBaseUrl: text("public_base_url").notNull().default(""),
    forcePathStyle: integer("force_path_style", { mode: "boolean" }).notNull().default(true),
    accessKeyIdEnc: text("access_key_id_enc").notNull().default(""),
    secretAccessKeyEnc: text("secret_access_key_enc").notNull().default(""),
    accessKeyPreview: text("access_key_preview").notNull().default(""),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    notes: text("notes").notNull().default(""),
    lastStatus: text("last_status").notNull().default("untested").$type<StorageAccountStatus>(),
    lastCheckedAt: integer("last_checked_at"),
    lastLatencyMs: integer("last_latency_ms"),
    lastError: text("last_error").notNull().default(""),
    createdBy: text("created_by").notNull().default("admin"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    index("idx_storage_accounts_enabled_updated").on(table.enabled, table.updatedAt),
    check("chk_storage_accounts_provider", sql`"provider" IN ('r2','s3','s3-compatible')`),
    check(
      "chk_storage_accounts_access_mode",
      sql`"access_mode" IN ('private','public','public-write')`
    ),
    check(
      "chk_storage_accounts_last_status",
      sql`"last_status" IN ('untested','connected','error')`
    ),
  ]
);

export type StorageAccountRow = typeof storageAccounts.$inferSelect;
export type NewStorageAccountRow = typeof storageAccounts.$inferInsert;
