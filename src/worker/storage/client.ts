import type { CacheContext } from "@/worker/cache";
import { createLogger } from "@/worker/common/logger";
import { countSubrequest, getLimiter, type Limiter } from "@/worker/git/operations/limits";
import {
  BUILTIN_R2_STORAGE_ID,
  BUILTIN_R2_STORAGE_NAME,
  isBrandAssetKey,
  isProtectedGitKey,
  resolveAccountScopedKey,
  type StorageAccessMode,
  type StorageProvider,
  type StorageTestConnectionResult,
  validateStorageEndpointUrl,
} from "@/shared/storage/accounts";

import {
  buildS3RequestUrl,
  parseListObjectsV2Xml,
  parseS3ErrorXml,
  presignS3GetUrl,
  type S3Credentials,
  type S3TargetConfig,
  signS3Request,
} from "./s3v4";

/**
 * Unified storage client across built-in `env.REPO_BUCKET`, external Cloudflare R2,
 * private S3 / S3-compatible stores, and unsigned public S3/R2 buckets (`S-02`).
 *
 * Every upstream `R2Bucket` or `fetch` call routes through `Limiter.run` and
 * decrements `countSubrequest` before dispatch so platform connection & subrequest
 * caps are respected (`Error 1102` safe).
 */

const DEFAULT_TIMEOUT_MS = 12_000;
const DEFAULT_LIST_LIMIT = 100;

export type StorageTargetDescriptor =
  | { kind: "builtin-r2" }
  | {
      kind: "s3";
      accountId: string;
      provider: StorageProvider;
      accessMode: StorageAccessMode;
      endpointUrl: string;
      region: string;
      bucket: string;
      basePrefix: string;
      publicBaseUrl: string;
      forcePathStyle: boolean;
      credentials: S3Credentials | null;
      credentialProblem?: "missing_secret" | "key_mismatch";
    };

export type StorageDriverContext = {
  env: Env;
  limiter?: Limiter;
  cacheCtx?: CacheContext;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

export type StorageListedObject = {
  key: string;
  size: number;
  etag: string;
  lastModified: number | null;
  protectedGit: boolean;
  brandAsset: boolean;
};

export type StorageListResult =
  | {
      ok: true;
      prefix: string;
      folders: string[];
      objects: StorageListedObject[];
      truncated: boolean;
      nextCursor: string | null;
    }
  | {
      ok: false;
      status: number;
      errorCode: string;
      message: string;
    };

export type StorageHeadResult =
  | {
      ok: true;
      found: true;
      key: string;
      size: number;
      contentType: string;
      etag: string;
      lastModified: number | null;
    }
  | { ok: true; found: false; key: string }
  | { ok: false; status: number; errorCode: string; message: string };

export type StorageGetResult =
  | {
      ok: true;
      found: true;
      key: string;
      body: ReadableStream<Uint8Array> | ArrayBuffer;
      size: number | null;
      contentType: string;
      etag: string;
      lastModified: number | null;
    }
  | { ok: true; found: false; key: string }
  | { ok: false; status: number; errorCode: string; message: string };

export type StoragePutResult =
  | { ok: true; key: string; size: number; etag: string }
  | { ok: false; status: number; errorCode: string; message: string };

export type StorageDeleteResult =
  | { ok: true; deletedKeys: string[]; failed: Array<{ key: string; message: string }> }
  | { ok: false; status: number; errorCode: string; message: string };

export type StorageDownloadUrlResult =
  | {
      ok: true;
      mode: "presigned" | "public" | "stream-required";
      url: string | null;
      expiresAt: number | null;
    }
  | { ok: false; status: number; errorCode: string; message: string };

function sanitizeErrorMessage(raw: string): string {
  return raw.trim().slice(0, 240);
}

function buildBuiltinSummaryBase(env: Env, now: number) {
  return {
    id: BUILTIN_R2_STORAGE_ID,
    name: BUILTIN_R2_STORAGE_NAME,
    provider: "r2" as const,
    accessMode: "private" as const,
    endpointUrl: "cloudflare://binding/REPO_BUCKET",
    region: "auto",
    bucket: env.REPO_BUCKET ? "REPO_BUCKET" : "(unbound)",
    basePrefix: "",
    publicBaseUrl: "",
    forcePathStyle: true,
    accessKeyPreview: "Worker Binding",
    hasCredentials: Boolean(env.REPO_BUCKET),
    credentialStatus: env.REPO_BUCKET ? ("ok" as const) : ("missing_secret" as const),
    enabled: Boolean(env.REPO_BUCKET),
    readOnlyConfig: true,
    notes: "Primary Git pack/loose objects & branding storage attached to this Worker.",
    lastStatus: env.REPO_BUCKET ? ("connected" as const) : ("error" as const),
    lastCheckedAt: now,
    lastLatencyMs: 0,
    lastError: env.REPO_BUCKET
      ? ""
      : "REPO_BUCKET R2 binding is missing on this Worker environment.",
    createdAt: 0,
    updatedAt: 0,
  };
}

export { buildBuiltinSummaryBase };

function consumeSubrequestOrFail(ctx: StorageDriverContext): boolean {
  return countSubrequest(ctx.cacheCtx, 1);
}

function resolveDriverLimiter(ctx: StorageDriverContext): Limiter {
  return ctx.limiter ?? getLimiter(ctx.cacheCtx);
}

function toS3TargetConfig(
  target: Extract<StorageTargetDescriptor, { kind: "s3" }>
): S3TargetConfig {
  return {
    endpointUrl: target.endpointUrl,
    bucket: target.bucket,
    region: target.region,
    forcePathStyle: target.forcePathStyle,
  };
}

async function readResponseTextSafe(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return "";
  }
}

