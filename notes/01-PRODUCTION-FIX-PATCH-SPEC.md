# 01 · Production Fix Patch Specification (Code Proof & Scope Locks)

Every patch specification below maps **1:1** to verified findings `F-01` through `F-21` from `notes/PRODUCTION-FORENSIC-AUDIT-REPORT.md`.  
**Execution Rule:** No code is changed until explicitly starting each phase; every phase strictly honors its **Scope Lock**.

---

## Phase 01 — Regression Fix, Production Auth & Session Security (`F-01`–`F-08`)

### Scope Lock (`Phase 01`)

- **Allowed Paths:** `src/client/components/footer.tsx`, `src/worker/auth/{adminAuth,session,cookies,rateLimit}.ts`, `src/worker/routes/{authLogin,systemAdmin,ui/overview}.ts`, `src/worker/index.ts` (primary admin lookup lines only), `src/worker/db/d1/*`, `drizzle/d1/*`, `src/client/pages/{AccountPage,AdminSettingsPage,AdminSecurityPage}.tsx`, `src/client/islands/change-password.tsx`, `src/client/islands/admin-users/{index,UserFormModal}.tsx`, `test/auth*.ts`, `test/admin-auth*.ts`, `test/demo-user-mock-repo.worker.test.ts`.
- **Forbidden Outside Scope:** Do NOT alter Git protocol/pack/compaction (`src/worker/git/`, `src/worker/do/`), homepage metadata (`home-repos.tsx`), CSS tokens, PWA, or `scripts/cf-auto-deploy*.mjs`.

### Patch Specs (`F-01`–`F-08`)

1. **`F-01` Footer Profile Route Collision & Worker Test Failure**
   - **Target:** `src/client/components/footer.tsx:108-114`
   - **Current Code:**
     ```tsx
     <a href={`/${viewer.primaryNamespaceSlug}`} className={LINK_CLASS}>
       Profile
     </a>
     ```
   - **Required Patch:** Import `buildNamespaceProfileHref` from `@/shared/admin/panel` and use `href={buildNamespaceProfileHref(viewer.primaryNamespaceSlug)}` (so `@admin` routes to `/profile/admin`, matching `AdminSettingsPage.tsx:87` & `AccountPage.tsx:254`, and `<footer ...>` stops emitting `href="/admin"` for Profile). Also verify `test/demo-user-mock-repo.worker.test.ts:150-155` scopes assertions to `<main>` cleanly or confirm both fixes pass `npm run test:workers`.

2. **`F-02` Production `/auth/setup` Primary-Admin Subject Mismatch**
   - **Target:** `src/worker/routes/authLogin.ts:617-622`, `src/worker/auth/session.ts:236-238`, `src/worker/routes/systemAdmin.ts:81-85,799`, `src/worker/index.ts:84-87,182-185,235-238`, `src/worker/routes/ui/overview.ts:112,189-195`
   - **Current Code (`authLogin.ts:617` vs `session.ts:236-238`):**
     ```ts
     // setup:
     const subject = buildLocalAccountSubject(handleCheck.slug);
     // session check:
     const primaryAdminSubject = buildLocalAccountSubject(authConfig.username);
     const isPrimaryAdmin = active.user.tesseraSub === primaryAdminSubject;
     ```
   - **Required Patch:** Store/resolve an explicit canonical primary-admin role/flag in D1 (`users` or `directory_meta` / deterministic first claimed admin lookup when `authConfig.password === null`), OR unify `resolvePrimaryAdminAccount(db, env)` into one shared helper in `src/worker/auth/` and `src/worker/db/d1/dal` so `/auth/setup` with custom handle (e.g. `@founder`) is recognized consistently across `session.ts`, `systemAdmin.ts`, `index.ts`, and `ui/overview.ts`.

3. **`F-03` D1 Primary-Admin Password Change & Admin Reset UI Block**
   - **Target:** `src/client/islands/change-password.tsx:53-67`, `src/client/pages/AccountPage.tsx:229-230`, `src/client/islands/admin-users/UserFormModal.tsx:63,110,161,254-263,359`, `src/worker/routes/authTokens.ts:59-72`, `src/worker/routes/systemAdmin.ts:231-250,478-487`
   - **Current Code (`change-password.tsx:53`):**
     ```tsx
     if (isPrimaryAdmin) {
       return <div>Managed by environment configuration</div>;
     }
     ```
   - **Required Patch:** Pass explicit boolean `passwordManagedByEnv` (`resolveAdminAuthConfig(env).password !== null`) in viewer/admin props. Lock password change UI ONLY when `isPrimaryAdmin && passwordManagedByEnv`; allow D1-claimed primary admin to change password in `/user/settings/security` and manage via `/admin/users` (while still blocking demote/disable/delete in `evaluatePrimaryAdminPatchPolicy`).

