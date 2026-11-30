import { describe, expect, it } from "vitest";

import {
  BUILTIN_R2_STORAGE_ID,
  defaultRegionForProvider,
  formatStorageBytes,
  isBrandAssetKey,
  isProtectedGitKey,
  maskAccessKeyId,
  normalizeStorageBasePrefix,
  normalizeStorageObjectKey,
  resolveAccountScopedKey,
  validatePublicBaseUrl,
  validateStorageEndpointUrl,
} from "@/shared/storage/accounts";
import {
  resolveAccountCredentialStatus,
  sealStorageSecret,
  unsealStorageSecret,
} from "@/worker/storage/crypto";

function mockEnv(overrides?: Partial<Env>): Env {
  return {
    SESSION_SECRET: "unit-test-super-secret-value-0001",
    AUTH_MODE: "production",
    ...overrides,
  } as Env;
}

describe("R2/S3 storage endpoint SSRF guard & key helpers (S-03)", () => {
  it("accepts valid HTTPS R2 and S3 endpoints while stripping trailing slashes", () => {
    const r2 = validateStorageEndpointUrl("https://abc123.r2.cloudflarestorage.com/");
    expect(r2).toEqual({ ok: true, value: "https://abc123.r2.cloudflarestorage.com" });

    const s3 = validateStorageEndpointUrl("https://s3.us-east-1.amazonaws.com");
    expect(s3).toEqual({ ok: true, value: "https://s3.us-east-1.amazonaws.com" });

    const custom = validateStorageEndpointUrl("https://files.example.org:9000/s3/");
    expect(custom).toEqual({ ok: true, value: "https://files.example.org:9000/s3" });
  });

  it("blocks localhost, loopback, RFC1918, cloud metadata IPs, embedded creds, and queries", () => {
    const blockedUrls = [
      "http://localhost:9000",
      "https://sub.localhost/bucket",
      "https://127.0.0.1:9000",
      "https://[::1]:9000",
      "https://169.254.169.254/latest/meta-data",
      "http://100.100.100.200/latest/meta-data",
      "https://metadata.google.internal",
      "https://10.0.0.5",
      "https://172.16.4.12",
      "https://192.168.1.50",
      "https://[fd00::1]/bucket",
      "https://[febf::1]/bucket",
      "https://user:pass@s3.example.com",
      "https://s3.example.com?foo=bar",
      "https://s3.example.com#frag",
      "ftp://s3.example.com",
    ];
    for (const candidate of blockedUrls) {
      const res = validateStorageEndpointUrl(candidate);
      expect(res.ok, `expected blocked: ${candidate}`).toBe(false);
    }
    expect(validatePublicBaseUrl("").ok).toBe(true);
    expect(validatePublicBaseUrl("http://127.0.0.1:8787").ok).toBe(false);
  });

  it("normalizes prefixes/object keys and stops dot-segment traversal", () => {
    expect(normalizeStorageBasePrefix("/backups/2026//")).toEqual({
      ok: true,
      value: "backups/2026/",
    });
    expect(normalizeStorageBasePrefix("///")).toEqual({ ok: true, value: "" });
    expect(normalizeStorageBasePrefix("../etc").ok).toBe(false);

    expect(normalizeStorageObjectKey("/folder/file.txt")).toEqual({
      ok: true,
      value: "folder/file.txt",
    });
    expect(normalizeStorageObjectKey("folder/", { preserveTrailingSlash: true })).toEqual({
      ok: true,
      value: "folder/",
    });
    expect(normalizeStorageObjectKey("a/../b").ok).toBe(false);
    expect(normalizeStorageObjectKey("./secret").ok).toBe(false);
    expect(resolveAccountScopedKey("backups/", "snap.tar.gz")).toBe("backups/snap.tar.gz");
    expect(resolveAccountScopedKey("backups/", "backups/snap.tar.gz")).toBe("backups/snap.tar.gz");
  });

  it("classifies protected Git do/ objects, brand assets, masks keys, and formats sizes", () => {
    expect(BUILTIN_R2_STORAGE_ID).toBe("__builtin_r2__");
    expect(isProtectedGitKey("do/repo123/objects/pack/abc.pack")).toBe(true);
    expect(isProtectedGitKey("backups/do/repo.pack")).toBe(false);
    expect(isBrandAssetKey("site-assets/logo")).toBe(true);
    expect(maskAccessKeyId("AKIAIOSFODNN7EXAMPLE")).toBe("AKIA...MPLE");
    expect(maskAccessKeyId("abc")).toBe("****");
    expect(defaultRegionForProvider("r2")).toBe("auto");
    expect(defaultRegionForProvider("s3")).toBe("us-east-1");
    expect(formatStorageBytes(0)).toBe("0 B");
    expect(formatStorageBytes(1536)).toBe("1.50 KB");
  });
});

describe("HKDF/AES-GCM storage credential vault (S-01, S-08)", () => {
  it("encrypts and decrypts secrets round-trip with HKDF domain separation", async () => {
    const env = mockEnv();
    const sealed = await sealStorageSecret(env, "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY");
    expect(sealed.ok).toBe(true);
    if (!sealed.ok) return;

    expect(sealed.sealed.startsWith("goc_stsec_")).toBe(true);
    expect(sealed.sealed).not.toContain("wJalrXUtnFEMI");

    const unsealed = await unsealStorageSecret(env, sealed.sealed);
    expect(unsealed).toEqual({
      ok: true,
      plaintext: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    });
  });

  it("returns non-throwing key_mismatch when SESSION_SECRET rotates (S-08)", async () => {
    const originalEnv = mockEnv({ SESSION_SECRET: "secret-alpha-12345" });
    const rotatedEnv = mockEnv({ SESSION_SECRET: "secret-beta-67890" });

    const sealedKey = await sealStorageSecret(originalEnv, "AKIA1234567890");
    const sealedSecret = await sealStorageSecret(originalEnv, "super-secret-value");
    expect(sealedKey.ok && sealedSecret.ok).toBe(true);
    if (!sealedKey.ok || !sealedSecret.ok) return;

    const failed = await unsealStorageSecret(rotatedEnv, sealedSecret.sealed);
    expect(failed).toEqual({ ok: false, reason: "decrypt_failed" });

    const status = await resolveAccountCredentialStatus(rotatedEnv, {
      accessMode: "private",
      accessKeyIdEnc: sealedKey.sealed,
      secretAccessKeyEnc: sealedSecret.sealed,
    });
    expect(status).toBe("key_mismatch");
  });

  it("fails closed when SESSION_SECRET is missing in production", async () => {
    const envNoSecret = mockEnv({ SESSION_SECRET: "" });
    const sealed = await sealStorageSecret(envNoSecret, "AKIA123");
    expect(sealed).toEqual({ ok: false, reason: "missing_session_secret" });

    const publicStatus = await resolveAccountCredentialStatus(envNoSecret, {
      accessMode: "public",
      accessKeyIdEnc: "",
      secretAccessKeyEnc: "",
    });
    expect(publicStatus).toBe("public");
  });
});
