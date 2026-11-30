import { env, SELF } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { createDb } from "@/worker/db/d1/client";
import { storageAccounts } from "@/worker/db/d1/schema";
import { BUILTIN_R2_STORAGE_ID, type StorageAccountSummary } from "@/shared/storage/accounts";
import type { StorageAnalysisReport } from "@/worker/storage/analysis";

import { extractSessionToken, sessionCookieHeader } from "./util/authCookies";
import { ensureD1Migrations } from "./util/d1Setup";

const ORIGIN = "https://example.com";

async function signInAsDemoAdmin(): Promise<string> {
  const res = await SELF.fetch(`${ORIGIN}/auth/demo-login`, {
    method: "POST",
    headers: { Origin: ORIGIN },
    redirect: "manual",
  });
  expect(res.status).toBe(303);
  const token = extractSessionToken(res.headers.get("set-cookie"));
  expect(token).toBeTruthy();
  return sessionCookieHeader(token!);
}

async function createMemberUserCookie(adminCookie: string): Promise<string> {
  const handle = `stmember-${Date.now().toString(36)}`;
  const createRes = await SELF.fetch(`${ORIGIN}/admin/api/users`, {
    method: "POST",
    headers: {
      Cookie: adminCookie,
      Origin: ORIGIN,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      handle,
      displayName: "Storage Member",
      role: "member",
      status: "active",
      password: "MemberPassword#2026",
    }),
  });
  expect(createRes.status).toBe(201);

  const loginRes = await SELF.fetch(`${ORIGIN}/auth/login`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Origin: ORIGIN,
    },
    body: new URLSearchParams({
      username: handle,
      password: "MemberPassword#2026",
    }).toString(),
  });
  expect(loginRes.status).toBe(303);
  const token = extractSessionToken(loginRes.headers.get("set-cookie"));
  expect(token).toBeTruthy();
  return sessionCookieHeader(token!);
}

const MOCK_S3_LIST_XML = `<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <Name>ext-bucket</Name>
  <Prefix></Prefix>
  <KeyCount>1</KeyCount>
  <MaxKeys>5</MaxKeys>
  <IsTruncated>false</IsTruncated>
  <CommonPrefixes><Prefix>archives/</Prefix></CommonPrefixes>
  <Contents>
    <Key>snapshot.tar.gz</Key>
    <LastModified>2026-11-30T10:00:00.000Z</LastModified>
    <ETag>"etag123"</ETag>
    <Size>1024</Size>
  </Contents>
</ListBucketResult>`;

