# Current Baseline Forensic Audit & Freeze Report (`2026-11-30`)

**Project:** `git-on-cloudflare` (Gitra) — v`0.1.0` (`package.json`)  
**Baseline Freeze Date:** `2026-11-30` (Post-Cycle 1, Post-`/repositories` Directory, Post-Cycle 2 R2/S3 Storage Workspace)  
**Audit Standard:** 100% verified directly from live workspace files (`src/`, `drizzle/`, `scripts/`, `public/`, `test/`, `wrangler*.jsonc`, `package.json`, `vite.config.ts`) and executed verification commands. Zero `.git` metadata exists in this workspace, so freeze integrity is anchored by exact file counts, schemas, route maps, and live verification gates.

> **Start Here (Developers & AI Agents):** Treat this document + `notes/00-BASELINE-FREEZE-AND-INDEX.md` as the **Single Source of Truth** before starting any next update, bugfix, or feature phase. Do not use pre-Cycle historical reports (`PRODUCTION-FORENSIC-AUDIT-REPORT.md`, `FORENSIC-PRODUCTION-AUDIT-REPORT.md`, `STORAGE-FORENSIC-AUDIT-REPORT.md`) as descriptions of current unfixed bugs—all findings in those historical audits have already been resolved.

---

## 1. Live Verification Snapshot (Verified `2026-11-30` On Frozen Codebase)

| Verification Gate             | Command / Scope                                                                                           | Exact Live Result                       | Notes / Runner Behavior                                                                                                                                                    |
| :---------------------------- | :-------------------------------------------------------------------------------------------------------- | :-------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Formatting**                | `npm run format:check` (`prettier --check .`)                                                             | **PASS**                                | `All matched files use Prettier code style!`                                                                                                                               |
| **Type Safety**               | `npm run typecheck` (`wrangler types --env-file .dev.vars.example && tsc -p test/tsconfig.json --noEmit`) | **PASS (`0` errors)**                   | Generates `worker-configuration.d.ts` and checks `src/` + `test/`                                                                                                          |
| **Vite Bundle Build**         | `npm run build` / `compile_applet` (`vite build`)                                                         | **PASS**                                | Compiles SSR Worker bundle + `dist/client` (`16` Rollup entrypoints)                                                                                                       |
| **Vitest Unit Suites**        | `npm run test` (`vitest run --config vitest.unit.config.ts`)                                              | **PASS (`16/16` files, `93/93` tests)** | Runs in `~5.3s`; pure domain/parser/crypto/validation/panel logic                                                                                                          |
| **Node Tap Suites**           | `npx --yes tsx --test test/*.node-test.ts` (`7` files)                                                    | **PASS (`7/7` files, `43/43` checks)**  | Covers `cf-auto-deploy`, `cloudflare-tier`, `namespaces-directory`, `phase04-logic`, `phase04-ui-pwa`, `repositories-directory`, `storage-s3v4`                            |
| **Worker Auth Suite**         | `npm run test:auth` (`test/auth.worker.test.ts`)                                                          | **PASS (`1/1` file, `3/3` tests)**      | Isolated by `vitest.config.ts:10-12,70-73`; **must** run separately                                                                                                        |
| **Worker Integration Suites** | `test/*.worker.test.ts` (`61` non-auth files in clean `workerd` batches)                                  | **PASS (`61/61` files)**                | Total Worker suites = **`62/62`** (`auth` `1/1` + Batch 1 `24/24` + Batch 2A `20/20` [`99` tests] + Batch 2B `17/17` [`84` tests])                                         |
| **Deploy Dry Run**            | `npm run cf:auto-deploy -- --dry-run`                                                                     | **PASS**                                | Verifies Free/Paid synthesis, `SESSION_SECRET`-only secret plan, zero Cloudflare API mutation                                                                              |
| **Live Browser E2E**          | `playwright-cli` on `http://localhost:3000` (`DISABLE_HMR=true`)                                          | **PASS (`0` console errors)**           | Verified `/admin/storage`, `/admin/storage/files`, `/admin/storage/analysis` (`1440x900` & `390x844`), live `Test` connection, `R2 Analysis`, and `/admin/settings` intact |

