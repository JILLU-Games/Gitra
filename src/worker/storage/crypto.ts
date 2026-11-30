import { loadSessionConfig } from "@/worker/auth/session";
import type { StorageAccessMode, StorageCredentialStatus } from "@/shared/storage/accounts";
import type { StorageAccountRow } from "@/worker/db/d1/schema/storageAccounts";

/**
 * AES-256-GCM at-rest vault for R2/S3 credentials stored in D1 (`S-01`, `S-08`).
 *
 * Uses `loadSessionConfig(env)` + `HKDF(SHA-256)` with a distinct purpose string
 * (`goc-storage-credentials-v1`) so zero extra Cloudflare deployment secrets are
 * needed (`F-20`) while staying cryptographically domain-separated from browser sessions.
 */

const STORAGE_SECRET_PREFIX = "goc_stsec_";
const STORAGE_SECRET_PURPOSE = "goc-storage-credentials-v1";
const AES_GCM_IV_LENGTH = 12;
const AES_KEY_BIT_LENGTH = 256;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export type SealStorageSecretResult =
  { ok: true; sealed: string } | { ok: false; reason: "missing_session_secret" | "empty_secret" };

export type UnsealStorageSecretResult =
  | { ok: true; plaintext: string }
  | { ok: false; reason: "missing_session_secret" | "malformed" | "decrypt_failed" };

function base64UrlEncode(bytes: Uint8Array | ArrayBuffer): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (let i = 0; i < view.length; i += 1) {
    binary += String.fromCharCode(view[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(input: string): Uint8Array<ArrayBuffer> {
  const padded = input
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(input.length + ((4 - (input.length % 4)) % 4), "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function randomIvBytes(): Uint8Array<ArrayBuffer> {
  const iv = new Uint8Array(new ArrayBuffer(AES_GCM_IV_LENGTH));
  crypto.getRandomValues(iv);
  return iv;
}

async function deriveStorageAesKey(secret: string): Promise<CryptoKey> {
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
      info: textEncoder.encode(STORAGE_SECRET_PURPOSE),
    },
    baseKey,
    { name: "AES-GCM", length: AES_KEY_BIT_LENGTH },
    false,
    ["encrypt", "decrypt"]
  );
}

export async function sealStorageSecret(
  env: Env,
  plaintext: string
): Promise<SealStorageSecretResult> {
  if (!plaintext) {
    return { ok: false, reason: "empty_secret" };
  }
  const config = loadSessionConfig(env);
  if (!config.ok) {
    return { ok: false, reason: config.reason };
  }
  const key = await deriveStorageAesKey(config.secret);
  const iv = randomIvBytes();
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    textEncoder.encode(plaintext)
  );
  const sealed = new Uint8Array(iv.length + ciphertext.byteLength);
  sealed.set(iv, 0);
  sealed.set(new Uint8Array(ciphertext), iv.length);
  return { ok: true, sealed: `${STORAGE_SECRET_PREFIX}${base64UrlEncode(sealed)}` };
}

export async function unsealStorageSecret(
  env: Env,
  sealed: string
): Promise<UnsealStorageSecretResult> {
  if (!sealed.startsWith(STORAGE_SECRET_PREFIX)) {
    return { ok: false, reason: "malformed" };
  }
  const config = loadSessionConfig(env);
  if (!config.ok) {
    return { ok: false, reason: config.reason };
  }
  let raw: Uint8Array<ArrayBuffer>;
  try {
    raw = base64UrlDecode(sealed.slice(STORAGE_SECRET_PREFIX.length));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (raw.length <= AES_GCM_IV_LENGTH) {
    return { ok: false, reason: "malformed" };
  }
  const iv = raw.subarray(0, AES_GCM_IV_LENGTH);
  const ciphertext = raw.subarray(AES_GCM_IV_LENGTH);
  try {
    const key = await deriveStorageAesKey(config.secret);
    const plaintextBuffer = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
    return { ok: true, plaintext: textDecoder.decode(plaintextBuffer) };
  } catch {
    // Non-throwing tagged failure (`S-08`): isolate restarts in dev without SESSION_SECRET
    // or a rotated SESSION_SECRET surface cleanly as `decrypt_failed` / `key_mismatch`.
    return { ok: false, reason: "decrypt_failed" };
  }
}

export async function resolveAccountCredentialStatus(
  env: Env,
  account: Pick<StorageAccountRow, "accessMode" | "accessKeyIdEnc" | "secretAccessKeyEnc">
): Promise<StorageCredentialStatus> {
  const mode: StorageAccessMode = account.accessMode;
  if (mode === "public" || mode === "public-write") {
    if (!account.accessKeyIdEnc && !account.secretAccessKeyEnc) {
      return "public";
    }
  }
  if (!account.accessKeyIdEnc || !account.secretAccessKeyEnc) {
    return mode === "private" ? "missing_secret" : "public";
  }
  const [keyRes, secretRes] = await Promise.all([
    unsealStorageSecret(env, account.accessKeyIdEnc),
    unsealStorageSecret(env, account.secretAccessKeyEnc),
  ]);
  if (keyRes.ok && secretRes.ok) {
    return "ok";
  }
  if (
    (!keyRes.ok && keyRes.reason === "missing_session_secret") ||
    (!secretRes.ok && secretRes.reason === "missing_session_secret")
  ) {
    return "missing_secret";
  }
  return "key_mismatch";
}