async function mapS3HttpFailure(
  res: Response,
  fallbackCode: string
): Promise<{ status: number; errorCode: string; message: string }> {
  const body = await readResponseTextSafe(res);
  const parsedErr = body ? parseS3ErrorXml(body) : null;
  const code = parsedErr?.code ?? `${fallbackCode}-${res.status}`;
  const detail = parsedErr?.message ?? (res.statusText || `HTTP ${res.status}`);
  return {
    status: res.status >= 400 && res.status < 600 ? res.status : 502,
    errorCode: code,
    message: sanitizeErrorMessage(`${code}: ${detail}`),
  };
}

async function dispatchS3Fetch(
  ctx: StorageDriverContext,
  target: Extract<StorageTargetDescriptor, { kind: "s3" }>,
  options: {
    label: string;
    method: "GET" | "HEAD" | "PUT" | "POST" | "DELETE";
    url: URL;
    headers?: Record<string, string>;
    body?: Uint8Array | string | null;
    requireWriteAuth: boolean;
  }
): Promise<
  | { ok: true; response: Response }
  | { ok: false; status: number; errorCode: string; message: string }
> {
  const endpointCheck = validateStorageEndpointUrl(target.endpointUrl);
  if (!endpointCheck.ok) {
    return {
      ok: false,
      status: 400,
      errorCode: endpointCheck.code,
      message: endpointCheck.message,
    };
  }

  if (target.accessMode === "private" && !target.credentials) {
    return {
      ok: false,
      status: 400,
      errorCode: target.credentialProblem ?? "missing_secret",
      message:
        target.credentialProblem === "key_mismatch"
          ? "Stored credentials could not be decrypted with the current SESSION_SECRET. Re-enter credentials."
          : "Access Key ID and Secret Access Key are required for private storage accounts.",
    };
  }

  if (options.requireWriteAuth && target.accessMode === "public") {
    return {
      ok: false,
      status: 403,
      errorCode: "public-read-only",
      message:
        "This public bucket is configured as read-only (`public`). Switch mode or add credentials to write.",
    };
  }

  if (!consumeSubrequestOrFail(ctx)) {
    return {
      ok: false,
      status: 429,
      errorCode: "subrequest-budget-exceeded",
      message:
        "Worker subrequest safety budget reached. Narrow your prefix or resume on the next page.",
    };
  }

  const limiter = resolveDriverLimiter(ctx);
  const fetchFn = ctx.fetchImpl ?? fetch;
  const timeoutMs = ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const logger = createLogger(ctx.env.LOG_LEVEL, { service: "StorageClient" });

  let outboundHeaders: Record<string, string> = { ...(options.headers ?? {}) };
  if (target.credentials) {
    outboundHeaders = await signS3Request({
      method: options.method,
      url: options.url,
      region: target.region,
      credentials: target.credentials,
      headers: outboundHeaders,
      payload: options.body ?? null,
    });
  }

  const bodyInit: BodyInit | undefined =
    options.body === undefined || options.body === null
      ? undefined
      : typeof options.body === "string"
        ? options.body
        : new Uint8Array(options.body);

  try {
    const response = await limiter.run(options.label, () =>
      fetchFn(options.url.toString(), {
        method: options.method,
        headers: outboundHeaders,
        body: bodyInit,
        signal: AbortSignal.timeout(timeoutMs),
      })
    );
    return { ok: true, response };
  } catch (error) {
    const isTimeout = error instanceof Error && error.name === "TimeoutError";
    const errMsg = error instanceof Error ? error.message : String(error);
    logger.warn("storage:s3-fetch-failed", {
      label: options.label,
      accountId: target.accountId,
      timeout: isTimeout,
      error: errMsg,
    });
    return {
      ok: false,
      status: isTimeout ? 504 : 502,
      errorCode: isTimeout ? "upstream-timeout" : "network-error",
      message: sanitizeErrorMessage(isTimeout ? `Timed out after ${timeoutMs}ms` : errMsg),
    };
  }
}