4. **`F-04` Non-Transactional `/auth/setup` Partial Failure Lockout**
   - **Target:** `src/worker/routes/authLogin.ts:618-652`
   - **Required Patch:** Wrap user creation, namespace claim, membership insert, and directory metadata upsert via `c.env.DB.batch([...])` or add compensating cleanup on throw so partial failure leaves `users` clean and `/auth/setup` retryable.

5. **`F-05` Session Revocation After Password Change or Reset**
   - **Target:** `src/worker/auth/session.ts:26-31,183-188,198-206`, `src/worker/routes/authLogin.ts:482-484`, `src/worker/routes/systemAdmin.ts:501`
   - **Required Patch:** Add integer `sessionEpoch` (or `passwordUpdatedAt` / `tokenVersion` column in D1 `directory_meta` or `users`, defaulting to `1`) into `SessionPayloadSchema` (`session.ts:26-31`), compare during `readActiveSessionUncached`, and bump on password change (`authLogin.ts:483`) and admin password reset (`systemAdmin.ts:501`) + update `Set-Cookie` on self password change.

6. **`F-06` False `"ADMIN_PASSWORD set"` / `"(env)"` Status Labels**
   - **Target:** `src/worker/auth/adminAuth.ts:41-45,153-158`, `src/worker/routes/systemAdmin.ts:709,739,769,841,886`, `src/client/pages/AdminSettingsPage.tsx:66,79,103-107`, `src/client/pages/AdminSecurityPage.tsx:138`, `src/client/pages/AccountPage.tsx:229-230`
   - **Required Patch:** Distinguish `mode: "demo" | "d1" | "env"` (or pass `passwordSource: "env" | "d1" | "demo"` cleanly alongside `mode`) so Production without `ADMIN_PASSWORD` displays `D1 Admin Auth (Setup claimed · Demo Login disabled)` instead of `ADMIN_PASSWORD set` / `(env)`.

7. **`F-07` Non-Atomic & Fail-Open KV Rate Limiting**
   - **Target:** `src/worker/auth/rateLimit.ts:119-153`
   - **Required Patch:** Add an in-memory isolate fallback rate-limiter map (defense-in-depth during concurrent requests / KV blips) plus stricter fail-closed/degraded handling when `ROUTES` throws on `checkAuthRateLimit` (with structured log visibility).

8. **`F-08` Plain-HTTP Session Cookies on Non-Localhost Hosts**
   - **Target:** `src/worker/auth/cookies.ts:11-38`, `src/worker/auth/origin.ts`
   - **Current Code (`cookies.ts:17-23`):**
     ```ts
     const SHARED_COOKIE_OPTIONS = {
       httpOnly: true,
       secure: true,
       sameSite: "None",
       partitioned: true,
       prefix: "host",
     };
     ```
   - **Required Patch:** Derive request security dynamically from `isSecureRequest(c)` (`url.protocol === "https:"` or `x-forwarded-proto === "https"`): use `__Host-` + `Secure; SameSite=None; Partitioned` on HTTPS, and fall back to `goc_session` (`Path=/; HttpOnly; SameSite=Lax; secure: false`) on plain HTTP (`http://192.168.x.x` / local IP) so self-hosted HTTP works without breaking iframe HTTPS preview.

---

## Phase 02 — Background Queues, Compaction, Tier Policy & Git Engine (`F-09`, `F-10`, `F-17`–`F-19`)

### Scope Lock (`Phase 02`)

- **Allowed Paths:** `src/worker/git/operations/fetch/plan.ts`, `src/worker/tasks/{dispatch,packRefBackfill,compaction,queue}.ts`, `src/worker/routes/{admin,git,systemAdmin}.ts`, `src/worker/do/repo/catalog/compaction/{requests,lease,plan}.ts`, `src/worker/common/tier.ts`, related worker unit/integration tests (`test/*.worker.test.ts`, `test/pack-ref-index.test.ts`).
- **Forbidden Outside Scope:** Do NOT alter auth login/session files (`src/worker/auth/`), client UI styles/pages (`src/client/components/ui/`), or deploy scripts.

### Patch Specs (`F-09`, `F-10`, `F-17`–`F-19`)

