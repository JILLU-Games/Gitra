# 00 · Baseline Freeze & Forensic Documentation Index

**Project:** `git-on-cloudflare` (Gitra) — v`0.1.0` (`package.json`)  
**Freeze Timestamp:** `2026-11-30` (Post-Cycle 1 + `/repositories` Directory + Post-Cycle 2 Storage Workspace)  
**Primary Canonical Report:** `notes/CURRENT-BASELINE-AUDIT-AND-FREEZE.md` (**Start Here**)  
**Freeze Method:** Direct inspection of live source code (`352` files / `63,106` LOC under `src/`), configs, schemas, and executed verification commands (`.git` metadata is absent in this workspace; freeze is anchored by exact file state and test/build outputs).

---

## 1. Frozen Stack & Runtime Configuration

| Layer                         | Frozen Specification (Verified from Source)                                                                                         | Source Reference                                                                            |
| :---------------------------- | :---------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------ |
| **Runtime**                   | Cloudflare Workers (`compatibility_date: 2026-05-13`, `compatibility_flags: ["nodejs_als"]`)                                        | `wrangler.jsonc:10-12`, `wrangler.paid.jsonc:9-10`                                          |
| **Build & Bundling**          | Vite, `@cloudflare/vite-plugin ^1.36.4`, `@tailwindcss/vite ^4.3.0`, React `19.2.6` SSR (`24` views, `19` pages, `16` entries)      | `package.json`, `vite.config.ts:1-34`, `src/client/server/registry.tsx`                     |
| **Web Router**                | Hono `^4.12.18` (`new Hono<AppBindings>({ strict: false })`)                                                                        | `src/worker/index.ts:50`                                                                    |
| **Stateful Repo Authority**   | `RepoDurableObject` (SQLite DO via `drizzle-orm/durable-sqlite`, `drizzle/repo-do/` migrations `0000`–`0003`)                       | `wrangler.jsonc:22-48`, `drizzle-repo-do.config.ts`, `src/worker/do/repo/repoDO.ts`         |
| **Control-Plane DB**          | Cloudflare D1 (`DB`, `12` tables, `migrations_dir: drizzle/d1` `0000`–`0004`, dual-synced in `bootstrap.ts`, Drizzle `^0.45.1`)     | `wrangler.jsonc:59-65`, `src/worker/db/d1/schema/index.ts`, `src/worker/db/d1/bootstrap.ts` |
| **Object & Pack Storage**     | Cloudflare R2 (`REPO_BUCKET`) + Multi-Account Encrypted D1 S3/R2/Public Workspace (`src/worker/storage/*`)                          | `wrangler.jsonc:67-72`, `src/worker/storage/{client,s3v4,crypto,analysis}.ts`               |
| **Route & Branch Cache / RL** | Cloudflare KV (`ROUTES`) + Cache API (`/_cache/refs`, `/_cache/tree`, `/_cache/readme`, etc.)                                       | `wrangler.jsonc:53-58`, `src/worker/routes/git.ts`, `src/worker/auth/rateLimit.ts`          |
| **Background Queue**          | Cloudflare Queues (`REPO_TASKS_QUEUE` producer + `local-repo-maint` consumer, `max_batch_size: 1`, `5` task kinds)                  | `wrangler.jsonc:76-90`, `src/worker/tasks/{types,queue}.ts`                                 |
| **Tiers**                     | Free (`wrangler.jsonc`, `CLOUDFLARE_TIER="free"`) & Paid (`wrangler.paid.jsonc`, `limits.cpu_ms: 300000`, `CLOUDFLARE_TIER="paid"`) | `wrangler.jsonc:102`, `wrangler.paid.jsonc:19-21,92`, `src/worker/common/tier.ts`           |
| **Static Assets**             | Workers Assets (`binding: "ASSETS"`, `directory: "dist/client"`, `html_handling: "none"`)                                           | `wrangler.jsonc:94-98`                                                                      |

---

## 2. Frozen Verification Baseline History & Current Snapshot (`2026-11-30`)

### 2.0 Current Frozen Baseline (`2026-11-30` — Active Starting Point)