export async function listStorageObjects(
  ctx: StorageDriverContext,
  target: StorageTargetDescriptor,
  params?: { prefix?: string; delimiter?: string; cursor?: string; limit?: number }
): Promise<StorageListResult> {
  const limit = Math.max(1, Math.min(500, Math.floor(params?.limit ?? DEFAULT_LIST_LIMIT)));
  const delimiter = params?.delimiter ?? "/";
  const rawPrefix = params?.prefix?.trim() ?? "";

  if (target.kind === "builtin-r2") {
    if (!ctx.env.REPO_BUCKET) {
      return {
        ok: false,
        status: 503,
        errorCode: "missing-bucket-binding",
        message: "REPO_BUCKET R2 binding is not configured.",
      };
    }
    if (!consumeSubrequestOrFail(ctx)) {
      return {
        ok: false,
        status: 429,
        errorCode: "subrequest-budget-exceeded",
        message: "Worker subrequest safety budget reached.",
      };
    }
    const limiter = resolveDriverLimiter(ctx);
    const listed = await limiter.run("r2:storage-list", () =>
      ctx.env.REPO_BUCKET.list({
        prefix: rawPrefix || undefined,
        delimiter: delimiter || undefined,
        cursor: params?.cursor || undefined,
        limit,
      })
    );
    return {
      ok: true,
      prefix: rawPrefix,
      folders: listed.delimitedPrefixes ?? [],
      objects: listed.objects.map((obj) => ({
        key: obj.key,
        size: obj.size,
        etag: obj.etag,
        lastModified: obj.uploaded ? obj.uploaded.getTime() : null,
        protectedGit: isProtectedGitKey(obj.key),
        brandAsset: isBrandAssetKey(obj.key),
      })),
      truncated: listed.truncated,
      nextCursor: listed.truncated && "cursor" in listed ? (listed.cursor ?? null) : null,
    };
  }

  const effectivePrefix = resolveAccountScopedKey(target.basePrefix, rawPrefix);
  const url = buildS3RequestUrl(toS3TargetConfig(target), undefined, {
    "list-type": "2",
    prefix: effectivePrefix || undefined,
    delimiter: delimiter || undefined,
    "continuation-token": params?.cursor || undefined,
    "max-keys": String(limit),
  });

  const fetched = await dispatchS3Fetch(ctx, target, {
    label: "s3:list-objects-v2",
    method: "GET",
    url,
    requireWriteAuth: false,
  });
  if (!fetched.ok) return fetched;

  if (!fetched.response.ok) {
    const mapped = await mapS3HttpFailure(fetched.response, "s3-list-error");
    return { ok: false, ...mapped };
  }

  const xml = await readResponseTextSafe(fetched.response);
  const parsed = parseListObjectsV2Xml(xml);
  if (!parsed) {
    return {
      ok: false,
      status: 502,
      errorCode: "invalid-s3-xml",
      message: "Endpoint returned HTTP 200 but body was not valid S3 ListObjectsV2 XML.",
    };
  }

  return {
    ok: true,
    prefix: effectivePrefix,
    folders: parsed.commonPrefixes,
    objects: parsed.contents
      .filter((item) => item.key !== effectivePrefix)
      .map((item) => ({
        key: item.key,
        size: item.size,
        etag: item.etag,
        lastModified: item.lastModified,
        protectedGit: false,
        brandAsset: false,
      })),
    truncated: parsed.isTruncated,
    nextCursor: parsed.nextContinuationToken,
  };
}

