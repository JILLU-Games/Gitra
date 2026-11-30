import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";

import { createDb } from "@/worker/db/d1/client";
import { ensureD1Schema } from "@/worker/db/d1/bootstrap";
import {
  claimNamespace,
  deleteStorageAccountById,
  findStorageAccountById,
  findNamespaceBySlug,
  findNamespaceDirectoryMeta,
  findPatByPrefix,
  findPatGlobalGrant,
  findRepositoryByDoName,
  findUserByTesseraSub,
  getNamespaceProfileMeta,
  getRepositoryMeta,
  insertMembershipIfMissing,
  insertPatGlobalGrant,
  insertPatWithGrants,
  insertRepositoryIfNew,
  insertStorageAccount,
  insertUserIfNew,
  listNamespacesForUser,
  listPatsForUser,
  listRepositoriesForNamespace,
  listRepositoriesForUser,
  listStorageAccounts,
  revokePatById,
  updateStorageAccount,
  updateStorageAccountCheckStatus,
  upsertNamespaceDirectoryMeta,
  upsertNamespaceProfileMeta,
  upsertRepositoryMeta,
} from "@/worker/db/d1/dal";

import { readAppD1Migrations } from "./util/d1Migrations";

beforeAll(async () => {
  await applyD1Migrations(env.DB, readAppD1Migrations());
});

