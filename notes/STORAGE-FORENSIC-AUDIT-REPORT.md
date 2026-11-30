# 001 · R2 / S3 Storage Workspace — Forensic Audit & Scope-Lock Report

**Audit Type:** Pre-Implementation Deep Source-Code Forensic Audit (Cycle 2 Baseline)  
**Target Feature:** Admin Panel → **Workspace** → **R2/S3 Storage Management** (3 Dedicated Pages: `R2/S3 Accounts List`, `R2/S3 Files Manager`, `R2/S3 Analysis`)  
**Strict Architectural Constraint:** Lives under Admin Panel **`Workspace`** sidebar group (`/admin/storage`, `/admin/storage/files`, `/admin/storage/analysis`) — strictly separate from Instance Settings (`/admin/settings`, `AdminSettingsPage.tsx`, `AdminSettingsIsland`). Zero breakage to existing Git, Auth, D1, UI, PWA, or `/repositories` features.

---

## 1. Executive Summary

- **Cycle 1 Status (Verified Resolved):** All `21 / 21` findings (`F-01`–`F-21`) in `notes/PRODUCTION-FORENSIC-AUDIT-REPORT.md` are resolved across Phases `01`–`05`, plus the compact `/repositories` directory (`src/worker/index.ts:229-330`, `src/client/pages/RepositoriesPage.tsx`, `src/client/islands/repositories-directory.tsx`, `src/shared/repositories.ts`).
- **Cycle 2 Verified Findings:** **8 Findings (`S-01` through `S-08`)** — `1 Critical`, `3 High`, `3 Medium`, `1 Low` — representing concrete storage, crypto, protocol, route-collision, and Workers-budget gaps that MUST be engineered in **3 strictly scope-locked phases** (`Cycle 2 · Phase 01` → `Phase 02` → `Phase 03`).
- **Pre-Implementation Live Baseline Commands Verified:**
  - `npm run format:check`: **PASS** (`All matched files use Prettier code style!`)
  - `npm run typecheck`: **PASS** (`wrangler types --env-file .dev.vars.example && tsc -p test/tsconfig.json --noEmit`, `0` errors)
  - `npm run test` (`vitest.unit.config.ts`): **PASS** (`15` suites, `86` tests)
  - `npm run build` (`vite build`): **PASS** (`0` errors)
  - Node tests (`repositories-directory`, `phase04-ui-pwa`, `cf-auto-deploy`, `cloudflare-tier`): **PASS** (`25` tests, `22` subtests)
  - `npm run test:workers`: **`59 / 60` suites (`357 / 358` tests) PASS in full parallel run** (`test/phase03-web-git.worker.test.ts` hit Vitest's default `5000ms` timeout at `5012ms` under parallel `workerd` CPU contention; passes cleanly standalone in `2168ms` -> `60 / 60` functionally green)

---

## 2. Verified Forensic Findings (`S-01`–`S-08`)

### `S-01` [Critical] Missing `storage_accounts` D1 Table, Dual Migration/Bootstrap Sync & Credential-at-Rest Vault

- **Evidence:**
  - `src/worker/db/d1/schema/index.ts:1-12` (currently 11 canonical D1 tables ending at `patGlobalGrants`):
    ```ts
    export * from "./users";
    export * from "./namespaces";
    export * from "./namespaceMemberships";
    export * from "./namespaceDirectoryMeta";
    export * from "./namespaceProfileMeta";
    export * from "./repositories";
    export * from "./repositoryMeta";
    export * from "./personalAccessTokens";
    export * from "./patNamespaceGrants";
    export * from "./patRepoGrants";
    export * from "./patGlobalGrants";
    ```
  - `drizzle/d1/meta/_journal.json:27-32` stops at `0003_chief_stellaris`.
  - `src/worker/db/d1/bootstrap.ts:134-194` registers migrations `0000`–`0003` AND uses `presentCount >= 5` in `runSchemaCheck(db)` to apply inline column/table upgrades on already-initialized D1 databases.
  - `test/d1-schema.worker.test.ts:183-308` asserts canonical D1 table counts and checks `bootstrap.ts` statements against an empty D1 stub.
  - `src/worker/auth/session.ts:22,73-93`:
    ```ts
    const SESSION_PURPOSE = "goc-browser-session-v1";
    ...
    async function deriveSessionKey(secret: string): Promise<CryptoKey> {
      const baseKey = await crypto.subtle.importKey(
        "raw",
        textEncoder.encode(secret),
        { name: "HKDF" },
        false,
        ["deriveKey"]
      );
      return crypto.subtle.deriveKey(
        {
          name: "HKDF",
          hash: "SHA-256",
          salt: new Uint8Array(0),
          info: textEncoder.encode(SESSION_PURPOSE),
        },
        baseKey,
        { name: "AES-GCM", length: AES_KEY_BIT_LENGTH },
        false,
        ["encrypt", "decrypt"]
      );
    }
    ```
  - `scripts/cf-auto-deploy-lib.mjs:11` restricts `REQUIRED_WORKER_SECRETS` strictly to `["SESSION_SECRET"]`.
- **Impact:**
  1. Adding a Drizzle schema + SQL migration `0004_*.sql` alone would fail on already-bootstrapped Live Preview / Dev D1 databases unless `src/worker/db/d1/bootstrap.ts` ALSO adds `CREATE TABLE IF NOT EXISTS storage_accounts` + `0004_*.sql` to both `BOOTSTRAP_STATEMENTS` AND the `presentCount >= 5` upgrade block in `runSchemaCheck`.
  2. Storing S3/R2 `accessKeyId` and `secretAccessKey` plaintext in D1 violates secret hygiene; introducing a new required Worker secret would regress `F-20`. Deriving an isolated AES-256-GCM key via `HKDF(SHA-256)` from `loadSessionConfig(env)` with distinct `info: "goc-storage-credentials-v1"` provides encrypted-at-rest secret storage with zero extra deployment secrets.

---

### `S-02` [High] No Zero-Dependency S3v4 / Public-Bucket / Built-in `REPO_BUCKET` Unified Storage Driver

- **Evidence:**
  - `package.json:50-63` contains zero AWS SDK packages (`domhandler`, `drizzle-orm`, `highlight.js`, `hono`, `htmlparser2`, `lucide-react`, `marked`, `openid-client`, `pako`, `react`, `react-dom`, `zod`). `@aws-sdk/client-s3` would bloat Worker bundle size and slow cold starts.
  - `src/worker/git/operations/limits.ts:4-8`:
    ```ts
    export const MAX_SIMULTANEOUS_CONNECTIONS = 6; // Cloudflare per-request connection limit
    export const DEFAULT_SUBREQUEST_BUDGET = 900; // soft budget before hard cap (~1000)

    export type Limiter = { run<T>(label: string, fn: () => Promise<T>): Promise<T> };
    ```
- **Impact:** All three Storage pages (`Accounts`, `Files Manager`, `Analysis`) require one unified driver interface supporting:
  1. **Built-in R2 (`__builtin_r2__`)** wired directly to `env.REPO_BUCKET` (always available, read-only account settings, non-deletable, never leaks creds).
  2. **External Cloudflare R2** (`https://<accountId>.r2.cloudflarestorage.com`, region `"auto"`, SigV4 signed).
  3. **Private S3 / S3-compatible** (AWS S3, MinIO, Wasabi, Backblaze B2, DigitalOcean Spaces; supports `path-style` vs `virtual-hosted` addressing, custom region, optional session token / SigV4 headers + Presigned `GET` URL generation).
  4. **Public S3 / Public R2 buckets** (`accessMode: "public"` or `"public-write"`): unsigned HTTP `GET ?list-type=2` / `HEAD` / `GET` / direct object links without requiring keys, returning helpful diagnostics (`403 AccessDenied` / directory listing disabled vs missing object) cleanly.
  - Every `env.REPO_BUCKET.*` and external `fetch(...)` call MUST go through `Limiter.run(...)` (`MAX_SIMULTANEOUS_CONNECTIONS = 6`), decrement `countSubrequest(cacheCtx, 1)`, and apply explicit `AbortSignal.timeout(...)` so remote hangs cannot exhaust Workers wall time.

---

### `S-03` [High] No SSRF Endpoint Validator or Pre-Save / Post-Save Connection Diagnostics

- **Evidence:** Existing URL validators (`src/shared/branding.ts`, `src/worker/routes/requestSchemas.ts`) do not guard custom server-initiated S3 HTTP requests against SSRF / metadata endpoints.
- **Impact:** Since admins can add custom S3/R2 endpoints and execute live **Test Connection** requests from the Worker (`POST /admin/api/storage/accounts/test`), unvalidated URLs risk SSRF into cloud metadata IPs (`169.254.169.254`, `100.100.100.200`, `metadata.google.internal`), loopback (`localhost`, `127.0.0.1`, `::1`), embedded URL credentials (`user:pass@`), or malformed endpoint paths. Furthermore:
  - **Pre-save Test Connection:** Must accept unsaved modal inputs (`provider`, `endpointUrl`, `region`, `bucket`, `accessMode`, `forcePathStyle`, `accessKeyId`, `secretAccessKey`) OR merge edited fields with decrypted saved keys when testing an existing account whose secret fields were left blank (`"leave blank to keep existing secret"`).
  - Must measure round-trip latency (`latencyMs`), verify TCP/TLS reachability, test `HeadBucket` / `ListObjectsV2(max-keys=1)`, detect XML S3 error codes (`SignatureDoesNotMatch`, `InvalidAccessKeyId`, `NoSuchBucket`, `AccessDenied`), and persist `lastStatus`, `lastCheckedAt`, and `lastError` cleanly for saved accounts.

---

### `S-04` [High] No Files Manager API or Git `do/` Object Protection Guardrail on Built-in `REPO_BUCKET`

- **Evidence:**
  - `src/worker/keys.ts:6-34`:
    ```ts
    export function doPrefix(doId: string): string {
      return `do/${doId}`;
    }
    export function r2LooseKey(prefix: string, oid: string): string {
      return `${prefix}/objects/loose/${oid}`;
    }
    export function r2PackKey(prefix: string, name: string): string {
      return `${prefix}/objects/pack/${name}`;
    }
    ```
  - `src/worker/branding.ts:33-35`:
    ```ts
    export function siteBrandingAssetR2Key(slot: SiteBrandingAssetSlot): string {
      return `site-assets/${slot}`;
    }
    ```
  - `src/shared/web/mime.ts:6-31` already provides `getContentTypeFromName`, and `src/shared/web/validation.ts:21-25` provides `isValidPath` (control-char/NUL check).
- **Impact:** Deleting or overwriting `do/<doId>/objects/pack/*.pack|*.idx|*.refs` or `do/<doId>/objects/loose/*` inside `__builtin_r2__` corrupts live Git repositories. Files Manager MUST:
  - Classify keys (`isProtectedGitKey`: `key.startsWith("do/")`, plus `isBrandAssetKey`: `key.startsWith("site-assets/")`).
  - Block deletion or overwrite of `do/` keys on `__builtin_r2__` with `409 { ok: false, reason: "protected-git-object" }` unless `confirmProtected === true` is explicitly submitted after typed modal confirmation.
  - Sanitize keys (`normalizeStorageObjectKey`: strip leading `/`, reject `..` traversal, NUL, and control characters) and support folder-prefix navigation (`delimiter="/"`), search query filtering, streaming upload with safe size cap (e.g., `25 MiB` body guard for Worker memory safety), attachment download (`Content-Disposition: attachment` + `X-Content-Type-Options: nosniff`), presigned temporary GET URLs for external private R2/S3 accounts, and safe single/batch deletion.

---

### `S-05` [Medium] No Bounded Storage Analysis Engine or Orphaned `do/` Prefix Detector

- **Evidence:**
  - `src/worker/tasks/repositoryDelete.ts:82-112` deletes `env.REPO_BUCKET.list({ prefix: doPrefix(doId), cursor })` when a repo is removed, checking `countSubrequest(cacheCtx, 1)` on every page.
  - Interrupted queue deletes or historical pre-cleanup state can leave orphaned `do/<doId>/...` trees in `REPO_BUCKET`.
  - No admin analytics endpoint exists to summarize object count, byte footprint, prefix distribution, file category sizes, or orphaned `do/` prefixes without hitting Cloudflare's `1000`-subrequest limit (`Error 1102` / hang on large buckets).
- **Impact:** `Analysis` page must execute a **bounded paginated scan** (e.g., `maxPages` capped `1..10`, tracking `countSubrequest` with strict headroom reserve e.g. `100` remaining, returning `truncated: true`, `nextCursor`, `scannedObjects`, `scannedBytes`) so huge S3/R2 buckets never overload the Worker, while offering incremental **"Continue Scan"** pagination in the UI. For `__builtin_r2__`, compare discovered `do/<doId>/` prefixes against active `repositories` rows via `env.REPO_DO.idFromName(row.doName).toString()` to highlight **orphaned `do/` prefixes** with exact reclaimable bytes.

---

### `S-06` [Medium] Strict Admin Workspace Navigation Separation (`Workspace` Group, NOT Settings)

- **Evidence:**
  - `src/client/components/AdminSettingsLayout.tsx:15-91`:
    ```ts
    export type AdminSettingsSection =
      "overview" | "users" | "repositories" | "tokens" | "settings" | "security";
    ...
    const ADMIN_NAV_GROUPS: readonly NavGroup[] = [
      { heading: "Overview", items: [...] },
      { heading: "Management", items: [...] },
      { heading: "System", items: [
        { key: "settings", label: "Instance Settings", href: "/admin/settings", icon: SlidersHorizontal },
        { key: "security", label: "Security & Policies", href: "/admin/security", icon: ShieldCheck },
      ] },
    ];
    ```
  - `src/client/pages/AdminSettingsPage.tsx:48-63` mounts `<AdminSettingsIsland />` (`Site Branding`) + read-only instance status inside `active="settings"`.
  - `src/shared/admin/panel.ts:569-593`:
    ```ts
    export function resolveActiveSidebarItem(currentView?: string): SidebarNavKey | null {
      ...
      case "system-admin":
      case "system-admin-repositories":
      case "system-admin-tokens":
      case "system-admin-settings":
      case "system-admin-security":
        return "admin";
    ```
  - `public/sw.js:11-21` already includes `"/admin/"` in `BYPASS_PREFIXES` so service worker caching never interferes with admin storage pages or binary uploads/downloads.
- **Impact:** User explicitly required:
  - _"Egulo settings kono, settings model er moddhe na, egulo thakbe, Task/Workspace er moddhe"_
  - Adding a dedicated **`Workspace`** group to `ADMIN_NAV_GROUPS` in `AdminSettingsLayout.tsx` containing 3 separate links (`/admin/storage` → `R2/S3 Accounts`, `/admin/storage/files` → `R2 Files Manager`, `/admin/storage/analysis` → `R2 Analysis`) and registering 3 matching SSR views (`system-admin-storage`, `system-admin-storage-files`, `system-admin-storage-analysis`) keeps `AdminSettingsPage.tsx` and `admin-settings.tsx` **100% untouched** while highlighting `Admin Panel` in the main left sidebar (`resolveActiveSidebarItem`).

---

### `S-07` [Low — Live Route Regex Bug] `wantsJsonErrorResponse` Wrongly Matches SSR HTML `/admin/storage`

- **Evidence (`src/worker/index.ts:387-399`):**
  ```ts
  function wantsJsonErrorResponse(c: AppContext): boolean {
    const pathname = new URL(c.req.url).pathname;
    if (
      pathname.includes("/api/") ||
      pathname.includes("/commits/fragments/") ||
      /\/commit\/[^/]+\/diff$/.test(pathname) ||
      pathname.endsWith("/info/refs") ||
      pathname.endsWith("/git-upload-pack") ||
      pathname.endsWith("/git-receive-pack") ||
      /\/admin\/(status|storage|debug-state|compaction|pack-refs|refs-kv|purge)$/.test(pathname)
    ) {
      return true;
    }
  ```
- **Impact:** Line `396` matches **both** the repo-scoped JSON debug endpoint `/:owner/:repo/admin/storage` (`src/worker/routes/admin.ts`) **and** the new Admin Workspace HTML SSR route `/admin/storage`! If an unexpected error occurs while rendering `GET /admin/storage`, `app.onError` would return raw JSON instead of the HTML Error Page unless anchored cleanly to `^\/[^/]+\/[^/]+\/admin\/(status|storage|debug-state|compaction|pack-refs|refs-kv|purge)$` (preserving exact behavior for `/:owner/:repo/admin/storage` while protecting `/admin/storage` HTML SSR).

---

### `S-08` [Medium] Local Dev Ephemeral `SESSION_SECRET` Key Rotation Hazard

- **Evidence (`src/worker/auth/session.ts:144-173`):**
  ```ts
  let ephemeralFallbackSecret: string | null = null;

  function getEphemeralFallbackSecret(): string {
    if (!ephemeralFallbackSecret) {
      ephemeralFallbackSecret = base64UrlEncode(randomBytes(32));
    }
    return ephemeralFallbackSecret;
  }
  ...
  if (env.SESSION_SECRET === undefined) {
    if (isProductionRuntime(env)) {
      return { ok: false, reason: "missing_session_secret" };
    }
    return { ok: true, secret: getEphemeralFallbackSecret() };
  }
  ```
- **Impact:** In local dev without `.dev.vars` `SESSION_SECRET`, every Worker isolate restart rotates `ephemeralFallbackSecret`. Any saved `storage_accounts` row encrypted in a previous dev run will fail AES-GCM decryption on restart.
- **Required Safeguard:** `src/worker/storage/crypto.ts` MUST NOT throw unhandled exceptions (HTTP `500`) on `decrypt_failed`. Instead, return tagged union `{ ok: false, reason: "decrypt_failed" | "missing_session_secret" }`, mark `credentialStatus: "key_mismatch"` in `GET /admin/api/storage/accounts`, log `storage:credential-decrypt-failed`, and show a clean inline badge + prompt in the UI allowing the admin to re-save the secret key or configure a persistent `SESSION_SECRET`.

---

## 3. Exact Cycle 2 Scope Locks (Zero Cross-Phase Drift)

### Cycle 2 · Phase 01 — Data Layer, Encryption Vault & Zero-Dep S3v4 / R2 Client (`S-01`, `S-02`, `S-03` Core, `S-08`)

- **Allowed Files:**
  - `src/shared/storage/accounts.ts` (new)
  - `src/worker/db/d1/schema/storageAccounts.ts` (new), `src/worker/db/d1/schema/index.ts`
  - `drizzle/d1/0004_*.sql` + `drizzle/d1/meta/*` (generated via `npm run db:generate:d1`)
  - `src/worker/db/d1/bootstrap.ts`
  - `src/worker/db/d1/dal/storageAccounts.ts` (new), `src/worker/db/d1/dal/index.ts`
  - `src/worker/storage/crypto.ts` (new), `src/worker/storage/s3v4.ts` (new), `src/worker/storage/client.ts` (new)
  - Tests: `test/storage-s3v4.node-test.ts`, `test/storage-accounts.test.ts`, `test/d1-schema.worker.test.ts`
- **Forbidden Outside Scope:** Do NOT edit any route files (`src/worker/routes/*`), `src/worker/index.ts`, any client pages/islands (`src/client/*`), or Settings (`AdminSettingsPage.tsx`, `admin-settings.tsx`).

### Cycle 2 · Phase 02 — Storage Workspace APIs, Files Manager, Bounded Analysis & Worker Tests (`S-03` API, `S-04`, `S-05`)

- **Allowed Files:**
  - `src/worker/storage/analysis.ts` (new)
  - `src/worker/routes/requestSchemas.ts`
  - `src/worker/routes/adminStorage.ts` (new)
  - `src/worker/routes/systemAdmin.ts` (import & invoke `registerAdminStorageRoutes` only)
  - Tests: `test/admin-storage.worker.test.ts` (new)
- **Forbidden Outside Scope:** Do NOT edit `AdminSettingsPage.tsx`, `admin-settings.tsx`, Git protocol/DO compaction (`src/worker/git/`, `src/worker/do/`), auth login/cookies, or CSS tokens.

### Cycle 2 · Phase 03 — Admin Workspace 3-Page UI, `wantsJsonErrorResponse` Fix & E2E Verification (`S-06`, `S-07`)

- **Allowed Files:**
  - `src/worker/index.ts` (`wantsJsonErrorResponse` regex anchor on line `396` ONLY)
  - `src/worker/routes/adminStorage.ts` (SSR GET `/admin/storage`, `/admin/storage/files`, `/admin/storage/analysis` handlers if kept alongside API routes)
  - `src/shared/admin/panel.ts` (`resolveActiveSidebarItem`)
  - `src/client/components/AdminSettingsLayout.tsx` (add `Workspace` nav group)
  - `src/client/entrypoints.ts`, `src/client/server/registry.tsx`, `src/client/entries/admin-storage-page.ts` (new)
  - `src/client/pages/AdminStoragePage.tsx` (new)
  - `src/client/islands/admin-storage/` (new: `index.tsx`, `AccountsSection.tsx`, `AccountFormModal.tsx`, `FilesManagerSection.tsx`, `AnalysisSection.tsx`, `types.ts`)
  - `src/client/islands/system-admin/index.tsx` & `src/client/islands/header-menus.tsx` (optional clean Workspace storage shortcut link only)
  - Tests: `test/system-admin.worker.test.ts`, `test/phase04-pwa-ui.worker.test.ts`, `test/error-handling.test.ts` (or UI unit test for `resolveActiveSidebarItem`)
- **Explicit Permanently Forbidden Paths (All Phases):** `src/client/pages/AdminSettingsPage.tsx`, `src/client/islands/admin-settings.tsx`, `src/worker/routes/admin.ts`, `src/worker/routes/git.ts`, `src/worker/do/repo/*`, `scripts/cf-auto-deploy*.mjs`.