| Command                                              | Current Status | Exact Verified Output                                                                                                                                                               |
| :--------------------------------------------------- | :------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run format:check`                               | **PASS**       | `prettier --check .` — `All matched files use Prettier code style!`                                                                                                                 |
| `npm run typecheck`                                  | **PASS**       | `wrangler types --env-file .dev.vars.example && tsc -p test/tsconfig.json --noEmit` (`0` errors)                                                                                    |
| `npm run build` (`compile_applet`)                   | **PASS**       | `vite build` (`dist/client` + SSR Worker bundle compiled cleanly)                                                                                                                   |
| `npm run test` (`vitest.unit.config.ts`)             | **PASS**       | `16` test files passed, `93` tests passed                                                                                                                                           |
| `npx --yes tsx --test test/*.node-test.ts` (`7`)     | **PASS**       | All `7` Node test suites passed (`43` TAP tests/subtests, `0` failed)                                                                                                               |
| `npm run test:auth` (`test/auth.worker.test.ts`)     | **PASS**       | `1` suite passed, `3` tests passed                                                                                                                                                  |
| `test/*.worker.test.ts` (`61` non-auth batched)      | **PASS**       | All `61` non-auth Worker suites passed (`62/62` total Worker suites across `auth` + `24` control-plane/web + `20` protocol/compaction [`99`] + `17` pack [`84`])                    |
| `npm run cf:auto-deploy -- --dry-run`                | **PASS**       | Synthesizes config & `SESSION_SECRET`-only secret reconciliation cleanly                                                                                                            |
| Live Chromium (`playwright-cli` on `localhost:3000`) | **PASS**       | Verified `/admin/storage`, `/admin/storage/files`, `/admin/storage/analysis` (`1440x900` & `390x844`), live `Test`, `R2 Analysis`, `/admin/settings` untouched (`0` console errors) |

### 2.1 Post-Phase 01 Verification Snapshot (`2026-11-26`)

| Command                | Post-Phase 01 Status | Exact Verified Output                                                                                                                                                                   |
| :--------------------- | :------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run typecheck`    | **PASS**             | `wrangler types --env-file .dev.vars.example && tsc -p test/tsconfig.json --noEmit` exited `0`                                                                                          |
| `npm run test`         | **PASS**             | `14` test files passed, `82` tests passed (`vitest.unit.config.ts`)                                                                                                                     |
| `npm run test:auth`    | **PASS**             | `1` test file passed, `3` tests passed (`test/auth.worker.test.ts`)                                                                                                                     |
| `npm run test:workers` | **PASS**             | `58 passed (58)` files, `350 passed (350)` tests (`test/demo-user-mock-repo.worker.test.ts`, `test/auth-production-setup.worker.test.ts`, `test/auth-session.worker.test.ts` all green) |

### 2.2 Post-Phase 02 Verification Snapshot (`2026-11-26`)

| Command                                                                                                                                                                                                                       | Post-Phase 02 Status | Exact Verified Output                                                                           |
| :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------- | :---------------------------------------------------------------------------------------------- |
| `npm run typecheck`                                                                                                                                                                                                           | **PASS**             | `wrangler types --env-file .dev.vars.example && tsc -p test/tsconfig.json --noEmit` exited `0`  |
| `npm run test`                                                                                                                                                                                                                | **PASS**             | `14` test files passed, `82` tests passed (`vitest.unit.config.ts`)                             |
| `npx tsx --test test/cloudflare-tier.node-test.ts`                                                                                                                                                                            | **PASS**             | `5` subtests passed, `0` failed (including `exceedsFreeTierCompactionBudget`)                   |
| `npx vitest run --config vitest.config.ts test/fetch-streaming.worker.test.ts test/streaming-compaction.worker.test.ts test/alarm-cleanup.worker.test.ts test/streaming-receive.worker.test.ts test/info-refs.worker.test.ts` | **PASS**             | `5 passed (5)` files, `51 passed (51)` tests (`F-09`, `F-10`, `F-17`, `F-18`, `F-19` all green) |

### 2.3 Post-Phase 03 Verification Snapshot (`2026-11-26`)

| Command                                                                                                                   | Post-Phase 03 Status | Exact Verified Output                                                                                       |
| :------------------------------------------------------------------------------------------------------------------------ | :------------------- | :---------------------------------------------------------------------------------------------------------- |
| `npm run typecheck`                                                                                                       | **PASS**             | `wrangler types --env-file .dev.vars.example && tsc -p test/tsconfig.json --noEmit` exited `0`              |
| `npm run build`                                                                                                           | **PASS**             | `vite build` exited `0` (`compile_applet`)                                                                  |
| `npm run test`                                                                                                            | **PASS**             | `15` test files passed, `86` tests passed (`vitest.unit.config.ts`, including `test/phase03-logic.test.ts`) |
| `npx --yes tsx --test test/phase04-logic.node-test.ts test/cf-auto-deploy.node-test.ts test/cloudflare-tier.node-test.ts` | **PASS**             | `24` tests passed (`0` failed)                                                                              |
| `npm run test:workers`                                                                                                    | **PASS**             | `59 passed (59)` files, `356 passed (356)` tests (including `test/phase03-web-git.worker.test.ts`)          |

### 2.4 Post-Phase 04 Verification Snapshot (`2026-11-26`)

| Command                                                    | Post-Phase 04 Status | Exact Verified Output                                                                                                                                                                                                                                                         |
| :--------------------------------------------------------- | :------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run typecheck`                                        | **PASS**             | `wrangler types --env-file .dev.vars.example && tsc -p test/tsconfig.json --noEmit` exited `0`                                                                                                                                                                                |
| `npm run build`                                            | **PASS**             | `vite build` (`compile_applet`) exited `0`                                                                                                                                                                                                                                    |
| `npm run test`                                             | **PASS**             | `15` test files passed, `86` tests passed (`vitest.unit.config.ts`)                                                                                                                                                                                                           |
| `npx --yes tsx --test test/phase04-ui-pwa.node-test.ts`    | **PASS**             | `4` subtests passed (`0` failed) — Toast queue, SW bypass, manifest/PNG icons, `--radius: 0rem` CSS tokens                                                                                                                                                                    |
| `npm run test:workers`                                     | **PASS**             | `60 passed (60)` files, `357` tests passed (`test/phase04-pwa-ui.worker.test.ts` + all 59 prior suites green)                                                                                                                                                                 |
| Live Chromium (`playwright-cli` @ `http://localhost:3000`) | **PASS**             | `/manifest.webmanifest`, `/sw.js`, `/icons/icon-{192,512}.png`, `/apple-touch-icon.png` HTTP `200`; `borderRadius: 0px`; `boxShadow: none`; Segoe/Helvetica stack verified; Clone clipboard error toast rendered at `1440x900` & `390x844` (`0` overflow, `0` console errors) |

### 2.5 Post-Phase 05 Final Verification Snapshot (`2026-11-26`)

| Command                                                                                                                                                  | Post-Phase 05 Status | Exact Verified Output                                                                                             |
| :------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------- | :---------------------------------------------------------------------------------------------------------------- |
| `npm run typecheck`                                                                                                                                      | **PASS**             | `wrangler types --env-file .dev.vars.example && tsc -p test/tsconfig.json --noEmit` exited `0`                    |
| `npm run format:check`                                                                                                                                   | **PASS**             | `prettier --check .` — `All matched files use Prettier code style!` (exit `0`)                                    |
| `npm run test`                                                                                                                                           | **PASS**             | `15` test files passed, `86` tests passed (`vitest.unit.config.ts`)                                               |
| `node --test test/cf-auto-deploy.node-test.ts`                                                                                                           | **PASS**             | `10` tests passed (`0` failed) — `SESSION_SECRET`-only, pre-deploy `--secrets-file`, no `aistudio` assets         |
| `npx --yes tsx --test test/cloudflare-tier.node-test.ts test/phase04-ui-pwa.node-test.ts`                                                                | **PASS**             | `10` tests passed (`0` failed)                                                                                    |
| `npm run build`                                                                                                                                          | **PASS**             | `vite build` (`compile_applet`) exited `0`, zero `dist/client/assets/aistudio` bloat                              |
| `npx vitest run --config vitest.config.ts test/phase04-pwa-ui.worker.test.ts test/auth-production-setup.worker.test.ts test/system-admin.worker.test.ts` | **PASS**             | `3 passed (3)` files, `12` tests passed (runtime `src/worker/` untouched since `60/60` `357/357` full suite pass) |

### 2.6 Cycle 2 Pre-Storage Baseline Freeze (`2026-11-30` — Historical Pre-Cycle 2 Snapshot)

| Command                                                                                                                                                             | Snapshot Status              | Exact Verified Output                                                                                                                                                                                        |
| :------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :--------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run format:check`                                                                                                                                              | **PASS**                     | `prettier --check .` — `All matched files use Prettier code style!` (exit `0`)                                                                                                                               |
| `npm run typecheck`                                                                                                                                                 | **PASS**                     | `wrangler types --env-file .dev.vars.example && tsc -p test/tsconfig.json --noEmit` (exit `0`)                                                                                                               |
| `npm run test`                                                                                                                                                      | **PASS**                     | `15` test files passed, `86` tests passed (`vitest.unit.config.ts`)                                                                                                                                          |
| `npx --yes tsx --test test/repositories-directory.node-test.ts test/phase04-ui-pwa.node-test.ts test/cf-auto-deploy.node-test.ts test/cloudflare-tier.node-test.ts` | **PASS**                     | `25` tests, `22` subtests passed (`0` failed)                                                                                                                                                                |
| `npm run build`                                                                                                                                                     | **PASS**                     | `vite build` exited `0` (`dist/client` + Worker bundle clean)                                                                                                                                                |
| `npm run test:workers`                                                                                                                                              | **59/60 (+1 timeout-flake)** | Full parallel run: `59/60` suites (`357/358` tests) pass; `test/phase03-web-git.worker.test.ts` exceeded `5000ms` timeout under parallel `workerd` contention and passes standalone in `2168ms` (`1/1` pass) |

---

## 3. Baseline Freeze Alignment With Forensic Audit Reports

- **Cycle 1 (`notes/PRODUCTION-FORENSIC-AUDIT-REPORT.md`):** All **21 findings (`F-01` through `F-21`)** are **RESOLVED & FROZEN** (`2026-11-26`), and compact `/repositories` directory support is active cleanly.
- **Cycle 2 (`notes/STORAGE-FORENSIC-AUDIT-REPORT.md`):** All **8 findings (`S-01` through `S-08`)** for Admin Panel **`Workspace`** (`/admin/storage`, `/admin/storage/files`, `/admin/storage/analysis`) are **RESOLVED & FROZEN** across Cycle 2 Phases `01`–`03` (`2026-11-30`), keeping `/admin/settings` (`AdminSettingsPage.tsx`) completely separate and untouched.
- **Current Baseline Freeze (`notes/CURRENT-BASELINE-AUDIT-AND-FREEZE.md`):** Ground-up forensic verification (`2026-11-30`) confirms **`0` blocking defects** and freezes **`B-01`–`B-07`** operational/hygiene facts for future work.

---

## 4. `notes/` Master Index

| Document                                         | Role                                                                                                                                       |
| :----------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------- |
| **`notes/CURRENT-BASELINE-AUDIT-AND-FREEZE.md`** | **Canonical Current Baseline (`2026-11-30`) — START HERE** — full live file/schema/route/test inventory, `B-01`–`B-07` constraints & rules |
| `notes/00-BASELINE-FREEZE-AND-INDEX.md`          | **Baseline Freeze & Index** — frozen runtime bindings, verification timeline (`2026-11-26` → `2026-11-30`), and Master Index               |
| `notes/03-PHASE-EXECUTION-LOG.md`                | **Phase Execution Log** — live completion ledger (`Cycle 1: 5/5` + `Cycle 2: 3/3` COMPLETED)                                               |
| `notes/04-ERROR-HANDLING-INVENTORY.md`           | **Error Handling Inventory** — all current error boundaries/codes across Core + Cycle 1 + Cycle 2 Storage Workspace                        |
| `notes/05-ACTUAL-IMPLEMENTATION-STATUS.md`       | **Actual Implementation Tracker** — feature-by-feature truth table (`Working Now`, `Demo-only`, Cycle 1 & Cycle 2 completed backlog)       |
| `notes/01-PRODUCTION-FIX-PATCH-SPEC.md`          | _Archive_ — Exact patch spec & Scope Locks executed in Cycle 1 & Cycle 2                                                                   |
| `notes/02-PHASED-UPDATE-ROADMAP.md`              | _Archive_ — Phased execution roadmap executed in Cycle 1 & Cycle 2                                                                         |
| `notes/STORAGE-FORENSIC-AUDIT-REPORT.md`         | _Archive_ — Cycle 2 R2/S3 Storage Forensic Audit (`S-01`–`S-08`, all resolved)                                                             |
| `notes/PRODUCTION-FORENSIC-AUDIT-REPORT.md`      | _Archive_ — Cycle 1 Production Readiness Forensic Audit (`F-01`–`F-21`, all resolved)                                                      |
| `notes/FORENSIC-PRODUCTION-AUDIT-REPORT.md`      | _Archive (Early Pre-Cycle 1)_ — Initial `BUG-NEW-01`–`12` diagnostic snapshot (all resolved)                                               |