export async function headStorageObject(
  ctx: StorageDriverContext,
  target: StorageTargetDescriptor,
  rawKey: string
): Promise<StorageHeadResult> {
  if (target.kind === "builtin-r2") {
    if (!ctx.env.REPO_BUCKET) {
      return {
        ok: false,
        status: 503,
        errorCode: "missing-bucket-binding",
        message: "REPO_BUCKET R2 binding is not configured.",
      };
    }
    if (!consumeSubrequestOrFail(ctx)) {
      return {
        ok: false,
        status: 429,
        errorCode: "subrequest-budget-exceeded",
        message: "Worker subrequest safety budget reached.",
      };
    }
    const obj = await resolveDriverLimiter(ctx).run("r2:storage-head", () =>
      ctx.env.REPO_BUCKET.head(rawKey)
    );
    if (!obj) return { ok: true, found: false, key: rawKey };
    return {
      ok: true,
      found: true,
      key: obj.key,
      size: obj.size,
      contentType: obj.httpMetadata?.contentType || "application/octet-stream",
      etag: obj.etag,
      lastModified: obj.uploaded ? obj.uploaded.getTime() : null,
    };
  }

  const key = resolveAccountScopedKey(target.basePrefix, rawKey);
  const url = buildS3RequestUrl(toS3TargetConfig(target), key);
  const fetched = await dispatchS3Fetch(ctx, target, {
    label: "s3:head-object",
    method: "HEAD",
    url,
    requireWriteAuth: false,
  });
  if (!fetched.ok) return fetched;
  if (fetched.response.status === 404) {
    return { ok: true, found: false, key };
  }
  if (!fetched.response.ok) {
    return { ok: false, ...(await mapS3HttpFailure(fetched.response, "s3-head-error")) };
  }
  const lenHeader = fetched.response.headers.get("content-length");
  const size = lenHeader ? Number.parseInt(lenHeader, 10) : 0;
  const lastModHeader = fetched.response.headers.get("last-modified");
  const parsedTime = lastModHeader ? Date.parse(lastModHeader) : NaN;
  return {
    ok: true,
    found: true,
    key,
    size: Number.isFinite(size) ? size : 0,
    contentType: fetched.response.headers.get("content-type") || "application/octet-stream",
    etag: (fetched.response.headers.get("etag") || "").replace(/^"|"$/g, ""),
    lastModified: Number.isFinite(parsedTime) ? parsedTime : null,
  };
}