describe("D1 schema + DAL round-trips", () => {
  it("inserts a user and reads it back by tessera_sub", async () => {
    const db = createDb(env.DB);
    const now = Date.now();
    const inserted = await insertUserIfNew(db, {
      id: "user-1",
      tesseraSub: "sub-1",
      createdAt: now,
    });
    expect(inserted?.id).toBe("user-1");
    const found = await findUserByTesseraSub(db, "sub-1");
    expect(found?.id).toBe("user-1");
    // Insert with same `tessera_sub` is a no-op (returns undefined).
    const dup = await insertUserIfNew(db, {
      id: "user-1-dup",
      tesseraSub: "sub-1",
      createdAt: now + 1,
    });
    expect(dup).toBeUndefined();
  });

  it("claims a namespace then refuses a duplicate slug", async () => {
    const db = createDb(env.DB);
    const now = Date.now();
    await insertUserIfNew(db, { id: "user-ns", tesseraSub: "sub-ns", createdAt: now });
    const claimed = await claimNamespace(db, {
      id: "ns-1",
      slug: "alice",
      createdBy: "user-ns",
      createdAt: now,
    });
    expect(claimed?.id).toBe("ns-1");
    const taken = await claimNamespace(db, {
      id: "ns-1-dup",
      slug: "alice",
      createdBy: "user-ns",
      createdAt: now,
    });
    expect(taken).toBeUndefined();
    expect((await findNamespaceBySlug(db, "alice"))?.id).toBe("ns-1");
  });

  it("inserts membership, lists namespaces for user, then repository listing", async () => {
    const db = createDb(env.DB);
    const now = Date.now();
    await insertUserIfNew(db, { id: "user-r", tesseraSub: "sub-r", createdAt: now });
    await claimNamespace(db, {
      id: "ns-r",
      slug: "rachel",
      createdBy: "user-r",
      createdAt: now,
    });
    await insertMembershipIfMissing(db, {
      namespaceId: "ns-r",
      userId: "user-r",
      createdAt: now,
    });
    expect((await listNamespacesForUser(db, "user-r")).map((n) => n.slug)).toEqual(["rachel"]);
    const created = await insertRepositoryIfNew(db, {
      id: "repo-1",
      namespaceId: "ns-r",
      createdBy: "user-r",
      slug: "site",
      doName: "rachel/site",
      visibility: "public",
      createdAt: now,
      updatedAt: now,
    });
    expect(created?.id).toBe("repo-1");
    // Replay: ON CONFLICT DO NOTHING returns undefined.
    const replay = await insertRepositoryIfNew(db, {
      id: "repo-1-dup",
      namespaceId: "ns-r",
      createdBy: "user-r",
      slug: "site",
      doName: "rachel/site",
      visibility: "public",
      createdAt: now + 1,
      updatedAt: now + 1,
    });
    expect(replay).toBeUndefined();
    expect((await findRepositoryByDoName(db, "rachel/site"))?.id).toBe("repo-1");
    const createdLater = await insertRepositoryIfNew(db, {
      id: "repo-2",
      namespaceId: "ns-r",
      createdBy: "user-r",
      slug: "api",
      doName: "rachel/api",
      visibility: "public",
      createdAt: now + 2,
      updatedAt: now + 2,
    });
    expect(createdLater?.id).toBe("repo-2");
    const list = await listRepositoriesForUser(db, "user-r");
    expect(list.map((entry) => entry.repository.slug)).toEqual(["api", "site"]);
    expect(list[0]?.namespace.slug).toBe("rachel");
    const namespaceList = await listRepositoriesForNamespace(db, "ns-r", null);
    expect(namespaceList.map((entry) => entry.slug)).toEqual(["api", "site"]);
  });

  it("inserts a PAT with grants and revokes it via the result-union DAL", async () => {
    const db = createDb(env.DB);
    const now = Date.now();
    await insertUserIfNew(db, { id: "user-p", tesseraSub: "sub-p", createdAt: now });
    await claimNamespace(db, {
      id: "ns-p",
      slug: "patowner",
      createdBy: "user-p",
      createdAt: now,
    });
    await insertMembershipIfMissing(db, {
      namespaceId: "ns-p",
      userId: "user-p",
      createdAt: now,
    });
    await insertPatWithGrants(db, {
      pat: {
        id: "pat-1",
        userId: "user-p",
        name: "ci",
        prefix: "goc_aaaaaaaa",
        hash: "hash-aaaaaaaa",
        createdAt: now,
        expiresAt: null,
        revokedAt: null,
        lastUsedAt: null,
      },
      namespaceGrants: [{ patId: "pat-1", namespaceId: "ns-p", level: "pull" }],
      repoGrants: [],
    });
    expect((await findPatByPrefix(db, "goc_aaaaaaaa"))?.id).toBe("pat-1");
    expect((await listPatsForUser(db, "user-p")).map((row) => row.id)).toEqual(["pat-1"]);
    // Cross-user revoke fails closed.
    expect(await revokePatById(db, "pat-1", "user-r", now + 1)).toEqual({
      ok: false,
      reason: "not-owner",
    });
    expect(await revokePatById(db, "pat-1", "user-p", now + 2)).toEqual({ ok: true });
    // Re-revoke is reported as already-revoked.
    expect(await revokePatById(db, "pat-1", "user-p", now + 3)).toEqual({
      ok: false,
      reason: "already-revoked",
    });
  });

  it("provisions all 11 canonical tables cleanly via Drizzle migrations and bootstrap", async () => {
    const tableRows = await env.DB.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
    ).all<{ name: string }>();
    const tableNames = (tableRows.results ?? []).map((row) => row.name);

    expect(tableNames).toEqual(
      expect.arrayContaining([
        "d1_migrations",
        "namespace_directory_meta",
        "namespace_memberships",
        "namespace_profile_meta",
        "namespaces",
        "pat_global_grants",
        "pat_namespace_grants",
        "pat_repo_grants",
        "personal_access_tokens",
        "repositories",
        "repository_meta",
        "storage_accounts",
        "users",
      ])
    );

    const db = createDb(env.DB);
    const now = Date.now();
    await insertUserIfNew(db, { id: "user-meta", tesseraSub: "sub-meta", createdAt: now });
    await claimNamespace(db, {
      id: "ns-meta",
      slug: "metaowner",
      createdBy: "user-meta",
      createdAt: now,
    });
    await insertRepositoryIfNew(db, {
      id: "repo-meta",
      namespaceId: "ns-meta",
      createdBy: "user-meta",
      slug: "app",
      doName: "metaowner/app",
      visibility: "public",
      createdAt: now,
      updatedAt: now,
    });

    await upsertNamespaceDirectoryMeta(env.DB, "ns-meta", {
      displayName: "Meta Owner",
      role: "member",
      status: "active",
      now,
    });
    expect((await findNamespaceDirectoryMeta(env.DB, "ns-meta"))?.display_name).toBe("Meta Owner");

    await upsertNamespaceProfileMeta(env.DB, "ns-meta", {
      bio: "Hello",
      location: "Edge",
      website: "https://example.com",
      now,
    });
    expect(await getNamespaceProfileMeta(env.DB, "ns-meta")).toEqual({
      bio: "Hello",
      location: "Edge",
      website: "https://example.com",
      commitEmail: "",
    });

    await upsertRepositoryMeta(env.DB, "repo-meta", {
      description: "Flagship",
      pinned: true,
      homePinned: true,
      now,
    });
    expect(await getRepositoryMeta(env.DB, "repo-meta")).toEqual({
      description: "Flagship",
      pinned: true,
      homePinned: true,
    });

    await insertPatWithGrants(db, {
      pat: {
        id: "pat-global-schema",
        userId: "user-meta",
        name: "global-ci",
        prefix: "goc_bbbbbbbb",
        hash: "hash-bbbbbbbb",
        createdAt: now,
        expiresAt: null,
        revokedAt: null,
        lastUsedAt: null,
      },
      namespaceGrants: [],
      repoGrants: [],
    });
    await insertPatGlobalGrant(env.DB, {
      patId: "pat-global-schema",
      level: "push",
      createdAt: now,
    });
    expect((await findPatGlobalGrant(env.DB, "pat-global-schema"))?.level).toBe("push");

    // Verify storage_accounts CRUD round-trip
    const insertedStorage = await insertStorageAccount(db, {
      id: "st_01",
      name: "Backup R2",
      provider: "r2",
      accessMode: "private",
      endpointUrl: "https://acct.r2.cloudflarestorage.com",
      region: "auto",
      bucket: "backups",
      basePrefix: "git/",
      publicBaseUrl: "",
      forcePathStyle: true,
      accessKeyIdEnc: "goc_stsec_key",
      secretAccessKeyEnc: "goc_stsec_sec",
      accessKeyPreview: "AKIA...1234",
      enabled: true,
      notes: "Nightly backup",
      lastStatus: "untested",
      lastCheckedAt: null,
      lastLatencyMs: null,
      lastError: "",
      createdBy: "user-meta",
      createdAt: now,
      updatedAt: now,
    });
    expect(insertedStorage?.id).toBe("st_01");
    expect((await findStorageAccountById(db, "st_01"))?.bucket).toBe("backups");
    expect((await listStorageAccounts(db)).map((r) => r.id)).toContain("st_01");

    const updatedStorage = await updateStorageAccount(db, "st_01", {
      name: "Backup R2 Primary",
      updatedAt: now + 10,
    });
    expect(updatedStorage?.name).toBe("Backup R2 Primary");

    const checkedStorage = await updateStorageAccountCheckStatus(db, "st_01", {
      lastStatus: "connected",
      lastCheckedAt: now + 20,
      lastLatencyMs: 42,
      lastError: "",
    });
    expect(checkedStorage?.lastStatus).toBe("connected");
    expect(checkedStorage?.lastLatencyMs).toBe(42);

    expect((await deleteStorageAccountById(db, "st_01"))?.id).toBe("st_01");
    expect(await findStorageAccountById(db, "st_01")).toBeUndefined();

    // Verify bootstrap.ts also creates all 12 tables and seeds 0000..0004 on an empty D1 instance.
    const capturedSql: string[] = [];
    const fakeD1 = {
      prepare(sql: string) {
        return {
          sql,
          async first() {
            return { presentCount: 0 };
          },
        };
      },
      async batch(statements: Array<{ sql: string }>) {
        for (const stmt of statements) {
          capturedSql.push(stmt.sql);
        }
        return [];
      },
    } as unknown as D1Database;

    await ensureD1Schema(fakeD1);
    const joined = capturedSql.join("\n");
    expect(joined).toContain("namespace_profile_meta");
    expect(joined).toContain("repository_meta");
    expect(joined).toContain("namespace_directory_meta");
    expect(joined).toContain("pat_global_grants");
    expect(joined).toContain("storage_accounts");
    expect(joined).toContain("0000_gray_supernaut.sql");
    expect(joined).toContain("0001_outgoing_vin_gonzales.sql");
    expect(joined).toContain("0004_cultured_molly_hayes.sql");

    // Verify existing-DB upgrade branch (presentCount >= 5, storage_accounts missing).
    const upgradeSql: string[] = [];
    const existingD1 = {
      prepare(sql: string) {
        return {
          sql,
          async first() {
            if (sql.includes("presentCount")) return { presentCount: 5 };
            if (sql.includes("hasCol")) return { hasCol: 1 };
            if (sql.includes("hasTable")) return { hasTable: 0 };
            return null;
          },
        };
      },
      async batch(statements: Array<{ sql: string }>) {
        for (const stmt of statements) {
          upgradeSql.push(stmt.sql);
        }
        return [];
      },
    } as unknown as D1Database;

    await ensureD1Schema(existingD1);
    const joinedUpgrade = upgradeSql.join("\n");
    expect(joinedUpgrade).toContain("CREATE TABLE IF NOT EXISTS storage_accounts");
    expect(joinedUpgrade).toContain("0004_cultured_molly_hayes.sql");
  });
});
