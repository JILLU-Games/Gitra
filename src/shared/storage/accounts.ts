/**
 * Shared types, validation rules, and key-classification helpers for
 * Admin Workspace R2/S3 storage management (`S-01`, `S-02`, `S-03`, `S-08`).
 *
 * Strictly browser-safe: zero Node or Workers runtime imports so both SSR/client
 * islands and Worker route/driver modules share one canonical contract.
 */

export const BUILTIN_R2_STORAGE_ID = "__builtin_r2__";
export const BUILTIN_R2_STORAGE_NAME = "Built-in Worker REPO_BUCKET (R2)";

export type StorageProvider = "r2" | "s3" | "s3-compatible";
export type StorageAccessMode = "private" | "public" | "public-write";
export type StorageAccountStatus = "untested" | "connected" | "error";
export type StorageCredentialStatus = "ok" | "public" | "key_mismatch" | "missing_secret";

export type StorageAccountSummary = {
  id: string;
  name: string;
  provider: StorageProvider;
  accessMode: StorageAccessMode;
  endpointUrl: string;
  region: string;
  bucket: string;
  basePrefix: string;
  publicBaseUrl: string;
  forcePathStyle: boolean;
  accessKeyPreview: string;
  hasCredentials: boolean;
  credentialStatus: StorageCredentialStatus;
  enabled: boolean;
  readOnlyConfig: boolean;
  notes: string;
  lastStatus: StorageAccountStatus;
  lastCheckedAt: number | null;
  lastLatencyMs: number | null;
  lastError: string;
  createdAt: number;
  updatedAt: number;
};

export type StorageTestConnectionResult = {
  ok: boolean;
  reachable: boolean;
  latencyMs: number;
  httpStatus: number | null;
  canList: boolean;
  sampleCount: number;
  errorCode: string | null;
  message: string;
};

export type StorageValidationResult =
  { ok: true; value: string } | { ok: false; code: string; message: string };

const METADATA_HOSTNAMES = new Set([
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "169.254.169.254",
  "100.100.100.200",
  "fd00:ec2::254",
]);

function normalizeHostname(rawHost: string): string {
  const lower = rawHost.trim().toLowerCase().replace(/\.$/, "");
  if (lower.startsWith("[") && lower.endsWith("]")) {
    return lower.slice(1, -1);
  }
  return lower;
}

function parseIpv4Octets(host: string): [number, number, number, number] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

function isDisallowedIpv4(octets: [number, number, number, number]): string | null {
  const [a, b] = octets;
  if (a === 0) return "ssrf-unspecified-ip";
  if (a === 127) return "ssrf-loopback";
  if (a === 169 && b === 254) return "ssrf-link-local-metadata";
  if (a === 10) return "ssrf-private-network";
  if (a === 172 && b >= 16 && b <= 31) return "ssrf-private-network";
  if (a === 192 && b === 168) return "ssrf-private-network";
  if (a === 100 && b >= 64 && b <= 127) return "ssrf-cgnat-blocked";
  return null;
}

function isDisallowedIpv6(host: string): string | null {
  const lower = host.toLowerCase();
  if (!lower.includes(":")) return null;
  if (lower === "::" || lower === "0:0:0:0:0:0:0:0") return "ssrf-unspecified-ip";
  if (lower === "::1" || lower === "0:0:0:0:0:0:0:1") return "ssrf-loopback";
  if (/^fe[89ab][0-9a-f]?:/.test(lower)) {
    return "ssrf-link-local-metadata";
  }
  if (lower.startsWith("fc") || lower.startsWith("fd")) return "ssrf-private-network";
  if (lower.startsWith("::ffff:")) {
    const mapped = lower.slice("::ffff:".length);
    const octets = parseIpv4Octets(mapped);
    if (octets) return isDisallowedIpv4(octets);
  }
  return null;
}

/**
 * Validate and normalize an R2/S3 endpoint URL against SSRF, metadata IPs,
 * embedded credentials, query/hash components, and unsafe protocols (`S-03`).
 */