export async function getStorageObject(
  ctx: StorageDriverContext,
  target: StorageTargetDescriptor,
  rawKey: string
): Promise<StorageGetResult> {
  if (target.kind === "builtin-r2") {
    if (!ctx.env.REPO_BUCKET) {
      return {
        ok: false,
        status: 503,
        errorCode: "missing-bucket-binding",
        message: "REPO_BUCKET R2 binding is not configured.",
      };
    }
    if (!consumeSubrequestOrFail(ctx)) {
      return {
        ok: false,
        status: 429,
        errorCode: "subrequest-budget-exceeded",
        message: "Worker subrequest safety budget reached.",
      };
    }
    const obj = await resolveDriverLimiter(ctx).run("r2:storage-get", () =>
      ctx.env.REPO_BUCKET.get(rawKey)
    );
    if (!obj) return { ok: true, found: false, key: rawKey };
    return {
      ok: true,
      found: true,
      key: obj.key,
      body: obj.body,
      size: obj.size,
      contentType: obj.httpMetadata?.contentType || "application/octet-stream",
      etag: obj.etag,
      lastModified: obj.uploaded ? obj.uploaded.getTime() : null,
    };
  }

  const key = resolveAccountScopedKey(target.basePrefix, rawKey);
  const url = buildS3RequestUrl(toS3TargetConfig(target), key);
  const fetched = await dispatchS3Fetch(ctx, target, {
    label: "s3:get-object",
    method: "GET",
    url,
    requireWriteAuth: false,
  });
  if (!fetched.ok) return fetched;
  if (fetched.response.status === 404) {
    return { ok: true, found: false, key };
  }
  if (!fetched.response.ok) {
    return { ok: false, ...(await mapS3HttpFailure(fetched.response, "s3-get-error")) };
  }

  const lenHeader = fetched.response.headers.get("content-length");
  const size = lenHeader ? Number.parseInt(lenHeader, 10) : null;
  const lastModHeader = fetched.response.headers.get("last-modified");
  const parsedTime = lastModHeader ? Date.parse(lastModHeader) : NaN;
  const body = fetched.response.body ?? (await fetched.response.arrayBuffer());
  return {
    ok: true,
    found: true,
    key,
    body,
    size: size !== null && Number.isFinite(size) ? size : null,
    contentType: fetched.response.headers.get("content-type") || "application/octet-stream",
    etag: (fetched.response.headers.get("etag") || "").replace(/^"|"$/g, ""),
    lastModified: Number.isFinite(parsedTime) ? parsedTime : null,
  };
}

export async function putStorageObject(
  ctx: StorageDriverContext,
  target: StorageTargetDescriptor,
  rawKey: string,
  bytes: Uint8Array,
  contentType: string
): Promise<StoragePutResult> {
  if (target.kind === "builtin-r2") {
    if (!ctx.env.REPO_BUCKET) {
      return {
        ok: false,
        status: 503,
        errorCode: "missing-bucket-binding",
        message: "REPO_BUCKET R2 binding is not configured.",
      };
    }
    if (!consumeSubrequestOrFail(ctx)) {
      return {
        ok: false,
        status: 429,
        errorCode: "subrequest-budget-exceeded",
        message: "Worker subrequest safety budget reached.",
      };
    }
    const obj = await resolveDriverLimiter(ctx).run("r2:storage-put", () =>
      ctx.env.REPO_BUCKET.put(rawKey, bytes, {
        httpMetadata: { contentType },
      })
    );
    return {
      ok: true,
      key: rawKey,
      size: bytes.byteLength,
      etag: obj?.etag ?? "",
    };
  }

  const key = resolveAccountScopedKey(target.basePrefix, rawKey);
  const url = buildS3RequestUrl(toS3TargetConfig(target), key);
  const fetched = await dispatchS3Fetch(ctx, target, {
    label: "s3:put-object",
    method: "PUT",
    url,
    headers: { "content-type": contentType },
    body: bytes,
    requireWriteAuth: true,
  });
  if (!fetched.ok) return fetched;
  if (!fetched.response.ok) {
    return { ok: false, ...(await mapS3HttpFailure(fetched.response, "s3-put-error")) };
  }
  return {
    ok: true,
    key,
    size: bytes.byteLength,
    etag: (fetched.response.headers.get("etag") || "").replace(/^"|"$/g, ""),
  };
}

export async function deleteStorageObjects(
  ctx: StorageDriverContext,
  target: StorageTargetDescriptor,
  rawKeys: string[]
): Promise<StorageDeleteResult> {
  const keys = rawKeys.filter((k) => k.trim().length > 0);
  if (keys.length === 0) {
    return { ok: true, deletedKeys: [], failed: [] };
  }

  if (target.kind === "builtin-r2") {
    if (!ctx.env.REPO_BUCKET) {
      return {
        ok: false,
        status: 503,
        errorCode: "missing-bucket-binding",
        message: "REPO_BUCKET R2 binding is not configured.",
      };
    }
    if (!consumeSubrequestOrFail(ctx)) {
      return {
        ok: false,
        status: 429,
        errorCode: "subrequest-budget-exceeded",
        message: "Worker subrequest safety budget reached.",
      };
    }
    await resolveDriverLimiter(ctx).run("r2:storage-delete", () =>
      ctx.env.REPO_BUCKET.delete(keys.length === 1 ? keys[0]! : keys)
    );
    return { ok: true, deletedKeys: keys, failed: [] };
  }

  const deletedKeys: string[] = [];
  const failed: Array<{ key: string; message: string }> = [];

  for (const rawKey of keys) {
    const key = resolveAccountScopedKey(target.basePrefix, rawKey);
    const url = buildS3RequestUrl(toS3TargetConfig(target), key);
    const fetched = await dispatchS3Fetch(ctx, target, {
      label: "s3:delete-object",
      method: "DELETE",
      url,
      requireWriteAuth: true,
    });
    if (!fetched.ok) {
      if (fetched.errorCode === "subrequest-budget-exceeded" || fetched.status === 403) {
        return fetched;
      }
      failed.push({ key, message: fetched.message });
      continue;
    }
    if (fetched.response.ok || fetched.response.status === 404 || fetched.response.status === 204) {
      deletedKeys.push(key);
    } else {
      const mapped = await mapS3HttpFailure(fetched.response, "s3-delete-error");
      failed.push({ key, message: mapped.message });
    }
  }

  return { ok: true, deletedKeys, failed };
}