1. **`F-09` `.refs` Backfill Deadlock Without Queue Binding**
   - **Target:** `src/worker/git/operations/fetch/plan.ts:132-139,185-188`, `src/worker/tasks/dispatch.ts:113-132`, `src/worker/tasks/refBackfill.ts`
   - **Required Patch:** When `!hasRepoTasksQueue(env)`, run a bounded inline single-pack `.refs` backfill (or fallback closure via sidecar/inline execution guarded by `limiter`) so incremental `git fetch` (`haves.length > 0`) recovers cleanly instead of returning infinite `503 Retry-After: 10`.

2. **`F-10` Manual Compaction Stuck `"queued"` & Free-Tier Hazard**
   - **Target:** `src/worker/routes/admin.ts:69-96`, `src/worker/do/repo/catalog/compaction/requests.ts:103-122`, `src/worker/do/repo/catalog/compaction/lease.ts:285-289`, `src/worker/common/tier.ts:44-46`
   - **Required Patch:**
     - If `!hasRepoTasksQueue(env)`, reject manual compaction cleanly with explicit `409` / `501` (`reason: "queues-required"`) or execute bounded small-repo compaction inline without writing permanent orphan `compactionWantedAt`.
     - If `hasRepoTasksQueue(env)` on `CLOUDFLARE_TIER=free`, gate heavy pack rewrites explicitly by pack/object byte budget (or require explicit force / return clear tier warning) AND allow `rearmCompactionQueueFromAlarm` when `compactionWantedAt` was manually requested (`wantedAt` explicitly admin-initiated) so queued manual compaction never deadlocks.

3. **`F-17` Legacy Git Smart HTTP v0/v1 Clients Rejected**
   - **Target:** `src/worker/routes/git.ts:95-117`
   - **Required Patch:** Either implement minimal v0/v1 `want`/`have` upload-pack body translation in `handleUploadPackPOST` when `Git-Protocol: version=2` is omitted, OR update `/info/refs` & `handleUploadPackPOST` error + comments cleanly with an explicit documented protocol error & client upgrade guidance (removing contradictory JSDoc claiming legacy support).

4. **`F-18` `systemAdmin.ts` 60-Repo Cold Branch Cap & Standalone Limiter**
   - **Target:** `src/worker/routes/systemAdmin.ts:79,169-173,271`
   - **Required Patch:** Pass `c.var.limiter` instead of standalone `getLimiter()` on line `271`; respect subrequest headroom dynamically or paginate/mark unresolved overflow (`"..."` / lazy resolve) instead of silently faking `"main"` for repo #61+.

5. **`F-19` Non-Atomic `waitUntil` Post-Push Cache & `updatedAt` Sync**
   - **Target:** `src/worker/routes/git.ts:221-247`, `src/worker/git/receive/streamReceivePack.ts:80-90`
   - **Required Patch:** Await `touchRepositoryUpdatedAt` + KV branch/refs cache purge before returning `receive-pack` completion (or immediately purge on error fallback + retry via `enqueueRouteCacheSync`) so pushed refs never serve stale `updatedAt` keys.

---

## Phase 03 — Real Repo Metadata, Branding Defaults & Web Git Editing (`F-11`, `F-12`, `F-16`)

### Scope Lock (`Phase 03`)

- **Allowed Paths:** `src/client/islands/home-repos.tsx`, `src/shared/branding.ts`, `src/worker/index.ts` (repo prop enrichment lines only), `src/worker/routes/{authRepositories,admin,ui/raw}.ts`, `src/worker/git/commitFile.ts`, `src/client/islands/{repo-overview-actions,blob-editor,blob-actions}.tsx`, `src/client/pages/{OverviewPage,TreePage,BlobPage}.tsx`.
- **Forbidden Outside Scope:** Do NOT alter auth, Session, compaction, or global CSS/Toast/PWA systems (Phase 04).

### Patch Specs (`F-11`, `F-12`, `F-16`)

1. **`F-11` Real Metadata, Clean Empty Filter & Generic Neutral Branding Defaults**
   - **Target:** `src/client/islands/home-repos.tsx:99-123,206-217,438-457`, `src/shared/branding.ts:28-50`, `src/worker/index.ts:99-108,158-167,195-204`
   - **Required Patch:** Derive primary repository language/topics/defaultBranch/license cleanly on server/DB (or from repository tree metadata cached in KV) instead of slug regexes; remove hardcoded `TypeScript`/`Python` dummy dropdown injection when `set.size === 0`; remove hardcoded `"Official open-source repository published by Vib Tools."` fallback; replace hardcoded Vib Tools URLs/emails in `DEFAULT_SITE_BRANDING` (`production` vs `demo`) with neutral self-hosted defaults.