export function validateStorageEndpointUrl(
  rawUrl: string,
  options?: { allowHttp?: boolean; allowPrivateNetwork?: boolean }
): StorageValidationResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, code: "empty-endpoint", message: "Endpoint URL is required." };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, code: "invalid-url", message: "Endpoint URL must be a valid HTTP(S) URL." };
  }

  const allowHttp = options?.allowHttp ?? true;
  const allowPrivateNetwork = options?.allowPrivateNetwork ?? false;

  if (parsed.protocol !== "https:" && (!allowHttp || parsed.protocol !== "http:")) {
    return {
      ok: false,
      code: "invalid-scheme",
      message: allowHttp
        ? "Endpoint URL must use https:// or http://."
        : "Endpoint URL must use https://.",
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      code: "embedded-credentials",
      message: "Endpoint URL must not contain embedded username or password credentials.",
    };
  }

  if (parsed.search || parsed.hash) {
    return {
      ok: false,
      code: "query-or-hash-forbidden",
      message: "Endpoint URL must not include query parameters or hash fragments.",
    };
  }

  const host = normalizeHostname(parsed.hostname);
  if (!host) {
    return { ok: false, code: "missing-host", message: "Endpoint URL must contain a hostname." };
  }

  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    METADATA_HOSTNAMES.has(host)
  ) {
    return {
      ok: false,
      code: "ssrf-blocked-host",
      message: `Endpoint host "${host}" is blocked for security reasons.`,
    };
  }

  if (!allowPrivateNetwork) {
    const v4 = parseIpv4Octets(host);
    if (v4) {
      const reason = isDisallowedIpv4(v4);
      if (reason) {
        return {
          ok: false,
          code: reason,
          message: `Private, loopback, or metadata IP "${host}" is not allowed as an endpoint.`,
        };
      }
    }
    const v6Reason = isDisallowedIpv6(host);
    if (v6Reason) {
      return {
        ok: false,
        code: v6Reason,
        message: `Private, loopback, or link-local IPv6 host "${host}" is not allowed as an endpoint.`,
      };
    }
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  const normalized = `${parsed.protocol}//${parsed.host}${cleanPath === "/" ? "" : cleanPath}`;
  return { ok: true, value: normalized };
}

/**
 * Validate optional custom public download/CDN base URL (`https://...` or `http://...`).
 * Empty input clears the custom public base URL cleanly.
 */
export function validatePublicBaseUrl(rawUrl: string): StorageValidationResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: true, value: "" };
  }
  return validateStorageEndpointUrl(trimmed, { allowHttp: true, allowPrivateNetwork: false });
}

/**
 * Normalize an account's base key prefix (`folder/sub/` or empty string).
 * Rejects `..` / `.` traversal segments and strips leading slashes.
 */
export function normalizeStorageBasePrefix(rawPrefix: string): StorageValidationResult {
  const collapsed = rawPrefix
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .replace(/\/{2,}/g, "/");
  if (!collapsed) {
    return { ok: true, value: "" };
  }
  const segments = collapsed.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") {
      return {
        ok: false,
        code: "invalid-prefix",
        message: "Base prefix cannot contain empty, '.', or '..' path segments.",
      };
    }
  }
  return { ok: true, value: `${segments.join("/")}/` };
}

/**
 * Normalize an object key or prefix query relative to bucket root.
 * Preserves trailing slash only when `preserveTrailingSlash` is true (prefix listing).
 */
export function normalizeStorageObjectKey(
  rawKey: string,
  options?: { allowEmpty?: boolean; preserveTrailingSlash?: boolean }
): StorageValidationResult {
  const allowEmpty = options?.allowEmpty ?? false;
  const preserveTrailingSlash = options?.preserveTrailingSlash ?? false;
  const hadTrailingSlash = rawKey.trim().endsWith("/");
  const cleaned = rawKey
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/\/{2,}/g, "/");
  const stripped = cleaned.replace(/\/+$/, "");

  if (!stripped) {
    if (allowEmpty) return { ok: true, value: "" };
    return { ok: false, code: "empty-key", message: "Object key cannot be empty." };
  }

  const segments = stripped.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") {
      return {
        ok: false,
        code: "invalid-key",
        message: "Object key contains invalid '.', '..', or empty segments.",
      };
    }
  }

  const joined = segments.join("/");
  return {
    ok: true,
    value: preserveTrailingSlash && hadTrailingSlash ? `${joined}/` : joined,
  };
}

/**
 * Join an account's `basePrefix` and a relative/UI key without duplicating prefix segments
 * or introducing `//`.
 */
export function resolveAccountScopedKey(basePrefix: string, key: string): string {
  const cleanKey = key.replace(/^\/+/, "");
  if (!basePrefix) return cleanKey;
  if (!cleanKey) return basePrefix;
  if (cleanKey.startsWith(basePrefix)) return cleanKey;
  return `${basePrefix}${cleanKey}`;
}

/**
 * Return true if an object key belongs to Durable Object Git pack/loose storage (`do/<id>/...`).
 */
export function isProtectedGitKey(key: string): boolean {
  const clean = key.replace(/^\/+/, "");
  return clean === "do" || clean.startsWith("do/");
}

/**
 * Return true if an object key belongs to site branding asset storage (`site-assets/...`).
 */
export function isBrandAssetKey(key: string): boolean {
  const clean = key.replace(/^\/+/, "");
  return clean === "site-assets" || clean.startsWith("site-assets/");
}

/**
 * Mask an Access Key ID for safe display in API JSON and UI tables without exposing secrets.
 */
export function maskAccessKeyId(accessKeyId: string): string {
  const trimmed = accessKeyId.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 4) return "****";
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}****${trimmed.slice(-2)}`;
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

/**
 * Default region string for Cloudflare R2 and generic S3 accounts.
 */
export function defaultRegionForProvider(provider: StorageProvider): string {
  return provider === "r2" ? "auto" : "us-east-1";
}

/**
 * Format byte sizes concisely for account analysis cards and file tables.
 */
export function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const rounded = unitIndex === 0 ? `${Math.round(value)}` : value.toFixed(value >= 10 ? 1 : 2);
  return `${rounded} ${units[unitIndex]}`;
}