export async function createStorageDownloadUrl(
  target: StorageTargetDescriptor,
  rawKey: string,
  options?: { expiresInSec?: number; filename?: string }
): Promise<StorageDownloadUrlResult> {
  if (target.kind === "builtin-r2") {
    return { ok: true, mode: "stream-required", url: null, expiresAt: null };
  }

  const key = resolveAccountScopedKey(target.basePrefix, rawKey);
  if (target.publicBaseUrl) {
    const base = target.publicBaseUrl.replace(/\/+$/, "");
    const encoded = key
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/");
    return { ok: true, mode: "public", url: `${base}/${encoded}`, expiresAt: null };
  }

  if (target.accessMode === "public" || target.accessMode === "public-write") {
    if (!target.credentials) {
      const directUrl = buildS3RequestUrl(toS3TargetConfig(target), key).toString();
      return { ok: true, mode: "public", url: directUrl, expiresAt: null };
    }
  }

  if (!target.credentials) {
    return {
      ok: false,
      status: 400,
      errorCode: target.credentialProblem ?? "missing_secret",
      message: "Credentials are required to presign a private object download URL.",
    };
  }

  const expiresInSec = Math.max(60, Math.min(3600, Math.floor(options?.expiresInSec ?? 300)));
  const disposition = options?.filename
    ? `attachment; filename="${options.filename.replace(/["\\\r\n]/g, "_")}"`
    : undefined;
  const url = await presignS3GetUrl({
    target: toS3TargetConfig(target),
    objectKey: key,
    credentials: target.credentials,
    expiresInSec,
    responseContentDisposition: disposition,
  });
  return {
    ok: true,
    mode: "presigned",
    url,
    expiresAt: Date.now() + expiresInSec * 1000,
  };
}

/**
 * Perform a bounded live connectivity probe against any storage target (`S-03`).
 */
export async function testStorageConnection(
  ctx: StorageDriverContext,
  target: StorageTargetDescriptor
): Promise<StorageTestConnectionResult> {
  const startedAt = Date.now();
  const result = await listStorageObjects(ctx, target, { delimiter: "/", limit: 5 });
  const latencyMs = Math.max(0, Date.now() - startedAt);

  if (!result.ok) {
    const reachable =
      result.errorCode !== "network-error" &&
      result.errorCode !== "upstream-timeout" &&
      !result.errorCode.startsWith("ssrf-") &&
      result.errorCode !== "invalid-url" &&
      result.errorCode !== "missing-secret" &&
      result.errorCode !== "key_mismatch";

    return {
      ok: false,
      reachable,
      latencyMs,
      httpStatus: result.status,
      canList: false,
      sampleCount: 0,
      errorCode: result.errorCode,
      message: result.message,
    };
  }

  return {
    ok: true,
    reachable: true,
    latencyMs,
    httpStatus: 200,
    canList: true,
    sampleCount: result.objects.length + result.folders.length,
    errorCode: null,
    message:
      target.kind === "builtin-r2"
        ? `REPO_BUCKET online (${result.objects.length + result.folders.length} top entries sampled).`
        : `Connected cleanly (${result.objects.length + result.folders.length} top entries sampled in ${latencyMs}ms).`,
  };
}