2. **`F-12` Web Repo File Delete / Rename / Binary Upload / Branch-Tag UI & Configurable Author Email**
   - **Target:** `src/worker/git/commitFile.ts`, `src/worker/routes/authRepositories.ts:305,326,421,503`, `src/client/islands/repo-overview-actions.tsx`, `src/client/islands/blob-editor.tsx`
   - **Required Patch:** Extend tree mutation helper (`commitRepositoryFile` -> upsert / delete / rename + binary `Uint8Array` blob support), add `DELETE` / `POST /upload` routes under `/auth/api/repositories/:id/file`, expose UI for file upload / delete / rename and branch/tag creation/switching wired to `/:owner/:repo/admin/refs` (for repo admins), and let authenticated users configure commit email on profile instead of `${authorSlug}@local.dev`.

3. **`F-16` Raw Path Hotlink Guard Fix**
   - **Target:** `src/worker/routes/ui/raw.ts:86-98`
   - **Required Patch:** Allow same-origin requests via `Sec-Fetch-Site: same-origin | none` (direct navigation / new tab) OR matching forwarded host (`x-forwarded-host` / `url.host`), blocking only cross-site `Referer` / `Sec-Fetch-Site: cross-site` hotlinks.

---

## Phase 04 — Component-Only Design System, Global Toast & PWA (`F-13`, `F-14`, `F-15`)

### Scope Lock (`Phase 04`)

- **Allowed Paths:** `src/client/styles/app.css`, `src/client/components/ui/*`, `src/client/components/{header,footer,Sidebar,AdminSettingsLayout,UserSettingsLayout}.tsx`, `src/client/server/document.tsx`, `src/client/islands/*`, `public/` (PWA manifest, service worker, icons), `vite.config.ts`.
- **Forbidden Outside Scope:** Zero changes to Worker API logic, Git protocol, D1/DO schemas, or deploy scripts.

### Patch Specs (`F-13`, `F-14`, `F-15`)

1. **`F-13` Global Toast Notification Provider & Clipboard Feedback**
   - **Required Patch:** Create global `<ToastProvider />` + `showToast({ tone, title, message })` in `src/client/components/ui/toast.tsx` (mounted via shell), replace all silent clipboard `catch {}` (`home-repos.tsx:325`, `RepositoriesSection.tsx:247`, `TokensSection.tsx:112`, `blob-actions.tsx:33`) and raw `window.location.reload()` timers (`useRepoAdminActions.ts:59-61`) with unified original API error/success toasts.

2. **`F-14` Full PWA Installability Support**
   - **Target:** `public/manifest.webmanifest`, `public/sw.js`, `public/icons/*`, `src/client/server/document.tsx:45-83`, `src/client/entries/shell.ts`
   - **Required Patch:** Add real Web App Manifest (`manifest.webmanifest`), static SVG/PNG install icons, offline-first navigation/static-asset Service Worker (`sw.js`), `<link rel="manifest">`, `theme-color`, `apple-touch-icon`, and service worker registration in `shell.ts`.

3. **`F-15` Flat Zero-Radius (`--radius: 0rem`) Design Tokens & Single-Source UI Primitives**
   - **Target:** `src/client/styles/app.css:11,13`, `src/client/components/ui/{button,card,input,badge,confirm-modal}.tsx`, all islands bypassing `ui/*`
   - **Required Patch:** Set exact font stack `"Segoe UI", "Segoe UI Web", system-ui, -apple-system, "Helvetica Neue", sans-serif`; enforce `--radius: 0rem` (replace `rounded-md` / `rounded` / `rounded-full` & `shadow-lg` on global UI primitives, keeping only 1 subtle border token and 2 accent tokens light+dark); migrate inline custom buttons/inputs/modals across islands to `@/client/components/ui`.

---

## Phase 05 — Deploy Pipeline, Secret Hygiene & Bundle Cleanup (`F-20`, `F-21`)

### Scope Lock (`Phase 05`)

- **Allowed Paths:** `scripts/cf-auto-deploy-lib.mjs`, `scripts/cf-auto-deploy.mjs`, `test/cf-auto-deploy.node-test.ts`, `wrangler.paid.jsonc`, `public/assets/aistudio/` (removal), `package.json` (only if script cleanup strictly needed).
- **Forbidden Outside Scope:** Zero edits to application runtime `src/`.

### Patch Specs (`F-20`, `F-21`)

