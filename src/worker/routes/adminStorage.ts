import { canAccessAdminPanel } from "@/shared/admin/panel";
import {
  BUILTIN_R2_STORAGE_ID,
  defaultRegionForProvider,
  isProtectedGitKey,
  maskAccessKeyId,
  normalizeStorageBasePrefix,
  normalizeStorageObjectKey,
  type StorageAccountSummary,
  type StorageCredentialStatus,
  validatePublicBaseUrl,
  validateStorageEndpointUrl,
} from "@/shared/storage/accounts";
import { getContentTypeFromName, safeParseJsonRequest } from "@/shared/web";
import type { Viewer } from "@/client/server/viewer";
import { sameOriginViolation } from "@/worker/auth/origin";
import { loadViewer } from "@/worker/auth/session";
import { json, newPrefixedId } from "@/worker/common";
import { loadSiteBranding } from "@/worker/branding";
import {
  deleteStorageAccountById,
  findStorageAccountById,
  findStorageAccountByName,
  insertStorageAccount,
  listAllNamespaceDirectoryEntries,
  listAllPatsWithOwners,
  listAllRepositoriesWithNamespaces,
  listStorageAccounts,
  resolvePrimaryAdminNamespace,
  updateStorageAccount,
  updateStorageAccountCheckStatus,
} from "@/worker/db/d1/dal";
import type { StorageAccountRow } from "@/worker/db/d1/schema";
import { analyzeStorageAccount } from "@/worker/storage/analysis";
import {
  buildBuiltinSummaryBase,
  createStorageDownloadUrl,
  deleteStorageObjects,
  getStorageObject,
  headStorageObject,
  listStorageObjects,
  putStorageObject,
  type StorageDriverContext,
  type StorageTargetDescriptor,
  testStorageConnection,
} from "@/worker/storage/client";
import {
  resolveAccountCredentialStatus,
  sealStorageSecret,
  unsealStorageSecret,
} from "@/worker/storage/crypto";

import { safeRedirect } from "./authShared";
import type { AppContext, AppRouter } from "./hono";
import {
  StorageAccountCreateRequestSchema,
  StorageAccountPatchRequestSchema,
  StorageAccountTestRequestSchema,
  StorageFilesDeleteRequestSchema,
} from "./requestSchemas";
import { renderUiDocumentResponse } from "./uiResponse";

export const MAX_STORAGE_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MiB Worker memory safety cap

async function requireAdminApiViewer(
  c: AppContext
): Promise<{ ok: true; viewer: Viewer } | { ok: false; response: Response }> {
  const viewer = await loadViewer(c);
  if (!viewer) {
    return { ok: false, response: json({ error: "Unauthorized" }, 401) };
  }
  if (!canAccessAdminPanel(viewer.role)) {
    return { ok: false, response: json({ error: "Forbidden" }, 403) };
  }
  return { ok: true, viewer };
}

function driverContextFromRequest(c: AppContext): StorageDriverContext {
  return {
    env: c.env,
    limiter: c.var.limiter,
    cacheCtx: c.var.cacheCtx,
  };
}