---

## 2. Verified Workspace Inventory & Architecture Map

### 2.1 Codebase Scale (`src/`)

- **Total source files under `src/`:** **`352` files** (`63,106` total lines across `src/`)
- **SSR Page components (`src/client/pages/*.tsx`):** **`19` files**
- **Registered SSR views (`src/client/server/registry.tsx`):** **`24` views**
- **Client entrypoints (`src/client/entrypoints.ts` & `src/client/entries/*.ts`):** **`16` entrypoints**
- **Test suites (`test/`):** **`85` total test files** (`16` Vitest unit + `7` Node `tsx --test` + `62` Cloudflare `workerd` integration)

### 2.2 Runtime & Cloudflare Bindings (`wrangler.jsonc` & `wrangler.paid.jsonc`)

| Layer                   | Configuration (Verified Live)                                                                                                                            | Source Proof                                                                      |
| :---------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------- |
| **Runtime**             | Cloudflare Workers (`compatibility_date: 2026-05-13`, `compatibility_flags: ["nodejs_als"]`)                                                             | `wrangler.jsonc:10-12`, `wrangler.paid.jsonc:9-10`                                |
| **HTTP Router**         | `Hono<AppBindings>({ strict: false })`                                                                                                                   | `src/worker/index.ts:50`                                                          |
| **Repo Durable Object** | `RepoDurableObject` (`binding: REPO_DO`, SQLite-backed, migrations `v1`..`v3`)                                                                           | `wrangler.jsonc:22-48`, `src/worker/do/repo/repoDO.ts`                            |
| **Control-Plane D1**    | `DB` (`migrations_dir: "drizzle/d1"`, `drizzle-orm ^0.45.1`)                                                                                             | `wrangler.jsonc:59-65`, `package.json`                                            |
| **Object & Pack R2**    | `REPO_BUCKET`                                                                                                                                            | `wrangler.jsonc:67-72`                                                            |
| **KV & Cache**          | `ROUTES` KV namespace + Workers Cache API (`/_cache/*`)                                                                                                  | `wrangler.jsonc:53-58`, `src/worker/cache/`                                       |
| **Queues**              | `REPO_TASKS_QUEUE` (`local-repo-maint`, `max_batch_size: 1`, `max_batch_timeout: 1`); optional when `--no-queues` / Free                                 | `wrangler.jsonc:76-90`, `src/worker/tasks/queue.ts`                               |
| **Workers Assets**      | `ASSETS` (`directory: "dist/client"`, `html_handling: "none"`) — Worker owns all HTML routing                                                            | `wrangler.jsonc:94-98`                                                            |
| **Tier Profiles**       | Free (`CLOUDFLARE_TIER="free"`, default) vs Paid (`wrangler.paid.jsonc`: `CLOUDFLARE_TIER="paid"`, `limits.cpu_ms: 300000`)                              | `wrangler.jsonc:102`, `wrangler.paid.jsonc:19-21,92`, `src/worker/common/tier.ts` |
| **Environment Vars**    | `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `AUTH_MODE`, `CLOUDFLARE_TIER`, `LOG_LEVEL`, `REPO_DO_IDLE_MINUTES`, `SESSION_SECRET` (+ optional `ADMIN_NAMESPACE`) | `.env.example:1-7`, `.dev.vars.example:7-34`                                      |

### 2.3 Persistent Schemas & Migrations

#### A. Control-Plane D1 (`src/worker/db/d1/schema/*.ts` — **`12` tables**, **`5` migrations** `drizzle/d1/0000`–`0004`)

1. `users` (`0000`) — `id`, `tessera_sub`, `created_at`
2. `namespaces` (`0000`) — `id`, `slug`, `created_by`, `created_at`
3. `namespace_memberships` (`0000`) — `namespace_id`, `user_id`, `created_at`
4. `repositories` (`0000`) — `id`, `namespace_id`, `created_by`, `slug`, `do_name`, `visibility`, `created_at`, `updated_at`
5. `personal_access_tokens` (`0000`) — `id`, `user_id`, `name`, `prefix`, `hash`, `created_at`, `expires_at`, `revoked_at`, `last_used_at`
6. `pat_namespace_grants` (`0000`) — `pat_id`, `namespace_id`, `level` (`pull` | `push`)
7. `pat_repo_grants` (`0000`) — `pat_id`, `repo_id`, `level` (`pull` | `push`)
8. `namespace_directory_meta` (`0001` + `0002`) — `namespace_id`, `display_name`, `role` (`admin`|`member`|`viewer`), `status` (`active`|`disabled`), `password_hash`, `session_epoch`, `last_active_at`, `updated_at`
9. `namespace_profile_meta` (`0001` + `0003`) — `namespace_id`, `bio`, `location`, `website`, `commit_email`, `updated_at`
10. `repository_meta` (`0001`) — `repository_id`, `description`, `pinned`, `home_pinned`, `updated_at`
11. `pat_global_grants` (`0001`) — `pat_id`, `level` (`pull`|`push`), `created_at`
12. `storage_accounts` (`0004`) — `id`, `name`, `provider` (`r2`|`s3`|`s3-compatible`), `access_mode` (`private`|`public`|`public-write`), `endpoint_url`, `region`, `bucket`, `base_prefix`, `public_base_url`, `force_path_style`, `access_key_id_enc`, `secret_access_key_enc`, `access_key_preview`, `enabled`, `notes`, `last_status`, `last_checked_at`, `last_latency_ms`, `last_error`, `created_by`, `created_at`, `updated_at`

- **Dual-Sync Bootstrap Invariant:** `src/worker/db/d1/bootstrap.ts` mirrors all `12` tables + `0000`–`0004` `d1_migrations` rows and upgrades pre-existing bootstrapped DBs (`0002`, `0003`, `0004`) automatically via `ensureD1Schema(db)`.

#### B. Repo Durable Object SQLite (`src/worker/do/repo/db/schema.ts` — **`1` table**, **`4` migrations** `drizzle/repo-do/0000`–`0003`)

- `pack_catalog` — `pack_key`, `kind` (`receive`|`compact`|`legacy`), `state` (`active`|`superseded`), `tier`, `seq_lo`, `seq_hi`, `object_count`, `pack_bytes`, `idx_bytes`, `created_at`, `superseded_by`
- Accessed exclusively through `src/worker/do/repo/db/dal/` (`packCatalog.ts`, `shared.ts`, `index.ts`).

### 2.4 HTTP Route Registration Order & Full Surface (`src/worker/index.ts:51-368`)

Route registration order is a strict architectural invariant so wildcard `/:owner` routes never shadow control-plane/auth routes:

1. **Middleware:** `app.use("*", requestServicesMiddleware)`
2. **Git Smart HTTP (`src/worker/routes/git.ts`):**
   - `GET /:owner/:repo/info/refs`
   - `POST /:owner/:repo/git-upload-pack` (protocol v2 `ls-refs`/`fetch` + legacy v0/v1 `want`/`have` fallback)
   - `POST /:owner/:repo/git-receive-pack` (streaming pack ingest + receive lease + synchronous D1/KV/Cache sync)
3. **Repo Admin (`src/worker/routes/admin.ts`):**
   - `POST` / `DELETE /:owner/:repo/admin/compact`
   - `GET` / `PUT` / `POST` / `DELETE /:owner/:repo/admin/refs`
   - `GET` / `PUT /:owner/:repo/admin/head`
   - `GET /:owner/:repo/admin/debug-state`, `/admin/debug-commit/:commit`, `/admin/debug-oid/:oid`
   - `DELETE /:owner/:repo/admin/pack/:packKey`, `DELETE /:owner/:repo/admin/purge`
4. **Auth, User Settings & User Repositories (`src/worker/routes/auth.ts` -> `authLogin.ts`, `authTokens.ts`, `authRepositories.ts`):**
   - `GET /auth`, `POST /auth/login`, `POST /auth/setup`, `POST /auth/demo-login` (dev-only), `POST /auth/sign-out`
   - `POST /auth/api/change-password`, `PUT /auth/api/profile`
   - `GET /user`, `/user/profile`, `/user/account`, `/user/accounts`, `/user/settings`, `/user/settings/security`, `/user/settings/tokens`, `/auth/account`
   - `GET` / `POST /auth/api/tokens`, `DELETE /auth/api/tokens/:patId`
   - `GET` / `POST /auth/api/repositories`, `PATCH /auth/api/repositories/:repositoryId`
   - `PUT /auth/api/repositories/:repositoryId/profile-readme`, `PUT /auth/api/repositories/:repositoryId/file`, `POST .../file/upload`, `DELETE .../file`, `POST .../file/move`
5. **System Admin & R2/S3 Storage Workspace (`src/worker/routes/systemAdmin.ts` + `src/worker/routes/adminStorage.ts`):**
   - Admin SSR pages: `GET /admin`, `/admin/repositories`, `/admin/tokens`, `/admin/users`, `/admin/settings` (`Settings Control Panel`, `/admin/SettingsControlPanel` redirect), `/admin/security`
   - Admin Storage Workspace SSR pages: `GET /admin/storage`, `/admin/storage/files`, `/admin/storage/analysis`
   - Admin Control-Plane APIs: `GET /admin/api/overview`, `GET/POST /admin/api/users`, `PATCH/DELETE /admin/api/users/:userId`, `POST /admin/api/namespaces`, `PATCH/DELETE /admin/api/namespaces/:namespaceId`, `PATCH/DELETE /admin/api/repositories/:repositoryId`, `DELETE /admin/api/tokens/:patId`, `PUT /admin/api/settings`, `POST/DELETE /admin/api/settings/asset/:slot`
   - Public Branding / SEO helpers: `GET /api/site-assets/:slot`, `GET /favicon.ico`, `GET /robots.txt`
   - Admin Storage Workspace APIs (`adminStorage.ts`): `GET/POST /admin/api/storage/accounts`, `PATCH/DELETE /admin/api/storage/accounts/:accountId`, `POST /admin/api/storage/accounts/test`, `GET /admin/api/storage/files`, `GET /admin/api/storage/files/download`, `POST /admin/api/storage/files/upload`, `DELETE /admin/api/storage/files`, `GET /admin/api/storage/analysis`
6. **Top-Level Discovery Pages (`src/worker/index.ts:83-365`):**
   - `GET /` (home), `GET /explore`, `GET /repositories` (compact filterable/searchable directory), `GET /namespaces` (public namespace directory)
7. **Owner & Repository UI (`src/worker/routes/ui.ts` — registered LAST):**
   - `GET /profile/:owner`, `GET /:owner`, `GET /:owner/:repo`
   - `GET /:owner/:repo/tree`, `/blob`, `/commits`, `/commits/fragments/:oid`, `/commit/:oid`, `/commit/:oid/diff`, `/raw`, `/rawpath`, `/api/refs`, `/admin`

### 2.5 Background Queues (`src/worker/tasks/`)

`REPO_TASKS_QUEUE` processes `5` discriminated message kinds (`src/worker/tasks/types.ts`):
`compaction`, `compaction-delete`, `pack-ref-backfill`, `route-cache-sync`, `repository-delete`.
When Queues are omitted (`USE_QUEUES=false` / Free `--no-queues`), `refBackfill`, `routeCacheSync`, and `repositoryDelete` run bounded inline fallbacks, while manual/auto compaction enforces Free-tier gates (`queues-required` / `4 MiB` & `2,500`-object safety cap).

---

## 3. Forensic Findings, Known Constraints & Repo Hygiene Status

Every finding below was verified directly in live files on `2026-11-30`. There are **zero blocking build/test/security defects** at freeze; these items document exact real-world boundaries and minor non-blocking hygiene notes so future phases never suffer surprises or regressions:

| ID         | Severity                    | Category                                                 | Exact File / Line Proof                                                                                                                               | Live Verified Reality & Rule for Future Work                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| :--------- | :-------------------------- | :------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`B-01`** | **Info (Resolved History)** | Historical Audit Docs Sync                               | `notes/00-BASELINE-FREEZE-AND-INDEX.md` (prior to `2026-11-30` sync), `notes/FORENSIC-PRODUCTION-AUDIT-REPORT.md`                                     | Prior `notes/00` held stale `2026-11-26` freeze date and typo `migrations/drizzle/repo-do/`. Real Repo DO migrations path is **`drizzle/repo-do/`**. Both `00-BASELINE-FREEZE-AND-INDEX.md` and this document are now synced to `2026-11-30`.                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **`B-02`** | **Low (Tooling Hygiene)**   | Temp Capture Artifacts vs `.gitignore`                   | `.gitignore` (9 lines) vs `.prettierignore:10` (`.playwright-cli/`)                                                                                   | `.playwright-cli/` (`38` verification screenshots/logs) is ignored by Prettier but **not** listed in `.gitignore`. Avoid staging `.playwright-cli/` when syncing to external git remotes (or clean `.playwright-cli/` / add to `.gitignore` in a tooling cleanup commit).                                                                                                                                                                                                                                                                                                                                                                                              |
| **`B-03`** | **Low (Test Runner)**       | `vitest.config.ts` Auth Exclusion & `workerd` Contention | `vitest.config.ts:10-12,70-73`                                                                                                                        | `vitest.config.ts` excludes `test/auth.worker.test.ts` from `npm run test:workers` unless `auth.worker.test.ts` or `test:auth` is targeted. Additionally, running all `61` non-auth worker suites simultaneously under container CPU limits can trigger a `5000ms` timeout flake on `test/phase03-web-git.worker.test.ts`; run `npm run test:auth` separately and run worker suites in ~20-file batches for deterministic `62/62` green CI verification. (`42 MiB` fixture test requires opt-in `PACK_INDEXER_FIXTURE=1`.)                                                                                                                                             |
| **`B-04`** | **Low (Minor Debt)**        | Legacy `any` Casts in Pre-Existing Non-Storage Modules   | `src/worker/do/repo/repoState.ts:42-48`, `src/shared/web/http.ts:21`                                                                                  | `src/shared/storage/`, `src/worker/storage/`, `src/worker/routes/adminStorage.ts`, and `src/client/islands/admin-storage/` contain **zero** `any` or unsafe casts. Only those `2` legacy files retain `any`; `AGENTS.md` forbids introducing any new `any` casts. Also note ESLint is not configured (repo validates with Prettier + `tsc --noEmit`).                                                                                                                                                                                                                                                                                                                  |
| **`B-05`** | **Low (Doc Alignment)**     | `PRODUCT.md` Typography Reference vs Frozen CSS Tokens   | `PRODUCT.md:41` vs `src/client/styles/app.css:11-26`                                                                                                  | `PRODUCT.md` lists legacy serif/sans font names (`Hanken Grotesk`, `IBM Plex Serif`), whereas active CSS and `test/phase04-ui-pwa.node-test.ts` freeze `--radius: 0rem`, dark charcoal `#09090b` / `#111114`, and Segoe UI / Helvetica / monospace. Keep `app.css` tokens intact unless explicitly asked to restyle.                                                                                                                                                                                                                                                                                                                                                   |
| **`B-06`** | **Info (Design Boundary)**  | Storage Workspace (`S-01`–`S-08`) Operational Caps       | `src/worker/routes/adminStorage.ts:63`, `src/worker/storage/client.ts:655-677`, `src/worker/storage/analysis.ts:22-27`, `AnalysisSection.tsx:421-429` | 1. Multipart upload cap is `25 MiB` (`MAX_STORAGE_UPLOAD_BYTES`) to stay well within Worker memory limits.<br>2. External S3 multi-key delete executes sequential per-object HTTP `DELETE` requests bounded by Workers subrequest headroom (`S3` `POST ?delete` batch XML can be added later if bulk-deleting hundreds of external S3 keys is requested).<br>3. `AnalysisSection` surfaces orphaned `do/<id>/` prefixes with an `"Inspect in Files"` jump to Files Manager rather than unconfirmed bulk deletion.<br>4. Changing `SESSION_SECRET` makes previously encrypted D1 `storage_accounts` secrets show `key_mismatch` (`409`) safely until re-saved (`S-08`). |
| **`B-07`** | **Info (UI Styling Note)**  | `inputClasses` / `selectClasses` `w-full` Cascade        | `src/client/components/ui/input.tsx` vs `src/client/islands/admin-storage/{Accounts,FilesManager,Analysis}Section.tsx`                                | Shared `inputClasses` / `selectClasses` include `w-full`, which overrides `sm:w-auto` in compact flex toolbars under Tailwind v4 stylesheet order. Compact desktop toolbars use local inline-width utility strings while keeping `@/client/components/ui` modals/forms unchanged.                                                                                                                                                                                                                                                                                                                                                                                      |

---

## 4. Continuation Protocol (Zero-Confusion Rules For Next Updates / Fixes)

1. **Before Starting Any New Feature or Bugfix Phase:**
   - Do **not** alter `/admin/settings` (`AdminSettingsPage.tsx`, `admin-settings.tsx`), Git DO pack/protocol internals, or deploy scripts unless explicitly inside that update's Scope Lock.
   - Maintain route ordering in `src/worker/index.ts` (`git` -> `repo admin` -> `auth` -> `systemAdmin`/`adminStorage` -> top-level pages -> `ui` fallback LAST).
   - Keep `wantsJsonErrorResponse` (`src/worker/index.ts:396`) repo-anchored so `/admin/*` SSR routes always render HTML `<ErrorPage />` instead of JSON.
   - Whenever changing D1 Drizzle tables (`src/worker/db/d1/schema/*`), **always** run `npm run db:generate:d1` **and** update `src/worker/db/d1/bootstrap.ts` (`BOOTSTRAP_STATEMENTS` + `runSchemaCheck`). Whenever changing `RepoDO` tables (`src/worker/do/repo/db/schema.ts`), **always** run `npm run db:generate:repo` and keep SQL inside `src/worker/do/repo/db/dal/`.
   - Whenever adding/modifying client islands or pages, register them in BOTH `src/client/entrypoints.ts` and `src/client/server/registry.tsx` (`renderUiDocumentResponse`).
2. **Required Pre-Close Gate After Any Code Change:**
   - `npm run format && npm run format:check`
   - `npm run typecheck`
   - `npm run build`
   - `npm run test` (`16/16`) + `npx --yes tsx --test test/*.node-test.ts` (`7/7`)
   - `npm run test:auth` (`1/1`) + all `61` `.worker.test.ts` suites (cleanly batched)
   - Live browser verification via `playwright-cli` (`1440x900` + `390x844`) for any UI change, after `restart_dev_server`.
3. **Update Tracking Logs:** Record completed future phases inside `notes/03-PHASE-EXECUTION-LOG.md` and `notes/05-ACTUAL-IMPLEMENTATION-STATUS.md` immediately after gate pass.