1. **`F-20` Deploy Ordering & Unused Secrets Cleanup**
   - **Target:** `scripts/cf-auto-deploy-lib.mjs:11-15`, `scripts/cf-auto-deploy.mjs:476-511`, `test/cf-auto-deploy.node-test.ts`
   - **Required Patch:** Reduce `REQUIRED_WORKER_SECRETS` to active runtime secrets (`["SESSION_SECRET"]`, removing unused `CREDENTIAL_SECRET` & `ADMIN_BOOTSTRAP_SECRET` — or clarify migration), and run secret reconciliation **before** (or cleanly verified prior to public routing of) `wrangler deploy` so new deployments never boot without `SESSION_SECRET`.

2. **`F-21` Remove Unreferenced `/public/assets/aistudio/` & Fix Prettier Baseline**
   - **Target:** `/public/assets/aistudio/` (`22` unreferenced files), `wrangler.paid.jsonc`
   - **Required Patch:** Remove unreferenced AI Studio design artifacts from `public/assets/aistudio/` so they are not copied into Production `dist/client`, format `wrangler.paid.jsonc`, and verify `npm run format:check` exits `0`.

---

# Cycle 2 — R2 / S3 Storage Workspace (`S-01`–`S-08`, `2026-11-30` Baseline)

Every Cycle 2 patch specification below maps **1:1** to verified findings `S-01`–`S-08` in `notes/STORAGE-FORENSIC-AUDIT-REPORT.md`.  
**Strict Placement Guarantee:** Lives exclusively under Admin Panel **`Workspace`** (`/admin/storage`, `/admin/storage/files`, `/admin/storage/analysis`). `AdminSettingsPage.tsx` and `admin-settings.tsx` MUST remain untouched.

---

## Cycle 2 · Phase 01 — D1 `storage_accounts`, AES-GCM Vault & Zero-Dep S3v4 / R2 Client (`S-01`, `S-02`, `S-03` Core, `S-08`)

### Scope Lock (`Cycle 2 · Phase 01`)

- **Allowed Paths:**
  - `src/shared/storage/accounts.ts` (new)
  - `src/worker/db/d1/schema/storageAccounts.ts` (new), `src/worker/db/d1/schema/index.ts`
  - `drizzle/d1/0004_*.sql`, `drizzle/d1/meta/*` (generated ONLY via `npm run db:generate:d1`)
  - `src/worker/db/d1/bootstrap.ts`
  - `src/worker/db/d1/dal/storageAccounts.ts` (new), `src/worker/db/d1/dal/index.ts`
  - `src/worker/storage/crypto.ts` (new), `src/worker/storage/s3v4.ts` (new), `src/worker/storage/client.ts` (new)
  - `test/storage-accounts.test.ts` (new), `test/storage-s3v4.node-test.ts` (new), `test/d1-schema.worker.test.ts`
- **Forbidden Outside Scope:** Zero edits to HTTP routes (`src/worker/routes/*`), `src/worker/index.ts`, any UI pages/islands/layouts (`src/client/*`), Git DO (`src/worker/do/*`), or deploy scripts (`scripts/*`).

### Exact Code Proofs & Required Patches (`S-01`, `S-02`, `S-03` Core, `S-08`)

1. **`S-01` Schema, Dual Migration/Bootstrap Sync & `drizzle` Journal**
   - **Current Code (`src/worker/db/d1/schema/index.ts:1-12`):** Exports 11 tables ending at `export * from "./patGlobalGrants";`.
   - **Current Code (`drizzle/d1/meta/_journal.json:27-32`):** Ends at `"0003_chief_stellaris"`.
   - **Current Code (`src/worker/db/d1/bootstrap.ts:134-194`):** Seeds `0000`–`0003` and checks `presentCount >= 5` before column upgrades.
   - **Required Patch:**
     - Create `src/worker/db/d1/schema/storageAccounts.ts` with `storage_accounts` (`id`, `name`, `provider` `'r2' | 's3' | 's3-compatible'`, `accessMode` `'private' | 'public' | 'public-write'`, `endpointUrl`, `region`, `bucket`, `basePrefix`, `publicBaseUrl`, `forcePathStyle`, `accessKeyIdEnc`, `secretAccessKeyEnc`, `accessKeyPreview`, `enabled`, `notes`, `lastStatus`, `lastCheckedAt`, `lastLatencyMs`, `lastError`, `createdBy`, `createdAt`, `updatedAt`).
     - Export from `src/worker/db/d1/schema/index.ts`, run `npm run db:generate:d1`, and add `CREATE TABLE IF NOT EXISTS storage_accounts (...)` + `INSERT OR IGNORE INTO "d1_migrations" (name) VALUES ('0004_*.sql')` inside **both** `BOOTSTRAP_STATEMENTS` AND the `presentCount >= 5` upgrade branch in `bootstrap.ts` (`runSchemaCheck`).
     - Add full typed CRUD DAL in `src/worker/db/d1/dal/storageAccounts.ts` (all SQL strictly inside DAL; zero `any`/type assertions).