describe("Admin Workspace R2/S3 storage APIs (Phase 02: S-03 API, S-04, S-05)", () => {
  beforeAll(async () => {
    await ensureD1Migrations(env);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("enforces admin auth, non-admin 403, and same-origin CSRF on storage endpoints", async () => {
    const anonRes = await SELF.fetch(`${ORIGIN}/admin/api/storage/accounts`);
    expect(anonRes.status).toBe(401);

    const adminCookie = await signInAsDemoAdmin();
    const memberCookie = await createMemberUserCookie(adminCookie);

    const memberGet = await SELF.fetch(`${ORIGIN}/admin/api/storage/accounts`, {
      headers: { Cookie: memberCookie },
    });
    expect(memberGet.status).toBe(403);

    const csrfFail = await SELF.fetch(`${ORIGIN}/admin/api/storage/accounts`, {
      method: "POST",
      headers: {
        Cookie: adminCookie,
        Origin: "https://evil.example",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Bad", bucket: "b" }),
    });
    expect(csrfFail.status).toBe(403);
  });

  it("manages R2/S3 accounts CRUD, encrypts secrets in D1, validates SSRF, and runs live connection tests", async () => {
    const adminCookie = await signInAsDemoAdmin();

    // Built-in REPO_BUCKET appears by default and cannot be edited or deleted
    const listInit = await SELF.fetch(`${ORIGIN}/admin/api/storage/accounts`, {
      headers: { Cookie: adminCookie },
    });
    expect(listInit.status).toBe(200);
    const initBody = (await listInit.json()) as {
      ok: boolean;
      accounts: StorageAccountSummary[];
    };
    expect(initBody.ok).toBe(true);
    expect(initBody.accounts.some((a) => a.id === BUILTIN_R2_STORAGE_ID && a.readOnlyConfig)).toBe(
      true
    );

    const patchBuiltin = await SELF.fetch(
      `${ORIGIN}/admin/api/storage/accounts/${BUILTIN_R2_STORAGE_ID}`,
      {
        method: "PATCH",
        headers: { Cookie: adminCookie, Origin: ORIGIN, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Hack" }),
      }
    );
    expect(patchBuiltin.status).toBe(403);

    const deleteBuiltin = await SELF.fetch(
      `${ORIGIN}/admin/api/storage/accounts/${BUILTIN_R2_STORAGE_ID}`,
      {
        method: "DELETE",
        headers: { Cookie: adminCookie, Origin: ORIGIN },
      }
    );
    expect(deleteBuiltin.status).toBe(403);

    // SSRF rejection
    const ssrfRes = await SELF.fetch(`${ORIGIN}/admin/api/storage/accounts`, {
      method: "POST",
      headers: { Cookie: adminCookie, Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Metadata SSRF",
        provider: "s3-compatible",
        accessMode: "public",
        endpointUrl: "http://169.254.169.254",
        region: "us-east-1",
        bucket: "meta",
      }),
    });
    expect(ssrfRes.status).toBe(400);

    // Private account missing credentials fails cleanly
    const missingCredsRes = await SELF.fetch(`${ORIGIN}/admin/api/storage/accounts`, {
      method: "POST",
      headers: { Cookie: adminCookie, Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Private Missing Creds",
        provider: "r2",
        accessMode: "private",
        endpointUrl: "https://acct1.r2.cloudflarestorage.com",
        region: "auto",
        bucket: "private-bucket",
      }),
    });
    expect(missingCredsRes.status).toBe(400);

    // Create private external R2 account
    const rawAccessKey = "AKIA9988776655443322";
    const rawSecretKey = "SecretKeyValueForEncryptionTest999";
    const createPrivate = await SELF.fetch(`${ORIGIN}/admin/api/storage/accounts`, {
      method: "POST",
      headers: { Cookie: adminCookie, Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Archive R2",
        provider: "r2",
        accessMode: "private",
        endpointUrl: "https://acct1.r2.cloudflarestorage.com/",
        region: "auto",
        bucket: "archive-bucket",
        basePrefix: "/repos/",
        accessKeyId: rawAccessKey,
        secretAccessKey: rawSecretKey,
      }),
    });
    expect(createPrivate.status).toBe(201);
    const createdPrivate = (await createPrivate.json()) as {
      ok: true;
      account: StorageAccountSummary;
    };
    expect(createdPrivate.account.accessKeyPreview).toBe("AKIA...3322");
    expect(createdPrivate.account.credentialStatus).toBe("ok");
    expect(createdPrivate.account.basePrefix).toBe("repos/");

    // Confirm raw D1 row does NOT store plaintext keys
    const db = createDb(env.DB);
    const dbRow = (
      await db
        .select()
        .from(storageAccounts)
        .where(eq(storageAccounts.id, createdPrivate.account.id))
    )[0]!;
    expect(dbRow.accessKeyIdEnc.startsWith("goc_stsec_")).toBe(true);
    expect(dbRow.secretAccessKeyEnc.startsWith("goc_stsec_")).toBe(true);
    expect(dbRow.accessKeyIdEnc).not.toContain(rawAccessKey);
    expect(dbRow.secretAccessKeyEnc).not.toContain(rawSecretKey);

    // Create public S3 bucket without credentials
    const createPublic = await SELF.fetch(`${ORIGIN}/admin/api/storage/accounts`, {
      method: "POST",
      headers: { Cookie: adminCookie, Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Public Open S3",
        provider: "s3",
        accessMode: "public",
        endpointUrl: "https://s3.us-east-1.amazonaws.com",
        region: "us-east-1",
        bucket: "public-mirror",
      }),
    });
    expect(createPublic.status).toBe(201);
    const createdPublic = (await createPublic.json()) as {
      ok: true;
      account: StorageAccountSummary;
    };
    expect(createdPublic.account.credentialStatus).toBe("public");
    expect(createdPublic.account.hasCredentials).toBe(false);

    // Presigned GET URL for private external R2
    const presignRes = await SELF.fetch(
      `${ORIGIN}/admin/api/storage/files/download?accountId=${encodeURIComponent(
        createdPrivate.account.id
      )}&key=snap.tar.gz&mode=presign`,
      { headers: { Cookie: adminCookie } }
    );
    expect(presignRes.status).toBe(200);
    const presignJson = (await presignRes.json()) as { ok: true; mode: string; url: string };
    expect(presignJson.mode).toBe("presigned");
    expect(presignJson.url).toContain("X-Amz-Signature=");
    expect(presignJson.url).toContain("repos/snap.tar.gz");

    // Read-only public bucket rejects uploads cleanly with 403 public-read-only
    const publicUploadForm = new FormData();
    publicUploadForm.set("accountId", createdPublic.account.id);
    publicUploadForm.set("key", "mirror/file.txt");
    publicUploadForm.set("file", new File(["nope"], "file.txt", { type: "text/plain" }));
    const publicUploadRes = await SELF.fetch(`${ORIGIN}/admin/api/storage/files/upload`, {
      method: "POST",
      headers: { Cookie: adminCookie, Origin: ORIGIN },
      body: publicUploadForm,
    });
    expect(publicUploadRes.status).toBe(403);

    // Pre-save AND post-save live connection test using globalThis.fetch spy inside Worker isolate
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const targetUrl =
        typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (targetUrl.startsWith("https://acct1.r2.cloudflarestorage.com")) {
        return new Response(MOCK_S3_LIST_XML, {
          status: 200,
          headers: { "content-type": "application/xml" },
        });
      }
      throw new Error(`Unexpected external fetch in test: ${targetUrl}`);
    });

    const preSaveTestRes = await SELF.fetch(`${ORIGIN}/admin/api/storage/accounts/test`, {
      method: "POST",
      headers: { Cookie: adminCookie, Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "r2",
        accessMode: "private",
        endpointUrl: "https://acct1.r2.cloudflarestorage.com",
        region: "auto",
        bucket: "archive-bucket",
        accessKeyId: rawAccessKey,
        secretAccessKey: rawSecretKey,
      }),
    });
    expect(preSaveTestRes.status).toBe(200);
    const preSaveTestJson = (await preSaveTestRes.json()) as {
      ok: true;
      accountId: string | null;
      result: { ok: boolean; canList: boolean; sampleCount: number };
    };
    expect(preSaveTestJson.accountId).toBeNull();
    expect(preSaveTestJson.result.ok).toBe(true);
    expect(preSaveTestJson.result.canList).toBe(true);
    expect(preSaveTestJson.result.sampleCount).toBe(2);

    const testSavedRes = await SELF.fetch(`${ORIGIN}/admin/api/storage/accounts/test`, {
      method: "POST",
      headers: { Cookie: adminCookie, Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ accountId: createdPrivate.account.id }),
    });
    expect(testSavedRes.status).toBe(200);
    const testSavedJson = (await testSavedRes.json()) as {
      ok: true;
      result: { ok: boolean; canList: boolean; sampleCount: number };
    };
    expect(testSavedJson.result.ok).toBe(true);
    expect(testSavedJson.result.canList).toBe(true);
    expect(testSavedJson.result.sampleCount).toBe(2);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    // Patching notes preserves encrypted credentials & connected status; updating bucket resets status
    const patchRes = await SELF.fetch(
      `${ORIGIN}/admin/api/storage/accounts/${createdPrivate.account.id}`,
      {
        method: "PATCH",
        headers: { Cookie: adminCookie, Origin: ORIGIN, "Content-Type": "application/json" },
        body: JSON.stringify({ bucket: "archive-bucket-v2", notes: "Updated" }),
      }
    );
    expect(patchRes.status).toBe(200);
    const patchedJson = (await patchRes.json()) as { ok: true; account: StorageAccountSummary };
    expect(patchedJson.account.bucket).toBe("archive-bucket-v2");
    expect(patchedJson.account.credentialStatus).toBe("ok");
    expect(patchedJson.account.lastStatus).toBe("untested");

    // Simulate S-08 key mismatch without throwing HTTP 500
    await db
      .update(storageAccounts)
      .set({ secretAccessKeyEnc: "goc_stsec_AAAAAAAAAAAAAAAAAAAAAA==" })
      .where(eq(storageAccounts.id, createdPrivate.account.id));

    const listMismatch = await SELF.fetch(`${ORIGIN}/admin/api/storage/accounts`, {
      headers: { Cookie: adminCookie },
    });
    expect(listMismatch.status).toBe(200);
    const mismatchListJson = (await listMismatch.json()) as {
      accounts: StorageAccountSummary[];
    };
    const brokenAcc = mismatchListJson.accounts.find((a) => a.id === createdPrivate.account.id);
    expect(brokenAcc?.credentialStatus).toBe("key_mismatch");

    const mismatchTestRes = await SELF.fetch(`${ORIGIN}/admin/api/storage/accounts/test`, {
      method: "POST",
      headers: { Cookie: adminCookie, Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ accountId: createdPrivate.account.id }),
    });
    expect(mismatchTestRes.status).toBe(409);

    // Delete saved accounts
    const delRes = await SELF.fetch(
      `${ORIGIN}/admin/api/storage/accounts/${createdPrivate.account.id}`,
      {
        method: "DELETE",
        headers: { Cookie: adminCookie, Origin: ORIGIN },
      }
    );
    expect(delRes.status).toBe(200);
    await SELF.fetch(`${ORIGIN}/admin/api/storage/accounts/${createdPublic.account.id}`, {
      method: "DELETE",
      headers: { Cookie: adminCookie, Origin: ORIGIN },
    });
  });

  it("uploads, downloads, filters, protects Git do/ objects (S-04), and runs bounded analysis + orphan do/ detection (S-05)", async () => {
    const adminCookie = await signInAsDemoAdmin();

    // Ensure demo repo exists so D1 `repositories` has an active DO id to compare against
    const homeRes = await SELF.fetch(`${ORIGIN}/`, { headers: { Cookie: adminCookie } });
    expect(homeRes.status).toBe(200);

    // Upload a regular workspace file into __builtin_r2__
    const form = new FormData();
    form.set("accountId", BUILTIN_R2_STORAGE_ID);
    form.set("key", "notes/hello.txt");
    form.set("file", new File(["hello storage workspace"], "hello.txt", { type: "text/plain" }));

    const uploadRes = await SELF.fetch(`${ORIGIN}/admin/api/storage/files/upload`, {
      method: "POST",
      headers: { Cookie: adminCookie, Origin: ORIGIN },
      body: form,
    });
    expect(uploadRes.status).toBe(201);

    // Duplicate upload without overwrite returns 409
    const dupForm = new FormData();
    dupForm.set("accountId", BUILTIN_R2_STORAGE_ID);
    dupForm.set("key", "notes/hello.txt");
    dupForm.set("file", new File(["v2"], "hello.txt", { type: "text/plain" }));
    const dupRes = await SELF.fetch(`${ORIGIN}/admin/api/storage/files/upload`, {
      method: "POST",
      headers: { Cookie: adminCookie, Origin: ORIGIN },
      body: dupForm,
    });
    expect(dupRes.status).toBe(409);

    // Upload into protected Git do/ fails by default with 409 protected-git-object
    const gitProtectForm = new FormData();
    gitProtectForm.set("accountId", BUILTIN_R2_STORAGE_ID);
    gitProtectForm.set("key", "do/deadbeef/objects/pack/pack-1.pack");
    gitProtectForm.set(
      "file",
      new File(["pack"], "pack-1.pack", { type: "application/octet-stream" })
    );
    const gitProtectRes = await SELF.fetch(`${ORIGIN}/admin/api/storage/files/upload`, {
      method: "POST",
      headers: { Cookie: adminCookie, Origin: ORIGIN },
      body: gitProtectForm,
    });
    expect(gitProtectRes.status).toBe(409);
    const gitProtectJson = (await gitProtectRes.json()) as { reason: string };
    expect(gitProtectJson.reason).toBe("protected-git-object");

    // List files with search & prefix
    const listFilesRes = await SELF.fetch(
      `${ORIGIN}/admin/api/storage/files?accountId=${encodeURIComponent(
        BUILTIN_R2_STORAGE_ID
      )}&prefix=notes/&q=hello`,
      { headers: { Cookie: adminCookie } }
    );
    expect(listFilesRes.status).toBe(200);
    const listFilesJson = (await listFilesRes.json()) as {
      ok: true;
      objects: Array<{ key: string; protectedGit: boolean }>;
    };
    expect(listFilesJson.objects.map((o) => o.key)).toEqual(["notes/hello.txt"]);

    // Download attachment checks
    const dlRes = await SELF.fetch(
      `${ORIGIN}/admin/api/storage/files/download?accountId=${encodeURIComponent(
        BUILTIN_R2_STORAGE_ID
      )}&key=notes/hello.txt`,
      { headers: { Cookie: adminCookie } }
    );
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get("content-disposition")).toContain("attachment");
    expect(dlRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await dlRes.text()).toBe("hello storage workspace");

    // Seed an orphan DO prefix + branding asset directly in REPO_BUCKET for analysis test
    const orphanDoId = "0123456789abcdef0123456789abcdef";
    const orphanKey = `do/${orphanDoId}/objects/pack/orphan.pack`;
    await env.REPO_BUCKET.put(orphanKey, new Uint8Array(4096));
    await env.REPO_BUCKET.put("site-assets/logo", new Uint8Array(512));

    // Deleting orphan do/ key without confirmProtected returns 409 protected-git-object
    const blockedDelete = await SELF.fetch(`${ORIGIN}/admin/api/storage/files`, {
      method: "DELETE",
      headers: { Cookie: adminCookie, Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({
        accountId: BUILTIN_R2_STORAGE_ID,
        keys: [orphanKey],
      }),
    });
    expect(blockedDelete.status).toBe(409);

    // Run bounded storage analysis
    const analysisRes = await SELF.fetch(
      `${ORIGIN}/admin/api/storage/analysis?accountId=${encodeURIComponent(
        BUILTIN_R2_STORAGE_ID
      )}&maxPages=5`,
      { headers: { Cookie: adminCookie } }
    );
    expect(analysisRes.status).toBe(200);
    const analysisJson = (await analysisRes.json()) as {
      ok: true;
      report: StorageAnalysisReport;
    };
    expect(analysisJson.report.scannedObjects).toBeGreaterThanOrEqual(3);
    expect(analysisJson.report.categories.gitPacks.bytes).toBeGreaterThanOrEqual(4096);
    expect(analysisJson.report.categories.siteAssets.bytes).toBeGreaterThanOrEqual(512);
    expect(analysisJson.report.categories.general.bytes).toBeGreaterThanOrEqual(23);
    expect(analysisJson.report.orphanScanSupported).toBe(true);
    expect(analysisJson.report.orphanedDoPrefixes.some((p) => p.doId === orphanDoId)).toBe(true);

    // Explicit confirmProtected=true deletes do/ object cleanly, plus non-protected files
    const confirmDelete = await SELF.fetch(`${ORIGIN}/admin/api/storage/files`, {
      method: "DELETE",
      headers: { Cookie: adminCookie, Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({
        accountId: BUILTIN_R2_STORAGE_ID,
        keys: [orphanKey, "notes/hello.txt", "site-assets/logo"],
        confirmProtected: true,
      }),
    });
    expect(confirmDelete.status).toBe(200);
    const confirmDelJson = (await confirmDelete.json()) as { deletedKeys: string[] };
    expect(confirmDelJson.deletedKeys).toHaveLength(3);
  });

  it("renders Workspace storage SSR pages cleanly without leaking secrets and keeps Settings & S-07 intact (Phase 03: S-06, S-07)", async () => {
    // Unauthenticated requests redirect to /auth?next=...
    for (const path of ["/admin/storage", "/admin/storage/files", "/admin/storage/analysis"]) {
      const anonRes = await SELF.fetch(`${ORIGIN}${path}`, { redirect: "manual" });
      expect(anonRes.status).toBe(302);
      expect(anonRes.headers.get("location")).toBe(`/auth?next=${encodeURIComponent(path)}`);
    }

    const adminCookie = await signInAsDemoAdmin();
    const memberCookie = await createMemberUserCookie(adminCookie);

    // Non-admin member redirects safely to /
    const memberStorage = await SELF.fetch(`${ORIGIN}/admin/storage`, {
      headers: { Cookie: memberCookie },
      redirect: "manual",
    });
    expect(memberStorage.status).toBe(303);
    expect(memberStorage.headers.get("location")).toBe("/");

    // Create a private account with real secrets to verify SSR props never expose raw or sealed credentials
    const rawAccessKey = "AKIA1122334455667788";
    const rawSecretKey = "SuperSecretSSRLeakCheck999";
    const createRes = await SELF.fetch(`${ORIGIN}/admin/api/storage/accounts`, {
      method: "POST",
      headers: { Cookie: adminCookie, Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "SSR Mask Check R2",
        provider: "r2",
        accessMode: "private",
        endpointUrl: "https://ssr-check.r2.cloudflarestorage.com",
        region: "auto",
        bucket: "ssr-bucket",
        accessKeyId: rawAccessKey,
        secretAccessKey: rawSecretKey,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { ok: true; account: StorageAccountSummary };

    const accountsHtmlRes = await SELF.fetch(`${ORIGIN}/admin/storage`, {
      headers: { Cookie: adminCookie, Accept: "text/html" },
    });
    expect(accountsHtmlRes.status).toBe(200);
    const accountsHtml = await accountsHtmlRes.text();
    expect(accountsHtml).toContain("R2 / S3 Accounts");
    expect(accountsHtml).toContain("Workspace");
    expect(accountsHtml).toContain("/admin/settings");
    expect(accountsHtml).toContain("SSR Mask Check R2");
    expect(accountsHtml).not.toContain(rawAccessKey);
    expect(accountsHtml).not.toContain(rawSecretKey);
    expect(accountsHtml).not.toContain("goc_stsec_");

    const filesHtmlRes = await SELF.fetch(
      `${ORIGIN}/admin/storage/files?accountId=${encodeURIComponent(
        created.account.id
      )}&prefix=notes%2F`,
      { headers: { Cookie: adminCookie, Accept: "text/html" } }
    );
    expect(filesHtmlRes.status).toBe(200);
    const filesHtml = await filesHtmlRes.text();
    expect(filesHtml).toContain("R2 Files Manager");
    expect(filesHtml).toContain("notes/");
    expect(filesHtml).not.toContain(rawSecretKey);
    expect(filesHtml).not.toContain("goc_stsec_");

    const analysisHtmlRes = await SELF.fetch(
      `${ORIGIN}/admin/storage/analysis?accountId=${encodeURIComponent(created.account.id)}`,
      { headers: { Cookie: adminCookie, Accept: "text/html" } }
    );
    expect(analysisHtmlRes.status).toBe(200);
    const analysisHtml = await analysisHtmlRes.text();
    expect(analysisHtml).toContain("R2 Analysis");
    expect(analysisHtml).not.toContain("goc_stsec_");

    // Settings panel stays completely intact
    const settingsRes = await SELF.fetch(`${ORIGIN}/admin/settings`, {
      headers: { Cookie: adminCookie, Accept: "text/html" },
    });
    expect(settingsRes.status).toBe(200);
    const settingsHtml = await settingsRes.text();
    expect(settingsHtml).toContain("Settings Control Panel");

    // S-07: repo JSON error negotiation stays scoped to /:owner/:repo/admin/* (still returns 401 JSON for missing auth),
    // while top-level /admin/storage renders HTML cleanly without false positive repo JSON matching.
    const repoAdminUnauth = await SELF.fetch(`${ORIGIN}/owner/repo/admin/status`);
    expect([401, 404]).toContain(repoAdminUnauth.status);

    await SELF.fetch(`${ORIGIN}/admin/api/storage/accounts/${created.account.id}`, {
      method: "DELETE",
      headers: { Cookie: adminCookie, Origin: ORIGIN },
    });
  });
});