async function toAccountSummary(env: Env, row: StorageAccountRow): Promise<StorageAccountSummary> {
  const credentialStatus: StorageCredentialStatus = await resolveAccountCredentialStatus(env, row);
  return {
    id: row.id,
    name: row.name,
    provider: row.provider,
    accessMode: row.accessMode,
    endpointUrl: row.endpointUrl,
    region: row.region,
    bucket: row.bucket,
    basePrefix: row.basePrefix,
    publicBaseUrl: row.publicBaseUrl,
    forcePathStyle: row.forcePathStyle,
    accessKeyPreview: row.accessKeyPreview,
    hasCredentials: Boolean(row.accessKeyIdEnc && row.secretAccessKeyEnc),
    credentialStatus,
    enabled: row.enabled,
    readOnlyConfig: false,
    notes: row.notes,
    lastStatus: row.lastStatus,
    lastCheckedAt: row.lastCheckedAt ?? null,
    lastLatencyMs: row.lastLatencyMs ?? null,
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

type TargetResolveResult =
  | { ok: true; target: StorageTargetDescriptor; accountRow: StorageAccountRow | null }
  | { ok: false; response: Response };

async function resolveStorageTarget(
  c: AppContext,
  rawAccountId: string
): Promise<TargetResolveResult> {
  const accountId = rawAccountId.trim() || BUILTIN_R2_STORAGE_ID;
  if (accountId === BUILTIN_R2_STORAGE_ID) {
    return { ok: true, target: { kind: "builtin-r2" }, accountRow: null };
  }

  const row = await findStorageAccountById(c.var.db, accountId);
  if (!row) {
    return {
      ok: false,
      response: json(
        { ok: false, reason: "account-not-found", error: "Storage account not found." },
        404
      ),
    };
  }
  if (!row.enabled) {
    return {
      ok: false,
      response: json(
        { ok: false, reason: "account-disabled", error: "Storage account is disabled." },
        403
      ),
    };
  }

  let credentials: { accessKeyId: string; secretAccessKey: string } | null = null;
  if (row.accessKeyIdEnc && row.secretAccessKeyEnc) {
    const [keyRes, secretRes] = await Promise.all([
      unsealStorageSecret(c.env, row.accessKeyIdEnc),
      unsealStorageSecret(c.env, row.secretAccessKeyEnc),
    ]);
    if (!keyRes.ok || !secretRes.ok) {
      const reason =
        (!keyRes.ok && keyRes.reason === "missing_session_secret") ||
        (!secretRes.ok && secretRes.reason === "missing_session_secret")
          ? "missing-session-secret"
          : "credential-key-mismatch";
      return {
        ok: false,
        response: json(
          {
            ok: false,
            reason,
            error:
              reason === "missing-session-secret"
                ? "SESSION_SECRET is missing; cannot decrypt stored bucket credentials."
                : "Stored credentials do not match the current SESSION_SECRET. Edit account and re-enter keys.",
          },
          409
        ),
      };
    }
    credentials = {
      accessKeyId: keyRes.plaintext,
      secretAccessKey: secretRes.plaintext,
    };
  } else if (row.accessMode === "private") {
    return {
      ok: false,
      response: json(
        {
          ok: false,
          reason: "missing-credentials",
          error: "Private account is missing stored Access Key / Secret Key.",
        },
        400
      ),
    };
  }

  return {
    ok: true,
    accountRow: row,
    target: {
      kind: "s3",
      accountId: row.id,
      provider: row.provider,
      accessMode: row.accessMode,
      endpointUrl: row.endpointUrl,
      region: row.region,
      bucket: row.bucket,
      basePrefix: row.basePrefix,
      publicBaseUrl: row.publicBaseUrl,
      forcePathStyle: row.forcePathStyle,
      credentials,
    },
  };
}

function sanitizeAttachmentFilename(key: string): string {
  const leaf = key.split("/").pop() || "download.bin";
  return leaf.replace(/["\\\r\n]/g, "_");
}

function validateBucketName(rawBucket: string): boolean {
  const bucket = rawBucket.trim();
  return (
    bucket.length >= 2 && bucket.length <= 128 && !bucket.includes("/") && !bucket.includes("..")
  );
}

function resolveRequestOrigin(c: AppContext): string {
  const url = new URL(c.req.url);
  const forwardedProto = c.req.header("x-forwarded-proto")?.split(",")[0]?.trim();
  const forwardedHost =
    c.req.header("x-forwarded-host")?.split(",")[0]?.trim() || c.req.header("host")?.trim();
  return forwardedHost && forwardedProto ? `${forwardedProto}://${forwardedHost}` : url.origin;
}

async function renderAdminStoragePage(
  c: AppContext,
  opts: {
    routePath: string;
    viewName:
      "system-admin-storage" | "system-admin-storage-files" | "system-admin-storage-analysis";
    section: "accounts" | "files" | "analysis";
    failureBody: string;
  }
): Promise<Response> {
  const viewer = await loadViewer(c);
  if (!viewer) {
    return safeRedirect(c, `/auth?next=${encodeURIComponent(opts.routePath)}`);
  }
  if (!canAccessAdminPanel(viewer.role)) {
    return safeRedirect(c, "/", 303);
  }

  const [primaryNs, savedRows, repoRows, patEntries, branding] = await Promise.all([
    resolvePrimaryAdminNamespace(c.env.DB, c.var.db, c.env),
    listStorageAccounts(c.var.db),
    listAllRepositoriesWithNamespaces(c.var.db),
    listAllPatsWithOwners(c.var.db),
    loadSiteBranding(c.env),
  ]);
  const [directoryUsers, savedAccounts] = await Promise.all([
    listAllNamespaceDirectoryEntries(c.env.DB, c.var.db, primaryNs?.id ?? null),
    Promise.all(savedRows.map((row) => toAccountSummary(c.env, row))),
  ]);

  const builtin = buildBuiltinSummaryBase(c.env, Date.now());
  const accounts = [builtin, ...savedAccounts];

  const requestedAccountId = (c.req.query("accountId") ?? "").trim();
  const initialAccountId = accounts.some((acc) => acc.id === requestedAccountId)
    ? requestedAccountId
    : BUILTIN_R2_STORAGE_ID;

  const prefixCheck = normalizeStorageObjectKey(c.req.query("prefix") ?? "", {
    allowEmpty: true,
    preserveTrailingSlash: true,
  });
  const initialPrefix = opts.section === "files" && prefixCheck.ok ? prefixCheck.value : "";

  const origin = resolveRequestOrigin(c);

  return renderUiDocumentResponse(
    c.env,
    opts.viewName,
    {
      section: opts.section,
      initialAccountId,
      initialPrefix,
      initialAccounts: accounts,
      counts: {
        users: directoryUsers.length,
        repositories: repoRows.length,
        activeTokens: patEntries.filter((entry) => !entry.pat.revokedAt).length,
        storageAccounts: accounts.length,
      },
    },
    {
      failureBody: opts.failureBody,
      viewer,
      branding,
      origin,
    }
  );
}

export function registerAdminStorageRoutes(router: AppRouter): void {
  router.get("/admin/storage", (c) =>
    renderAdminStoragePage(c, {
      routePath: "/admin/storage",
      viewName: "system-admin-storage",
      section: "accounts",
      failureBody: "Failed to render R2/S3 accounts workspace\n",
    })
  );

  router.get("/admin/storage/files", (c) =>
    renderAdminStoragePage(c, {
      routePath: "/admin/storage/files",
      viewName: "system-admin-storage-files",
      section: "files",
      failureBody: "Failed to render R2 files manager workspace\n",
    })
  );

  router.get("/admin/storage/analysis", (c) =>
    renderAdminStoragePage(c, {
      routePath: "/admin/storage/analysis",
      viewName: "system-admin-storage-analysis",
      section: "analysis",
      failureBody: "Failed to render R2 storage analysis workspace\n",
    })
  );

  // List built-in REPO_BUCKET + all saved D1 R2/S3 accounts.
  router.get("/admin/api/storage/accounts", async (c) => {
    const auth = await requireAdminApiViewer(c);
    if (!auth.ok) return auth.response;

    const rows = await listStorageAccounts(c.var.db);
    const saved = await Promise.all(rows.map((row) => toAccountSummary(c.env, row)));
    const builtin = buildBuiltinSummaryBase(c.env, Date.now());
    return json({ ok: true, accounts: [builtin, ...saved] });
  });

  // Create external R2 / Private S3 / Public S3 account with encrypted secrets.
  router.post("/admin/api/storage/accounts", async (c) => {
    const csrfViolation = sameOriginViolation(c);
    if (csrfViolation) return csrfViolation;

    const auth = await requireAdminApiViewer(c);
    if (!auth.ok) return auth.response;

    const rawBody = await safeParseJsonRequest(c.req.raw);
    const parsed = StorageAccountCreateRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return json(
        { ok: false, reason: "invalid-payload", error: "Invalid storage account payload." },
        400
      );
    }

    const input = parsed.data;
    if (!input.name || input.name.length > 80) {
      return json(
        { ok: false, reason: "invalid-name", error: "Account name is required (max 80 chars)." },
        400
      );
    }
    if (!validateBucketName(input.bucket)) {
      return json(
        {
          ok: false,
          reason: "invalid-bucket",
          error: "Bucket name is required and cannot contain '/'.",
        },
        400
      );
    }

    const endpointCheck = validateStorageEndpointUrl(input.endpointUrl);
    if (!endpointCheck.ok) {
      return json({ ok: false, reason: endpointCheck.code, error: endpointCheck.message }, 400);
    }
    const prefixCheck = normalizeStorageBasePrefix(input.basePrefix);
    if (!prefixCheck.ok) {
      return json({ ok: false, reason: prefixCheck.code, error: prefixCheck.message }, 400);
    }
    const publicBaseCheck = validatePublicBaseUrl(input.publicBaseUrl);
    if (!publicBaseCheck.ok) {
      return json({ ok: false, reason: publicBaseCheck.code, error: publicBaseCheck.message }, 400);
    }

    const existingName = await findStorageAccountByName(c.var.db, input.name);
    if (existingName) {
      return json(
        {
          ok: false,
          reason: "name-taken",
          error: `Storage account "${input.name}" already exists.`,
        },
        409
      );
    }

    const hasKeyId = input.accessKeyId.length > 0;
    const hasSecret = input.secretAccessKey.trim().length > 0;
    if (hasKeyId !== hasSecret) {
      return json(
        {
          ok: false,
          reason: "incomplete-credentials",
          error:
            "Provide both Access Key ID and Secret Access Key, or leave both blank for public access.",
        },
        400
      );
    }
    if (input.accessMode === "private" && (!hasKeyId || !hasSecret)) {
      return json(
        {
          ok: false,
          reason: "missing-credentials",
          error: "Private storage accounts require both Access Key ID and Secret Access Key.",
        },
        400
      );
    }

    let accessKeyIdEnc = "";
    let secretAccessKeyEnc = "";
    let accessKeyPreview = "";
    if (hasKeyId && hasSecret) {
      const [sealedKey, sealedSecret] = await Promise.all([
        sealStorageSecret(c.env, input.accessKeyId),
        sealStorageSecret(c.env, input.secretAccessKey.trim()),
      ]);
      if (!sealedKey.ok || !sealedSecret.ok) {
        return json(
          {
            ok: false,
            reason: "missing-session-secret",
            error: "SESSION_SECRET must be configured before saving encrypted storage credentials.",
          },
          400
        );
      }
      accessKeyIdEnc = sealedKey.sealed;
      secretAccessKeyEnc = sealedSecret.sealed;
      accessKeyPreview = maskAccessKeyId(input.accessKeyId);
    }

    const now = Date.now();
    const id = newPrefixedId("stacc");
    const region = input.region || defaultRegionForProvider(input.provider);

    const inserted = await insertStorageAccount(c.var.db, {
      id,
      name: input.name,
      provider: input.provider,
      accessMode: input.accessMode,
      endpointUrl: endpointCheck.value,
      region,
      bucket: input.bucket,
      basePrefix: prefixCheck.value,
      publicBaseUrl: publicBaseCheck.value,
      forcePathStyle: input.forcePathStyle,
      accessKeyIdEnc,
      secretAccessKeyEnc,
      accessKeyPreview,
      enabled: input.enabled,
      notes: input.notes.trim().slice(0, 500),
      lastStatus: "untested",
      lastCheckedAt: null,
      lastLatencyMs: null,
      lastError: "",
      createdBy: auth.viewer.userId,
      createdAt: now,
      updatedAt: now,
    });

    if (!inserted) {
      return json(
        { ok: false, reason: "create-failed", error: "Failed to save storage account." },
        500
      );
    }

    c.var.logFor({ service: "AdminStorage" }).info("admin:storage-account-created", {
      actor: auth.viewer.userId,
      accountId: inserted.id,
      provider: inserted.provider,
      accessMode: inserted.accessMode,
    });

    return json({ ok: true, account: await toAccountSummary(c.env, inserted) }, 201);
  });

  // Update saved R2/S3 account (preserving existing encrypted secrets when blank).
  router.patch("/admin/api/storage/accounts/:accountId", async (c) => {
    const csrfViolation = sameOriginViolation(c);
    if (csrfViolation) return csrfViolation;

    const auth = await requireAdminApiViewer(c);
    if (!auth.ok) return auth.response;

    const accountId = c.req.param("accountId");
    if (accountId === BUILTIN_R2_STORAGE_ID) {
      return json(
        {
          ok: false,
          reason: "builtin-account-immutable",
          error: "Built-in Worker REPO_BUCKET settings are read-only.",
        },
        403
      );
    }

    const existing = await findStorageAccountById(c.var.db, accountId);
    if (!existing) {
      return json(
        { ok: false, reason: "account-not-found", error: "Storage account not found." },
        404
      );
    }

    const rawBody = await safeParseJsonRequest(c.req.raw);
    const parsed = StorageAccountPatchRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return json({ ok: false, reason: "invalid-payload", error: "Invalid update payload." }, 400);
    }
    const input = parsed.data;

    const nextName = input.name !== undefined ? input.name : existing.name;
    if (!nextName || nextName.length > 80) {
      return json(
        { ok: false, reason: "invalid-name", error: "Account name is required (max 80 chars)." },
        400
      );
    }
    if (nextName !== existing.name) {
      const collision = await findStorageAccountByName(c.var.db, nextName);
      if (collision && collision.id !== existing.id) {
        return json(
          {
            ok: false,
            reason: "name-taken",
            error: `Storage account "${nextName}" already exists.`,
          },
          409
        );
      }
    }

    const nextProvider = input.provider ?? existing.provider;
    const nextAccessMode = input.accessMode ?? existing.accessMode;
    const nextBucket = input.bucket !== undefined ? input.bucket : existing.bucket;
    if (!validateBucketName(nextBucket)) {
      return json({ ok: false, reason: "invalid-bucket", error: "Bucket name is invalid." }, 400);
    }

    const nextEndpointRaw =
      input.endpointUrl !== undefined ? input.endpointUrl : existing.endpointUrl;
    const endpointCheck = validateStorageEndpointUrl(nextEndpointRaw);
    if (!endpointCheck.ok) {
      return json({ ok: false, reason: endpointCheck.code, error: endpointCheck.message }, 400);
    }

    const nextPrefixRaw = input.basePrefix !== undefined ? input.basePrefix : existing.basePrefix;
    const prefixCheck = normalizeStorageBasePrefix(nextPrefixRaw);
    if (!prefixCheck.ok) {
      return json({ ok: false, reason: prefixCheck.code, error: prefixCheck.message }, 400);
    }

    const nextPublicRaw =
      input.publicBaseUrl !== undefined ? input.publicBaseUrl : existing.publicBaseUrl;
    const publicCheck = validatePublicBaseUrl(nextPublicRaw);
    if (!publicCheck.ok) {
      return json({ ok: false, reason: publicCheck.code, error: publicCheck.message }, 400);
    }

    let accessKeyIdEnc = existing.accessKeyIdEnc;
    let secretAccessKeyEnc = existing.secretAccessKeyEnc;
    let accessKeyPreview = existing.accessKeyPreview;

    if (input.clearCredentials) {
      accessKeyIdEnc = "";
      secretAccessKeyEnc = "";
      accessKeyPreview = "";
    }

    const newKeyId = input.accessKeyId ?? "";
    const newSecret = (input.secretAccessKey ?? "").trim();
    if (newKeyId.length > 0 !== newSecret.length > 0) {
      return json(
        {
          ok: false,
          reason: "incomplete-credentials",
          error:
            "Provide both Access Key ID and Secret Access Key to replace credentials, or leave both blank.",
        },
        400
      );
    }

    if (newKeyId.length > 0 && newSecret.length > 0) {
      const [sealedKey, sealedSecret] = await Promise.all([
        sealStorageSecret(c.env, newKeyId),
        sealStorageSecret(c.env, newSecret),
      ]);
      if (!sealedKey.ok || !sealedSecret.ok) {
        return json(
          {
            ok: false,
            reason: "missing-session-secret",
            error: "SESSION_SECRET must be configured before saving encrypted storage credentials.",
          },
          400
        );
      }
      accessKeyIdEnc = sealedKey.sealed;
      secretAccessKeyEnc = sealedSecret.sealed;
      accessKeyPreview = maskAccessKeyId(newKeyId);
    }

    if (nextAccessMode === "private" && (!accessKeyIdEnc || !secretAccessKeyEnc)) {
      return json(
        {
          ok: false,
          reason: "missing-credentials",
          error: "Private storage accounts require stored Access Key ID and Secret Access Key.",
        },
        400
      );
    }

    const connectionChanged =
      nextProvider !== existing.provider ||
      nextAccessMode !== existing.accessMode ||
      endpointCheck.value !== existing.endpointUrl ||
      (input.region !== undefined && input.region !== existing.region) ||
      nextBucket !== existing.bucket ||
      prefixCheck.value !== existing.basePrefix ||
      (input.forcePathStyle !== undefined && input.forcePathStyle !== existing.forcePathStyle) ||
      Boolean(input.clearCredentials) ||
      (newKeyId.length > 0 && newSecret.length > 0);

    const updated = await updateStorageAccount(c.var.db, accountId, {
      name: nextName,
      provider: nextProvider,
      accessMode: nextAccessMode,
      endpointUrl: endpointCheck.value,
      region:
        input.region !== undefined
          ? input.region || defaultRegionForProvider(nextProvider)
          : existing.region,
      bucket: nextBucket,
      basePrefix: prefixCheck.value,
      publicBaseUrl: publicCheck.value,
      forcePathStyle: input.forcePathStyle ?? existing.forcePathStyle,
      accessKeyIdEnc,
      secretAccessKeyEnc,
      accessKeyPreview,
      enabled: input.enabled ?? existing.enabled,
      notes: input.notes !== undefined ? input.notes.trim().slice(0, 500) : existing.notes,
      ...(connectionChanged
        ? {
            lastStatus: "untested" as const,
            lastCheckedAt: null,
            lastLatencyMs: null,
            lastError: "",
          }
        : {}),
      updatedAt: Date.now(),
    });

    if (!updated) {
      return json(
        { ok: false, reason: "update-failed", error: "Failed to update storage account." },
        500
      );
    }

    c.var.logFor({ service: "AdminStorage" }).info("admin:storage-account-updated", {
      actor: auth.viewer.userId,
      accountId: updated.id,
    });

    return json({ ok: true, account: await toAccountSummary(c.env, updated) });
  });

  // Delete saved R2/S3 account metadata (cannot delete built-in REPO_BUCKET).
  router.delete("/admin/api/storage/accounts/:accountId", async (c) => {
    const csrfViolation = sameOriginViolation(c);
    if (csrfViolation) return csrfViolation;

    const auth = await requireAdminApiViewer(c);
    if (!auth.ok) return auth.response;

    const accountId = c.req.param("accountId");
    if (accountId === BUILTIN_R2_STORAGE_ID) {
      return json(
        {
          ok: false,
          reason: "builtin-account-immutable",
          error: "Built-in Worker REPO_BUCKET cannot be removed.",
        },
        403
      );
    }

    const deleted = await deleteStorageAccountById(c.var.db, accountId);
    if (!deleted) {
      return json(
        { ok: false, reason: "account-not-found", error: "Storage account not found." },
        404
      );
    }

    c.var.logFor({ service: "AdminStorage" }).info("admin:storage-account-deleted", {
      actor: auth.viewer.userId,
      accountId,
    });

    return json({ ok: true, deletedId: accountId });
  });

  // Live pre-save OR saved account connectivity probe (`S-03`).
  router.post("/admin/api/storage/accounts/test", async (c) => {
    const csrfViolation = sameOriginViolation(c);
    if (csrfViolation) return csrfViolation;

    const auth = await requireAdminApiViewer(c);
    if (!auth.ok) return auth.response;

    const rawBody = await safeParseJsonRequest(c.req.raw);
    const parsed = StorageAccountTestRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return json(
        { ok: false, reason: "invalid-payload", error: "Invalid test connection payload." },
        400
      );
    }
    const input = parsed.data;
    const ctx = driverContextFromRequest(c);

    if (input.accountId === BUILTIN_R2_STORAGE_ID) {
      const result = await testStorageConnection(ctx, { kind: "builtin-r2" });
      return json({ ok: true, accountId: BUILTIN_R2_STORAGE_ID, result });
    }

    let savedRow: StorageAccountRow | undefined;
    if (input.accountId) {
      savedRow = await findStorageAccountById(c.var.db, input.accountId);
      if (!savedRow) {
        return json(
          { ok: false, reason: "account-not-found", error: "Storage account not found." },
          404
        );
      }
    }

    const provider = input.provider ?? savedRow?.provider ?? "r2";
    const accessMode = input.accessMode ?? savedRow?.accessMode ?? "private";
    const endpointRaw = input.endpointUrl ?? savedRow?.endpointUrl ?? "";
    const endpointCheck = validateStorageEndpointUrl(endpointRaw);
    if (!endpointCheck.ok) {
      return json({ ok: false, reason: endpointCheck.code, error: endpointCheck.message }, 400);
    }

    const bucket = input.bucket ?? savedRow?.bucket ?? "";
    if (!validateBucketName(bucket)) {
      return json({ ok: false, reason: "invalid-bucket", error: "Bucket name is invalid." }, 400);
    }

    const prefixCheck = normalizeStorageBasePrefix(input.basePrefix ?? savedRow?.basePrefix ?? "");
    if (!prefixCheck.ok) {
      return json({ ok: false, reason: prefixCheck.code, error: prefixCheck.message }, 400);
    }

    const publicBaseCheck = validatePublicBaseUrl(
      input.publicBaseUrl ?? savedRow?.publicBaseUrl ?? ""
    );
    if (!publicBaseCheck.ok) {
      return json({ ok: false, reason: publicBaseCheck.code, error: publicBaseCheck.message }, 400);
    }

    let credentials: { accessKeyId: string; secretAccessKey: string } | null = null;
    const suppliedKey = input.accessKeyId ?? "";
    const suppliedSecret = (input.secretAccessKey ?? "").trim();

    if (suppliedKey.length > 0 !== suppliedSecret.length > 0) {
      return json(
        {
          ok: false,
          reason: "incomplete-credentials",
          error:
            "Provide both Access Key ID and Secret Access Key to test with inline credentials.",
        },
        400
      );
    }

    if (suppliedKey && suppliedSecret) {
      credentials = { accessKeyId: suppliedKey, secretAccessKey: suppliedSecret };
    } else if (savedRow && savedRow.accessKeyIdEnc && savedRow.secretAccessKeyEnc) {
      const [keyRes, secretRes] = await Promise.all([
        unsealStorageSecret(c.env, savedRow.accessKeyIdEnc),
        unsealStorageSecret(c.env, savedRow.secretAccessKeyEnc),
      ]);
      if (!keyRes.ok || !secretRes.ok) {
        return json(
          {
            ok: false,
            reason: "credential-key-mismatch",
            error:
              "Stored credentials could not be decrypted with the current SESSION_SECRET. Re-enter keys to test or update.",
          },
          409
        );
      }
      credentials = { accessKeyId: keyRes.plaintext, secretAccessKey: secretRes.plaintext };
    } else if (accessMode === "private") {
      return json(
        {
          ok: false,
          reason: "missing-credentials",
          error: "Private storage connection test requires Access Key ID and Secret Access Key.",
        },
        400
      );
    }

    const region = input.region ?? savedRow?.region ?? defaultRegionForProvider(provider);
    const forcePathStyle = input.forcePathStyle ?? savedRow?.forcePathStyle ?? true;

    const result = await testStorageConnection(ctx, {
      kind: "s3",
      accountId: savedRow?.id ?? "preview",
      provider,
      accessMode,
      endpointUrl: endpointCheck.value,
      region,
      bucket,
      basePrefix: prefixCheck.value,
      publicBaseUrl: publicBaseCheck.value,
      forcePathStyle,
      credentials,
    });

    if (savedRow) {
      await updateStorageAccountCheckStatus(c.var.db, savedRow.id, {
        lastStatus: result.ok ? "connected" : "error",
        lastCheckedAt: Date.now(),
        lastLatencyMs: result.latencyMs,
        lastError: result.ok ? "" : result.message,
      });
    }

    return json({ ok: true, accountId: savedRow?.id ?? null, result });
  });

  // List folders/objects for Files Manager (`S-04`).
  router.get("/admin/api/storage/files", async (c) => {
    const auth = await requireAdminApiViewer(c);
    if (!auth.ok) return auth.response;

    const resolved = await resolveStorageTarget(
      c,
      c.req.query("accountId") ?? BUILTIN_R2_STORAGE_ID
    );
    if (!resolved.ok) return resolved.response;

    const prefixCheck = normalizeStorageObjectKey(c.req.query("prefix") ?? "", {
      allowEmpty: true,
      preserveTrailingSlash: true,
    });
    if (!prefixCheck.ok) {
      return json({ ok: false, reason: prefixCheck.code, error: prefixCheck.message }, 400);
    }

    const rawLimit = Number.parseInt(c.req.query("limit") ?? "100", 10);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(500, rawLimit)) : 100;
    const delimiter = c.req.query("delimiter") === "" ? "" : "/";
    const cursor = c.req.query("cursor") ?? undefined;
    const queryFilter = (c.req.query("q") ?? "").trim().toLowerCase();

    const listed = await listStorageObjects(driverContextFromRequest(c), resolved.target, {
      prefix: prefixCheck.value,
      delimiter,
      cursor,
      limit,
    });

    if (!listed.ok) {
      return json(
        { ok: false, reason: listed.errorCode, error: listed.message },
        listed.status >= 400 ? listed.status : 502
      );
    }

    const folders = queryFilter
      ? listed.folders.filter((folder) => folder.toLowerCase().includes(queryFilter))
      : listed.folders;
    const objects = queryFilter
      ? listed.objects.filter((obj) => obj.key.toLowerCase().includes(queryFilter))
      : listed.objects;

    return json({
      ok: true,
      accountId:
        resolved.target.kind === "builtin-r2" ? BUILTIN_R2_STORAGE_ID : resolved.target.accountId,
      prefix: listed.prefix,
      folders,
      objects,
      truncated: listed.truncated,
      nextCursor: listed.nextCursor,
    });
  });

  // Stream attachment download or generate presigned/public URL (`S-04`).
  router.get("/admin/api/storage/files/download", async (c) => {
    const auth = await requireAdminApiViewer(c);
    if (!auth.ok) return auth.response;

    const resolved = await resolveStorageTarget(
      c,
      c.req.query("accountId") ?? BUILTIN_R2_STORAGE_ID
    );
    if (!resolved.ok) return resolved.response;

    const keyCheck = normalizeStorageObjectKey(c.req.query("key") ?? "", { allowEmpty: false });
    if (!keyCheck.ok) {
      return json({ ok: false, reason: keyCheck.code, error: keyCheck.message }, 400);
    }

    const mode = (c.req.query("mode") ?? "stream").trim().toLowerCase();
    const filename = sanitizeAttachmentFilename(keyCheck.value);

    if (mode === "presign") {
      const link = await createStorageDownloadUrl(resolved.target, keyCheck.value, { filename });
      if (!link.ok) {
        return json({ ok: false, reason: link.errorCode, error: link.message }, link.status);
      }
      return json({ key: keyCheck.value, ...link });
    }

    const fetched = await getStorageObject(
      driverContextFromRequest(c),
      resolved.target,
      keyCheck.value
    );
    if (!fetched.ok) {
      return json(
        { ok: false, reason: fetched.errorCode, error: fetched.message },
        fetched.status >= 400 ? fetched.status : 502
      );
    }
    if (!fetched.found) {
      return json({ ok: false, reason: "not-found", error: "Object not found." }, 404);
    }

    const headers = new Headers();
    headers.set("Content-Type", fetched.contentType || getContentTypeFromName(filename));
    headers.set("Content-Disposition", `attachment; filename="${filename}"`);
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Cache-Control", "no-store");
    if (typeof fetched.size === "number" && fetched.size >= 0) {
      headers.set("Content-Length", String(fetched.size));
    }
    return new Response(fetched.body, { status: 200, headers });
  });

  // Upload multipart file with traversal & Git `do/` overwrite protection (`S-04`).
  router.post("/admin/api/storage/files/upload", async (c) => {
    const csrfViolation = sameOriginViolation(c);
    if (csrfViolation) return csrfViolation;

    const auth = await requireAdminApiViewer(c);
    if (!auth.ok) return auth.response;

    const contentLengthHeader = c.req.header("content-length");
    if (contentLengthHeader) {
      const declaredSize = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(declaredSize) && declaredSize > MAX_STORAGE_UPLOAD_BYTES + 1024 * 1024) {
        return json(
          { ok: false, reason: "too-large", error: "Uploaded file exceeds 25 MiB limit." },
          413
        );
      }
    }

    let form: FormData;
    try {
      form = await c.req.raw.formData();
    } catch {
      return json(
        { ok: false, reason: "invalid-form-data", error: "Expected multipart form data." },
        400
      );
    }

    const rawAccountId = form.get("accountId");
    const accountId =
      typeof rawAccountId === "string" ? rawAccountId.trim() : BUILTIN_R2_STORAGE_ID;
    const resolved = await resolveStorageTarget(c, accountId);
    if (!resolved.ok) return resolved.response;

    const fileField = form.get("file");
    if (!(fileField instanceof Blob)) {
      return json({ ok: false, reason: "missing-file", error: "Select a file to upload." }, 400);
    }
    if (fileField.size > MAX_STORAGE_UPLOAD_BYTES) {
      return json(
        { ok: false, reason: "too-large", error: "Uploaded file exceeds 25 MiB limit." },
        413
      );
    }

    if (resolved.target.kind === "s3" && resolved.target.accessMode === "public") {
      return json(
        {
          ok: false,
          reason: "public-read-only",
          error:
            "This public bucket is configured as read-only (`public`). Switch mode to `public-write` or `private` to upload.",
        },
        403
      );
    }

    const rawKeyField = typeof form.get("key") === "string" ? String(form.get("key")).trim() : "";
    const rawPrefixField =
      typeof form.get("prefix") === "string" ? String(form.get("prefix")).trim() : "";
    const overwrite = form.get("overwrite") === "true" || form.get("overwrite") === "1";
    const confirmProtected =
      form.get("confirmProtected") === "true" || form.get("confirmProtected") === "1";

    let targetKeyInput = rawKeyField;
    if (!targetKeyInput) {
      const rawFileName = fileField instanceof File ? fileField.name : "upload.bin";
      const safeName = rawFileName.replace(/^.*[\\/]/, "").trim();
      const prefixClean = rawPrefixField.replace(/^\/+|\/+$/g, "");
      targetKeyInput = prefixClean ? `${prefixClean}/${safeName}` : safeName;
    }

    const keyCheck = normalizeStorageObjectKey(targetKeyInput, { allowEmpty: false });
    if (!keyCheck.ok) {
      return json({ ok: false, reason: keyCheck.code, error: keyCheck.message }, 400);
    }

    if (
      resolved.target.kind === "builtin-r2" &&
      isProtectedGitKey(keyCheck.value) &&
      !confirmProtected
    ) {
      return json(
        {
          ok: false,
          reason: "protected-git-object",
          protectedKeys: [keyCheck.value],
          error:
            "Destination key is inside Git-managed 'do/' storage. Confirm protected overwrite to proceed.",
        },
        409
      );
    }

    const ctx = driverContextFromRequest(c);
    if (!overwrite) {
      const existing = await headStorageObject(ctx, resolved.target, keyCheck.value);
      if (!existing.ok) {
        return json(
          { ok: false, reason: existing.errorCode, error: existing.message },
          existing.status
        );
      }
      if (existing.found) {
        return json(
          {
            ok: false,
            reason: "already-exists",
            error: `Object "${keyCheck.value}" already exists. Enable overwrite to replace it.`,
          },
          409
        );
      }
    }

    const bytes = new Uint8Array(await fileField.arrayBuffer());
    const contentType = fileField.type.trim() || getContentTypeFromName(keyCheck.value);
    const putRes = await putStorageObject(ctx, resolved.target, keyCheck.value, bytes, contentType);
    if (!putRes.ok) {
      return json({ ok: false, reason: putRes.errorCode, error: putRes.message }, putRes.status);
    }

    c.var.logFor({ service: "AdminStorage" }).info("admin:storage-file-uploaded", {
      actor: auth.viewer.userId,
      accountId,
      key: putRes.key,
      size: putRes.size,
    });

    return json(
      {
        ok: true,
        key: putRes.key,
        size: putRes.size,
        contentType,
        etag: putRes.etag,
      },
      201
    );
  });

  // Delete one or multiple objects with live Git `do/` guardrail (`S-04`).
  router.delete("/admin/api/storage/files", async (c) => {
    const csrfViolation = sameOriginViolation(c);
    if (csrfViolation) return csrfViolation;

    const auth = await requireAdminApiViewer(c);
    if (!auth.ok) return auth.response;

    const rawBody = await safeParseJsonRequest(c.req.raw);
    const parsed = StorageFilesDeleteRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return json(
        { ok: false, reason: "invalid-payload", error: "Provide an accountId and keys array." },
        400
      );
    }

    const resolved = await resolveStorageTarget(c, parsed.data.accountId);
    if (!resolved.ok) return resolved.response;

    if (resolved.target.kind === "s3" && resolved.target.accessMode === "public") {
      return json(
        {
          ok: false,
          reason: "public-read-only",
          error:
            "This public bucket is configured as read-only (`public`). Switch mode or add credentials to delete objects.",
        },
        403
      );
    }

    const normalizedKeys: string[] = [];
    for (const rawKey of parsed.data.keys) {
      const check = normalizeStorageObjectKey(rawKey, { allowEmpty: false });
      if (!check.ok) {
        return json({ ok: false, reason: check.code, error: check.message }, 400);
      }
      normalizedKeys.push(check.value);
    }

    if (resolved.target.kind === "builtin-r2" && !parsed.data.confirmProtected) {
      const protectedKeys = normalizedKeys.filter((k) => isProtectedGitKey(k));
      if (protectedKeys.length > 0) {
        return json(
          {
            ok: false,
            reason: "protected-git-object",
            protectedKeys,
            error: "Cannot delete live Git 'do/' objects without explicit protected confirmation.",
          },
          409
        );
      }
    }

    const deleted = await deleteStorageObjects(
      driverContextFromRequest(c),
      resolved.target,
      normalizedKeys
    );
    if (!deleted.ok) {
      return json({ ok: false, reason: deleted.errorCode, error: deleted.message }, deleted.status);
    }

    c.var.logFor({ service: "AdminStorage" }).info("admin:storage-files-deleted", {
      actor: auth.viewer.userId,
      accountId: parsed.data.accountId,
      deletedCount: deleted.deletedKeys.length,
      failedCount: deleted.failed.length,
    });

    return json({ ok: true, deletedKeys: deleted.deletedKeys, failed: deleted.failed });
  });

  // Bounded paginated bucket usage & orphan `do/` prefix analysis (`S-05`).
  router.get("/admin/api/storage/analysis", async (c) => {
    const auth = await requireAdminApiViewer(c);
    if (!auth.ok) return auth.response;

    const accountId =
      (c.req.query("accountId") ?? BUILTIN_R2_STORAGE_ID).trim() || BUILTIN_R2_STORAGE_ID;
    const resolved = await resolveStorageTarget(c, accountId);
    if (!resolved.ok) return resolved.response;

    const prefixCheck = normalizeStorageObjectKey(c.req.query("prefix") ?? "", {
      allowEmpty: true,
      preserveTrailingSlash: true,
    });
    if (!prefixCheck.ok) {
      return json({ ok: false, reason: prefixCheck.code, error: prefixCheck.message }, 400);
    }

    const rawMaxPages = Number.parseInt(c.req.query("maxPages") ?? "5", 10);
    const maxPages = Number.isFinite(rawMaxPages) ? Math.max(1, Math.min(10, rawMaxPages)) : 5;
    const cursor = c.req.query("cursor") ?? undefined;

    const analysis = await analyzeStorageAccount({
      ctx: driverContextFromRequest(c),
      db: c.var.db,
      target: resolved.target,
      accountId,
      prefix: prefixCheck.value,
      cursor,
      maxPages,
    });

    if (!analysis.ok) {
      return json(
        { ok: false, reason: analysis.errorCode, error: analysis.message },
        analysis.status >= 400 ? analysis.status : 502
      );
    }

    return json({ ok: true, report: analysis.report });
  });
}