2. **`S-01` + `S-08` Isolated AES-256-GCM Credential Vault (`src/worker/storage/crypto.ts`)**
   - **Current Code (`src/worker/auth/session.ts:22,73-93,155-173`):** Uses `loadSessionConfig(env)` + `HKDF(SHA-256)` (`info: "goc-browser-session-v1"`) and falls back to `getEphemeralFallbackSecret()` when `SESSION_SECRET` is unset in local dev.
   - **Required Patch:** Implement `sealStorageSecret(env, plaintext)` and `unsealStorageSecret(env, sealed)` using `loadSessionConfig(env)` + `HKDF(SHA-256)` with distinct purpose `info: "goc-storage-credentials-v1"` (`goc_stsec_` prefix). Never throw unhandled errors on `decrypt_failed` (`S-08`): return `{ ok: false, reason: "decrypt_failed" | "missing_session_secret" | "malformed" }` cleanly.

3. **`S-02` + `S-03` Core Zero-Dependency S3v4 / Public-Bucket / Built-in `REPO_BUCKET` Client + SSRF Validator**
   - **Current Code (`package.json:50-63` & `src/worker/git/operations/limits.ts:4-8`):** Zero AWS SDK deps; enforces `MAX_SIMULTANEOUS_CONNECTIONS = 6` and `DEFAULT_SUBREQUEST_BUDGET = 900`.
   - **Required Patch:**
     - `src/shared/storage/accounts.ts`: Canonical types (`StorageAccountSummary`, `BuiltinStorageId = "__builtin_r2__"`), SSRF/URL endpoint validation (`validateStorageEndpointUrl`: rejects loopback `localhost`/`127.*`/`::1`, metadata IPs `169.254.169.254`/`100.100.100.200`/`metadata.google.internal`, embedded credentials, query/hash fragments, private RFC1918 hosts in prod), `normalizeStorageObjectKey`, `isProtectedGitKey`, `isBrandAssetKey`, `maskAccessKeyId`, `formatStorageBytes`.
     - `src/worker/storage/s3v4.ts`: Pure WebCrypto AWS Signature v4 canonical request + SHA-256 payload hash + `HMAC-SHA256` signing (`signS3Request`, `presignS3GetUrl`) and S3 `ListObjectsV2` / S3 Error `<Code>`/`<Message>` XML parser (`domhandler`/`htmlparser2` or strict XML tag parser).
     - `src/worker/storage/client.ts`: Unified driver supporting `__builtin_r2__` (`env.REPO_BUCKET`), external R2, private S3/S3-compatible (path & virtual-hosted styles), and unsigned public S3/R2 buckets (`listObjects`, `headObject`, `getObject`, `putObject`, `deleteObjects`, `createDownloadUrl`, `testStorageConnection`). Every R2/`fetch` call uses `Limiter.run(...)`, `countSubrequest(...)`, and `AbortSignal.timeout(...)`.

---

## Cycle 2 · Phase 02 — Storage Workspace APIs, Analysis Engine & Worker Tests (`S-03` API, `S-04`, `S-05`)

### Scope Lock (`Cycle 2 · Phase 02`)

- **Allowed Paths:**
  - `src/worker/storage/analysis.ts` (new)
  - `src/worker/routes/requestSchemas.ts`
  - `src/worker/routes/adminStorage.ts` (new — API routes first)
  - `src/worker/routes/systemAdmin.ts` (call `registerAdminStorageRoutes` only)
  - `test/admin-storage.worker.test.ts` (new)
- **Forbidden Outside Scope:** Do NOT edit UI components/pages/islands (`src/client/*`), `AdminSettingsPage.tsx`, `admin-settings.tsx`, `src/worker/index.ts`, Git DO/protocol (`src/worker/do/`, `src/worker/git/`), or auth login.

### Exact Code Proofs & Required Patches (`S-03` API, `S-04`, `S-05`)

