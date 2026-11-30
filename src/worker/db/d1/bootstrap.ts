/**
 * Idempotent once-per-isolate D1 schema bootstrap.
 *
 * Production and CI apply D1 migrations explicitly (`npm run db:migrate` /
 * `applyD1Migrations`), while fresh Live Preview environments start with an
 * empty local Miniflare D1 database. Checking `sqlite_master` once per isolate
 * keeps normal requests fast while ensuring preview boots cleanly on the first
 * request without requiring manual migration commands.
 */

const BOOTSTRAP_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS users (
    id text PRIMARY KEY NOT NULL,
    tessera_sub text NOT NULL,
    created_at integer NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS users_tessera_sub_unique ON users (tessera_sub)`,
  `CREATE TABLE IF NOT EXISTS namespaces (
    id text PRIMARY KEY NOT NULL,
    slug text NOT NULL,
    created_by text NOT NULL,
    created_at integer NOT NULL,
    FOREIGN KEY (created_by) REFERENCES users(id) ON UPDATE no action ON DELETE restrict
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS namespaces_slug_unique ON namespaces (slug)`,
  `CREATE TABLE IF NOT EXISTS namespace_memberships (
    namespace_id text NOT NULL,
    user_id text NOT NULL,
    created_at integer NOT NULL,
    PRIMARY KEY(namespace_id, user_id),
    FOREIGN KEY (namespace_id) REFERENCES namespaces(id) ON UPDATE no action ON DELETE cascade,
    FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE no action ON DELETE cascade
  )`,
  `CREATE INDEX IF NOT EXISTS idx_namespace_memberships_user_ns ON namespace_memberships (user_id, namespace_id)`,
  `CREATE TABLE IF NOT EXISTS repositories (
    id text PRIMARY KEY NOT NULL,
    namespace_id text NOT NULL,
    created_by text NOT NULL,
    slug text NOT NULL,
    do_name text NOT NULL,
    visibility text NOT NULL,
    created_at integer NOT NULL,
    updated_at integer NOT NULL,
    FOREIGN KEY (namespace_id) REFERENCES namespaces(id) ON UPDATE no action ON DELETE cascade,
    FOREIGN KEY (created_by) REFERENCES users(id) ON UPDATE no action ON DELETE restrict,
    CONSTRAINT chk_repositories_visibility CHECK(visibility IN ('public','private'))
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_repositories_namespace_slug ON repositories (namespace_id, slug)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_repositories_do_name ON repositories (do_name)`,
  `CREATE INDEX IF NOT EXISTS idx_repositories_namespace_updated ON repositories (namespace_id, updated_at desc, slug)`,
  `CREATE TABLE IF NOT EXISTS personal_access_tokens (
    id text PRIMARY KEY NOT NULL,
    user_id text NOT NULL,
    name text NOT NULL,
    prefix text NOT NULL,
    hash text NOT NULL,
    created_at integer NOT NULL,
    expires_at integer,
    revoked_at integer,
    last_used_at integer,
    FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE no action ON DELETE cascade
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS personal_access_tokens_prefix_unique ON personal_access_tokens (prefix)`,
  `CREATE INDEX IF NOT EXISTS idx_pats_user_created ON personal_access_tokens (user_id, created_at desc)`,
  `CREATE TABLE IF NOT EXISTS pat_namespace_grants (
    pat_id text NOT NULL,
    namespace_id text NOT NULL,
    level text NOT NULL,
    PRIMARY KEY(pat_id, namespace_id),
    FOREIGN KEY (pat_id) REFERENCES personal_access_tokens(id) ON UPDATE no action ON DELETE cascade,
    FOREIGN KEY (namespace_id) REFERENCES namespaces(id) ON UPDATE no action ON DELETE cascade,
    CONSTRAINT chk_pat_namespace_grants_level CHECK(level IN ('pull','push'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_pat_namespace_grants_namespace ON pat_namespace_grants (namespace_id)`,
  `CREATE TABLE IF NOT EXISTS pat_repo_grants (
    pat_id text NOT NULL,
    repo_id text NOT NULL,
    level text NOT NULL,
    PRIMARY KEY(pat_id, repo_id),
    FOREIGN KEY (pat_id) REFERENCES personal_access_tokens(id) ON UPDATE no action ON DELETE cascade,
    FOREIGN KEY (repo_id) REFERENCES repositories(id) ON UPDATE no action ON DELETE cascade,
    CONSTRAINT chk_pat_repo_grants_level CHECK(level IN ('pull','push'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_pat_repo_grants_repo ON pat_repo_grants (repo_id)`,
  // Auxiliary directory metadata for Admin Panel user/namespace roles and
  // active/disabled status. Created with IF NOT EXISTS so existing D1
  // migrations remain untouched.
  `CREATE TABLE IF NOT EXISTS namespace_directory_meta (
    namespace_id text PRIMARY KEY NOT NULL,
    display_name text NOT NULL DEFAULT '',
    role text NOT NULL DEFAULT 'member',
    status text NOT NULL DEFAULT 'active',
    password_hash text,
    session_epoch integer NOT NULL DEFAULT 1,
    last_active_at integer,
    updated_at integer NOT NULL,
    FOREIGN KEY (namespace_id) REFERENCES namespaces(id) ON UPDATE no action ON DELETE cascade,
    CONSTRAINT chk_namespace_directory_role CHECK(role IN ('admin','member','viewer')),
    CONSTRAINT chk_namespace_directory_status CHECK(status IN ('active','disabled'))
  )`,
  `CREATE TABLE IF NOT EXISTS namespace_profile_meta (
    namespace_id text PRIMARY KEY NOT NULL,
    bio text NOT NULL DEFAULT '',
    location text NOT NULL DEFAULT '',
    website text NOT NULL DEFAULT '',
    commit_email text NOT NULL DEFAULT '',
    updated_at integer NOT NULL,
    FOREIGN KEY (namespace_id) REFERENCES namespaces(id) ON UPDATE no action ON DELETE cascade
  )`,
  `CREATE TABLE IF NOT EXISTS repository_meta (
    repository_id text PRIMARY KEY NOT NULL,
    description text NOT NULL DEFAULT '',
    pinned integer NOT NULL DEFAULT 0,
    home_pinned integer NOT NULL DEFAULT 0,
    updated_at integer NOT NULL,
    FOREIGN KEY (repository_id) REFERENCES repositories(id) ON UPDATE no action ON DELETE cascade
  )`,
  `CREATE TABLE IF NOT EXISTS pat_global_grants (
    pat_id text PRIMARY KEY NOT NULL,
    level text NOT NULL,
    created_at integer NOT NULL,
    FOREIGN KEY (pat_id) REFERENCES personal_access_tokens(id) ON UPDATE no action ON DELETE cascade,
    CONSTRAINT chk_pat_global_grants_level CHECK(level IN ('pull','push'))
  )`,
  `CREATE TABLE IF NOT EXISTS storage_accounts (
    id text PRIMARY KEY NOT NULL,
    name text NOT NULL,
    provider text NOT NULL,
    access_mode text NOT NULL,
    endpoint_url text NOT NULL,
    region text DEFAULT 'auto' NOT NULL,
    bucket text NOT NULL,
    base_prefix text DEFAULT '' NOT NULL,
    public_base_url text DEFAULT '' NOT NULL,
    force_path_style integer DEFAULT true NOT NULL,
    access_key_id_enc text DEFAULT '' NOT NULL,
    secret_access_key_enc text DEFAULT '' NOT NULL,
    access_key_preview text DEFAULT '' NOT NULL,
    enabled integer DEFAULT true NOT NULL,
    notes text DEFAULT '' NOT NULL,
    last_status text DEFAULT 'untested' NOT NULL,
    last_checked_at integer,
    last_latency_ms integer,
    last_error text DEFAULT '' NOT NULL,
    created_by text DEFAULT 'admin' NOT NULL,
    created_at integer NOT NULL,
    updated_at integer NOT NULL,
    CONSTRAINT "chk_storage_accounts_provider" CHECK("provider" IN ('r2','s3','s3-compatible')),
    CONSTRAINT "chk_storage_accounts_access_mode" CHECK("access_mode" IN ('private','public','public-write')),
    CONSTRAINT "chk_storage_accounts_last_status" CHECK("last_status" IN ('untested','connected','error'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_storage_accounts_enabled_updated ON storage_accounts (enabled, updated_at)`,
  // Record formal Drizzle migrations in Wrangler's `d1_migrations` table
  // so subsequent `wrangler d1 migrations apply` or Vitest `applyD1Migrations`
  // calls treat the bootstrapped schema as already applied instead of failing
  // on `CREATE TABLE users`.
  `CREATE TABLE IF NOT EXISTS "d1_migrations" (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE,
    applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
  )`,
  `INSERT OR IGNORE INTO "d1_migrations" (name) VALUES ('0000_gray_supernaut.sql')`,
  `INSERT OR IGNORE INTO "d1_migrations" (name) VALUES ('0001_outgoing_vin_gonzales.sql')`,
  `INSERT OR IGNORE INTO "d1_migrations" (name) VALUES ('0002_curvy_skreet.sql')`,
  `INSERT OR IGNORE INTO "d1_migrations" (name) VALUES ('0003_chief_stellaris.sql')`,
  `INSERT OR IGNORE INTO "d1_migrations" (name) VALUES ('0004_cultured_molly_hayes.sql')`,
];

const ensuredDatabases = new WeakMap<D1Database, Promise<void>>();

async function runSchemaCheck(db: D1Database): Promise<void> {
  const existing = await db
    .prepare(
      `SELECT COUNT(*) AS presentCount
       FROM sqlite_master
       WHERE type = 'table'
         AND name IN (
           'users',
           'namespace_directory_meta',
           'namespace_profile_meta',
           'repository_meta',
           'pat_global_grants'
         )`
    )
    .first<{ presentCount: number }>();
  if (existing && existing.presentCount >= 5) {
    // Upgrade pre-existing bootstrapped DBs that were created before session_epoch existed.
    const col = await db
      .prepare(
        `SELECT COUNT(*) AS hasCol
         FROM pragma_table_info('namespace_directory_meta')
         WHERE name = 'session_epoch'`
      )
      .first<{ hasCol: number }>();
    if (col && col.hasCol === 0) {
      await db.batch([
        db.prepare(
          `ALTER TABLE namespace_directory_meta ADD COLUMN session_epoch integer NOT NULL DEFAULT 1`
        ),
        db.prepare(`INSERT OR IGNORE INTO "d1_migrations" (name) VALUES ('0002_curvy_skreet.sql')`),
      ]);
    }
    const emailCol = await db
      .prepare(
        `SELECT COUNT(*) AS hasCol
         FROM pragma_table_info('namespace_profile_meta')
         WHERE name = 'commit_email'`
      )
      .first<{ hasCol: number }>();
    if (emailCol && emailCol.hasCol === 0) {
      await db.batch([
        db.prepare(
          `ALTER TABLE namespace_profile_meta ADD COLUMN commit_email text NOT NULL DEFAULT ''`
        ),
        db.prepare(
          `INSERT OR IGNORE INTO "d1_migrations" (name) VALUES ('0003_chief_stellaris.sql')`
        ),
      ]);
    }
    const storageTbl = await db
      .prepare(
        `SELECT COUNT(*) AS hasTable
         FROM sqlite_master
         WHERE type = 'table' AND name = 'storage_accounts'`
      )
      .first<{ hasTable: number }>();
    if (storageTbl && storageTbl.hasTable === 0) {
      await db.batch([
        db.prepare(
          `CREATE TABLE IF NOT EXISTS storage_accounts (
            id text PRIMARY KEY NOT NULL,
            name text NOT NULL,
            provider text NOT NULL,
            access_mode text NOT NULL,
            endpoint_url text NOT NULL,
            region text DEFAULT 'auto' NOT NULL,
            bucket text NOT NULL,
            base_prefix text DEFAULT '' NOT NULL,
            public_base_url text DEFAULT '' NOT NULL,
            force_path_style integer DEFAULT true NOT NULL,
            access_key_id_enc text DEFAULT '' NOT NULL,
            secret_access_key_enc text DEFAULT '' NOT NULL,
            access_key_preview text DEFAULT '' NOT NULL,
            enabled integer DEFAULT true NOT NULL,
            notes text DEFAULT '' NOT NULL,
            last_status text DEFAULT 'untested' NOT NULL,
            last_checked_at integer,
            last_latency_ms integer,
            last_error text DEFAULT '' NOT NULL,
            created_by text DEFAULT 'admin' NOT NULL,
            created_at integer NOT NULL,
            updated_at integer NOT NULL,
            CONSTRAINT "chk_storage_accounts_provider" CHECK("provider" IN ('r2','s3','s3-compatible')),
            CONSTRAINT "chk_storage_accounts_access_mode" CHECK("access_mode" IN ('private','public','public-write')),
            CONSTRAINT "chk_storage_accounts_last_status" CHECK("last_status" IN ('untested','connected','error'))
          )`
        ),
        db.prepare(
          `CREATE INDEX IF NOT EXISTS idx_storage_accounts_enabled_updated ON storage_accounts (enabled, updated_at)`
        ),
        db.prepare(
          `INSERT OR IGNORE INTO "d1_migrations" (name) VALUES ('0004_cultured_molly_hayes.sql')`
        ),
      ]);
    }
    return;
  }
  await db.batch(BOOTSTRAP_STATEMENTS.map((sql) => db.prepare(sql)));
}

export async function ensureD1Schema(db: D1Database): Promise<void> {
  const existingPromise = ensuredDatabases.get(db);
  if (existingPromise) {
    return existingPromise;
  }
  const initPromise = runSchemaCheck(db).catch((error) => {
    // Allow subsequent requests to retry if a transient D1 error occurred.
    ensuredDatabases.delete(db);
    throw error;
  });
  ensuredDatabases.set(db, initPromise);
  return initPromise;
}