1. **`S-03` API Storage Accounts & Live Test Connection Routes (`src/worker/routes/adminStorage.ts`)**
   - **Current Auth Pattern (`src/worker/routes/systemAdmin.ts:93-104`):** `requireAdminApiViewer(c)` + `sameOriginViolation(c)` + `safeParseJsonRequest(c.req.raw)`.
   - **Required Patch:** Register:
     - `GET /admin/api/storage/accounts` — returns built-in `__builtin_r2__` summary + all D1 saved accounts with masked key previews + `credentialStatus` (`"ok" | "public" | "key_mismatch" | "missing_secret"`).
     - `POST /admin/api/storage/accounts` — validates via Zod (`requestSchemas.ts`), verifies endpoint SSRF guard, encrypts credentials, stores in D1 (`201`).
     - `PATCH /admin/api/storage/accounts/:accountId` — updates config; preserves existing encrypted `accessKeyId`/`secretAccessKey` when blank, or re-encrypts when updated (`403/400` if targeting `__builtin_r2__`).
     - `DELETE /admin/api/storage/accounts/:accountId` — removes saved account from D1 (blocks `__builtin_r2__`).
     - `POST /admin/api/storage/accounts/test` — runs `testStorageConnection` on either raw unsaved form inputs OR `{ accountId, ...optionalOverrides }` (merging stored decrypted creds if blank), persists `lastStatus`/`lastCheckedAt`/`lastLatencyMs`/`lastError` when testing a saved account, and returns `{ ok, reachable, latencyMs, httpStatus, canList, sampleCount, errorCode, message }`.

2. **`S-04` Files Manager API & `do/` Protection (`src/worker/routes/adminStorage.ts`)**
   - **Current R2 Key Layout (`src/worker/keys.ts:6-34` & `src/worker/branding.ts:33-35`):** `do/<doId>/...` and `site-assets/<slot>`.
   - **Required Patch:** Register:
     - `GET /admin/api/storage/files` (`accountId`, `prefix`, `delimiter`, `q`, `cursor`, `limit`) — lists folders/objects via unified storage driver, tags `isProtectedGitKey` & `isBrandAssetKey`, filters query `q`, returns pagination `cursor`.
     - `GET /admin/api/storage/files/download` (`accountId`, `key`, `mode=stream|presign`) — streams bytes with `Content-Disposition: attachment` + `X-Content-Type-Options: nosniff` (or returns presigned/public URL JSON when `mode=presign`).
     - `POST /admin/api/storage/files/upload` (`multipart/form-data` with `accountId`, `key` / `prefix`, `file`, `overwrite`, `confirmProtected`) — normalizes key, caps upload size (`<= 25 MiB` -> `413`), guesses MIME via `getContentTypeFromName`, blocks overwriting `do/` on `__builtin_r2__` unless confirmed (`409 protected-git-object`), writes object.
     - `DELETE /admin/api/storage/files` (`accountId`, `keys[]`, `confirmProtected`) — blocks deleting any `do/` key on `__builtin_r2__` unless `confirmProtected === true` (`409 protected-git-object` listing protected keys), executes batch delete cleanly.

3. **`S-05` Bounded Storage Analysis & Orphan `do/` Detector (`src/worker/storage/analysis.ts`)**
   - **Current Deletion Pattern (`src/worker/tasks/repositoryDelete.ts:82-112`):** `doId = env.REPO_DO.idFromName(doName).toString()`, iterates `env.REPO_BUCKET.list` while checking `countSubrequest(cacheCtx, 1)`.
   - **Required Patch:** Implement `analyzeStorageAccount(...)` + `GET /admin/api/storage/analysis` (`accountId`, `prefix`, `cursor`, `maxPages` clamped `1..10`):
     - Checks subrequest budget headroom before every page (`countSubrequest`) so Workers never hit `Error 1102`.
     - Aggregates: `scannedObjects`, `scannedBytes`, `truncated`, `nextCursor`, category breakdown (`gitPacks`, `gitLoose`, `siteAssets`, `general`), top-level prefixes, top 20 largest objects, and (for `__builtin_r2__` without custom prefix filter) cross-references `do/<doId>/` against active `listAllRepositoriesWithNamespaces(c.var.db)` (`env.REPO_DO.idFromName(row.repository.doName).toString()`) to list **orphaned `do/` prefixes** with object count and reclaimable bytes.

---

## Cycle 2 · Phase 03 — Admin Workspace 3-Page UI, `wantsJsonErrorResponse` Fix & E2E (`S-06`, `S-07`)

### Scope Lock (`Cycle 2 · Phase 03`)

- **Allowed Paths:**
  - `src/worker/index.ts` (`wantsJsonErrorResponse` regex line `396` ONLY)
  - `src/worker/routes/adminStorage.ts` (add SSR `GET /admin/storage`, `/admin/storage/files`, `/admin/storage/analysis`)
  - `src/shared/admin/panel.ts` (`resolveActiveSidebarItem`)
  - `src/client/components/AdminSettingsLayout.tsx` (add `Workspace` nav group)
  - `src/client/entrypoints.ts`, `src/client/server/registry.tsx`, `src/client/entries/admin-storage-page.ts` (new), `src/client/pages/AdminStoragePage.tsx` (new)
  - `src/client/islands/admin-storage/` (new: `index.tsx`, `AccountsSection.tsx`, `AccountFormModal.tsx`, `FilesManagerSection.tsx`, `AnalysisSection.tsx`, `types.ts`)
  - `src/client/islands/header-menus.tsx` & `src/client/islands/system-admin/index.tsx` (optional compact shortcut link to `/admin/storage`)
  - `test/system-admin.worker.test.ts`, `test/phase04-pwa-ui.worker.test.ts`, `test/admin-panel.test.ts`
- **Forbidden Outside Scope:** `src/client/pages/AdminSettingsPage.tsx`, `src/client/islands/admin-settings.tsx`, `src/worker/routes/admin.ts`, `src/worker/routes/git.ts`, `src/worker/do/repo/*`, `scripts/*`.

### Exact Code Proofs & Required Patches (`S-06`, `S-07`)

1. **`S-07` Anchor Repo-Admin JSON Error Regex (`src/worker/index.ts:396`)**
   - **Current Code (`src/worker/index.ts:396`):**
     ```ts
     /\/admin\/(status|storage|debug-state|compaction|pack-refs|refs-kv|purge)$/.test(pathname);
     ```
   - **Required Patch:** Anchor strictly to repository-scoped admin routes:
     ```ts
     /^\/[^/]+\/[^/]+\/admin\/(status|storage|debug-state|compaction|pack-refs|refs-kv|purge)$/.test(
       pathname
     );
     ```
     so `/:owner/:repo/admin/storage` keeps JSON errors while `/admin/storage` renders HTML SSR error pages cleanly.

2. **`S-06` Dedicated `Workspace` Group in `AdminSettingsLayout` (`src/client/components/AdminSettingsLayout.tsx:15-91`)**
   - **Current Code (`AdminSettingsLayout.tsx:15-91`):** Has `Overview`, `Management`, and `System` (`Instance Settings`, `Security & Policies`). `AdminSettingsSection` does not include storage views.
   - **Required Patch:** Extend `AdminSettingsSection` with `"storage" | "storage-files" | "storage-analysis"`, add **`Workspace`** group in `ADMIN_NAV_GROUPS` (`R2/S3 Accounts` `/admin/storage`, `R2 Files Manager` `/admin/storage/files`, `R2 Analysis` `/admin/storage/analysis`), update `resolveActiveSidebarItem` (`src/shared/admin/panel.ts:582-588`) for `"system-admin-storage"`, `"system-admin-storage-files"`, `"system-admin-storage-analysis"`, register `clientEntrypoints.adminStoragePage`, and wire the 3 SSR views in `src/client/server/registry.tsx` — all without touching `AdminSettingsPage.tsx` or `admin-settings.tsx`.

3. **Compact 3-Page Storage Workspace UI (`src/client/pages/AdminStoragePage.tsx` & `src/client/islands/admin-storage/*`)**
   - Strictly inherits flat `--radius: 0rem`, zero-shadow design tokens (`@/client/components/ui`: `Button`, `Input`, `Badge`, `ConfirmModal`, `ErrorBanner`, `showToast`, `copyToClipboard`).
   - **`/admin/storage` (`AccountsSection` + `AccountFormModal`):** Compact table/cards of built-in `REPO_BUCKET` + external R2/S3 (public & private) accounts; inline Add / Edit / Update / Save / Test Connection / Enable-Disable / Remove buttons; connection status pill/badge + latency + error reason; key mismatch re-entry warning (`S-08`).
   - **`/admin/storage/files` (`FilesManagerSection`):** Account selector, prefix breadcrumb bar + search input, compact table of folders & objects (size, content-type, last modified, `Git-Managed` / `Brand Asset` protection badges), Upload button/modal, Download button, Copy Presigned/Direct URL button, and Remove action with typed `ConfirmModal` guardrail when selecting `do/` Git objects.
   - **`/admin/storage/analysis` (`AnalysisSection`):** Account selector + bounded scan controls (`Scan` / `Continue Next Pages`), health & totals KPI cards (`Scanned Objects`, `Total Size`, `Orphaned Prefixes`), category distribution bars (`Git Packs`, `Git Loose`, `Brand Assets`, `General`), top prefix table, largest objects table, and orphaned `do/` prefix inspector.
