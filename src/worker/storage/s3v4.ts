import { parseDocument } from "htmlparser2";
import { Element, isTag, isText } from "domhandler";

import { bytesToHex } from "@/worker/common/hex";
import { normalizeStorageObjectKey } from "@/shared/storage/accounts";

/**
 * Zero-dependency WebCrypto AWS Signature v4 signer, URL builder, presigned GET
 * generator, and S3 XML parser (`ListObjectsV2`, `<Error>`, `DeleteObjects`).
 *
 * Designed specifically for Cloudflare Workers (`crypto.subtle` only, zero AWS SDK).
 */

const textEncoder = new TextEncoder();

export type S3Credentials = {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
};

export type S3TargetConfig = {
  endpointUrl: string;
  bucket: string;
  region: string;
  forcePathStyle: boolean;
};

export type S3ListObjectsPage = {
  isTruncated: boolean;
  nextContinuationToken: string | null;
  commonPrefixes: string[];
  contents: Array<{
    key: string;
    size: number;
    lastModified: number | null;
    etag: string;
  }>;
};

export type S3ErrorDetails = {
  code: string | null;
  message: string | null;
  requestId: string | null;
};

export type S3DeleteObjectsResult = {
  deletedKeys: string[];
  errors: Array<{ key: string; code: string; message: string }>;
};

export function encodeS3UriComponent(input: string): string {
  return encodeURIComponent(input).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function encodeS3ObjectPathSegments(objectKey: string): string {
  if (!objectKey) return "";
  return objectKey
    .split("/")
    .map((segment) => encodeS3UriComponent(segment))
    .join("/");
}

/**
 * Format an ISO-8601 basic SigV4 date/time pair (`amzDate` + `dateStamp`).
 */
export function formatSigV4Timestamps(date: Date = new Date()): {
  amzDate: string;
  dateStamp: string;
} {
  const iso = date.toISOString(); // YYYY-MM-DDTHH:mm:ss.sssZ
  const compact = iso.replace(/[:-]|\.\d{3}/g, "");
  return {
    amzDate: compact,
    dateStamp: compact.slice(0, 8),
  };
}

/**
 * Build the concrete request URL for path-style or virtual-hosted S3 addressing.
 */
export function buildS3RequestUrl(
  target: S3TargetConfig,
  objectKey?: string,
  queryParams?: Record<string, string | undefined>
): URL {
  const base = new URL(target.endpointUrl);
  const basePath = base.pathname.replace(/^\/+|\/+$/g, "");
  const cleanKey = objectKey ? objectKey.replace(/^\/+/, "") : "";
  const encodedKey = encodeS3ObjectPathSegments(cleanKey);

  if (target.forcePathStyle) {
    const encodedBucket = encodeS3UriComponent(target.bucket);
    const parts = [basePath, encodedBucket, encodedKey].filter((part) => part.length > 0);
    base.pathname = `/${parts.join("/")}`;
  } else {
    const hostPrefix = `${target.bucket}.`;
    if (!base.hostname.toLowerCase().startsWith(hostPrefix.toLowerCase())) {
      base.hostname = `${target.bucket}.${base.hostname}`;
    }
    const parts = [basePath, encodedKey].filter((part) => part.length > 0);
    base.pathname = parts.length > 0 ? `/${parts.join("/")}` : "/";
  }

  base.search = "";
  if (queryParams) {
    const keys = Object.keys(queryParams).sort();
    const pairs: string[] = [];
    for (const k of keys) {
      const val = queryParams[k];
      if (val === undefined) continue;
      pairs.push(`${encodeS3UriComponent(k)}=${encodeS3UriComponent(val)}`);
    }
    if (pairs.length > 0) {
      base.search = `?${pairs.join("&")}`;
    }
  }

  return base;
}

function buildCanonicalQuery(url: URL): string {
  const pairs: Array<[string, string]> = [];
  url.searchParams.forEach((value, key) => {
    pairs.push([encodeS3UriComponent(key), encodeS3UriComponent(value)]);
  });
  pairs.sort((a, b) =>
    a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1
  );
  return pairs.map(([k, v]) => `${k}=${v}`).join("&");
}

export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? textEncoder.encode(data) : new Uint8Array(data);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return bytesToHex(new Uint8Array(digest));
}

async function hmacSha256(keyBytes: Uint8Array, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    new Uint8Array(keyBytes),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, textEncoder.encode(message));
  return new Uint8Array(sig);
}

async function deriveSigningKey(
  secretAccessKey: string,
  dateStamp: string,
  region: string,
  service: string
): Promise<Uint8Array> {
  const kDate = await hmacSha256(textEncoder.encode(`AWS4${secretAccessKey}`), dateStamp);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, service);
  return hmacSha256(kService, "aws4_request");
}

/**
 * Sign an outbound S3/R2 HTTP request with AWS Signature Version 4 headers.
 */
export async function signS3Request(options: {
  method: "GET" | "HEAD" | "PUT" | "POST" | "DELETE";
  url: URL;
  region: string;
  credentials: S3Credentials;
  headers?: Record<string, string>;
  payload?: string | Uint8Array | null;
  now?: Date;
}): Promise<Record<string, string>> {
  const { amzDate, dateStamp } = formatSigV4Timestamps(options.now);
  const region = options.region.trim() || "auto";
  const payloadHash = await sha256Hex(options.payload ?? "");

  const canonicalHeadersMap = new Map<string, string>();
  canonicalHeadersMap.set("host", options.url.host);
  canonicalHeadersMap.set("x-amz-content-sha256", payloadHash);
  canonicalHeadersMap.set("x-amz-date", amzDate);
  if (options.credentials.sessionToken) {
    canonicalHeadersMap.set("x-amz-security-token", options.credentials.sessionToken.trim());
  }

  const outputHeaders: Record<string, string> = {
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  if (options.credentials.sessionToken) {
    outputHeaders["x-amz-security-token"] = options.credentials.sessionToken.trim();
  }

  if (options.headers) {
    for (const [rawKey, rawVal] of Object.entries(options.headers)) {
      const lowerKey = rawKey.toLowerCase();
      const trimmedVal = rawVal.trim().replace(/\s+/g, " ");
      outputHeaders[rawKey] = trimmedVal;
      // Exclude non-essential headers unless signed explicitly; sign content-type & content-md5.
      if (lowerKey === "content-type" || lowerKey === "content-md5") {
        canonicalHeadersMap.set(lowerKey, trimmedVal);
      }
    }
  }

  const sortedHeaderKeys = Array.from(canonicalHeadersMap.keys()).sort();
  const canonicalHeaders = sortedHeaderKeys
    .map((key) => `${key}:${canonicalHeadersMap.get(key) ?? ""}\n`)
    .join("");
  const signedHeaders = sortedHeaderKeys.join(";");
  const canonicalUri = options.url.pathname || "/";
  const canonicalQuery = buildCanonicalQuery(options.url);

  const canonicalRequest = [
    options.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256Hex(canonicalRequest)].join(
    "\n"
  );

  const signingKey = await deriveSigningKey(
    options.credentials.secretAccessKey,
    dateStamp,
    region,
    "s3"
  );
  const signature = bytesToHex(await hmacSha256(signingKey, stringToSign));

  outputHeaders["authorization"] =
    `AWS4-HMAC-SHA256 Credential=${options.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return outputHeaders;
}

/**
 * Generate an AWS SigV4 query-presigned GET URL for direct object downloads (`expiresInSec` 60..3600).
 */
export async function presignS3GetUrl(options: {
  target: S3TargetConfig;
  objectKey: string;
  credentials: S3Credentials;
  expiresInSec?: number;
  responseContentDisposition?: string;
  now?: Date;
}): Promise<string> {
  const expires = Math.max(60, Math.min(3600, Math.floor(options.expiresInSec ?? 300)));
  const { amzDate, dateStamp } = formatSigV4Timestamps(options.now);
  const region = options.target.region.trim() || "auto";
  const scope = `${dateStamp}/${region}/s3/aws4_request`;

  const queryParams: Record<string, string | undefined> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${options.credentials.accessKeyId}/${scope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(expires),
    "X-Amz-SignedHeaders": "host",
  };
  if (options.credentials.sessionToken) {
    queryParams["X-Amz-Security-Token"] = options.credentials.sessionToken.trim();
  }
  if (options.responseContentDisposition) {
    queryParams["response-content-disposition"] = options.responseContentDisposition;
  }

  const url = buildS3RequestUrl(options.target, options.objectKey, queryParams);
  const canonicalRequest = [
    "GET",
    url.pathname || "/",
    buildCanonicalQuery(url),
    `host:${url.host}\n`,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256Hex(canonicalRequest)].join(
    "\n"
  );

  const signingKey = await deriveSigningKey(
    options.credentials.secretAccessKey,
    dateStamp,
    region,
    "s3"
  );
  const signature = bytesToHex(await hmacSha256(signingKey, stringToSign));
  return `${url.toString()}&X-Amz-Signature=${signature}`;
}

function readElementText(el: Element): string {
  let text = "";
  for (const child of el.children) {
    if (isText(child)) {
      text += child.data;
    } else if (isTag(child)) {
      text += readElementText(child);
    }
  }
  return text.trim();
}

function findChildElement(parent: Element, name: string): Element | null {
  const lower = name.toLowerCase();
  for (const child of parent.children) {
    if (isTag(child) && child.name.toLowerCase() === lower) {
      return child;
    }
  }
  return null;
}

function findChildElements(parent: Element, name: string): Element[] {
  const lower = name.toLowerCase();
  const out: Element[] = [];
  for (const child of parent.children) {
    if (isTag(child) && child.name.toLowerCase() === lower) {
      out.push(child);
    }
  }
  return out;
}

function findRootElement(xml: string, expectedNames: string[]): Element | null {
  const doc = parseDocument(xml, { xmlMode: true, decodeEntities: true });
  const expectedLower = new Set(expectedNames.map((n) => n.toLowerCase()));
  for (const node of doc.children) {
    if (isTag(node) && expectedLower.has(node.name.toLowerCase())) {
      return node;
    }
  }
  return null;
}

/**
 * Parse S3/R2 `ListObjectsV2` XML response using `htmlparser2` in strict XML mode.
 */
export function parseListObjectsV2Xml(xml: string): S3ListObjectsPage | null {
  const root = findRootElement(xml, ["ListBucketResult"]);
  if (!root) return null;

  const isTruncatedEl = findChildElement(root, "IsTruncated");
  const nextTokenEl = findChildElement(root, "NextContinuationToken");

  const commonPrefixes: string[] = [];
  for (const cpEl of findChildElements(root, "CommonPrefixes")) {
    const prefixEl = findChildElement(cpEl, "Prefix");
    if (prefixEl) {
      const val = readElementText(prefixEl);
      if (val) commonPrefixes.push(val);
    }
  }

  const contents: S3ListObjectsPage["contents"] = [];
  for (const itemEl of findChildElements(root, "Contents")) {
    const keyEl = findChildElement(itemEl, "Key");
    if (!keyEl) continue;
    const key = readElementText(keyEl);
    if (!key) continue;

    const sizeEl = findChildElement(itemEl, "Size");
    const lastModEl = findChildElement(itemEl, "LastModified");
    const etagEl = findChildElement(itemEl, "ETag");

    const parsedSize = sizeEl ? Number.parseInt(readElementText(sizeEl), 10) : 0;
    const parsedTime = lastModEl ? Date.parse(readElementText(lastModEl)) : NaN;
    const rawEtag = etagEl ? readElementText(etagEl) : "";

    contents.push({
      key,
      size: Number.isFinite(parsedSize) && parsedSize >= 0 ? parsedSize : 0,
      lastModified: Number.isFinite(parsedTime) ? parsedTime : null,
      etag: rawEtag.replace(/^"|"$/g, ""),
    });
  }

  return {
    isTruncated: isTruncatedEl ? readElementText(isTruncatedEl).toLowerCase() === "true" : false,
    nextContinuationToken: nextTokenEl ? readElementText(nextTokenEl) || null : null,
    commonPrefixes,
    contents,
  };
}

/**
 * Parse S3 `<Error>` XML payload (`<Code>`, `<Message>`, `<RequestId>`).
 */
export function parseS3ErrorXml(xml: string): S3ErrorDetails | null {
  const root = findRootElement(xml, ["Error"]);
  if (!root) return null;
  const codeEl = findChildElement(root, "Code");
  const msgEl = findChildElement(root, "Message");
  const reqEl = findChildElement(root, "RequestId");
  return {
    code: codeEl ? readElementText(codeEl) || null : null,
    message: msgEl ? readElementText(msgEl) || null : null,
    requestId: reqEl ? readElementText(reqEl) || null : null,
  };
}

function escapeXmlText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Build S3 `DeleteObjects` (`POST /?delete`) XML payload and its MD5 base64 digest.
 * Note: S3 requires a valid XML body with sanitized object keys.
 */
export function buildDeleteObjectsXml(keys: string[]): string {
  const entries: string[] = [];
  for (const key of keys) {
    const clean = normalizeStorageObjectKey(key);
    if (!clean.ok) continue;
    entries.push(`<Object><Key>${escapeXmlText(clean.value)}</Key></Object>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?><Delete>${entries.join("")}</Delete>`;
}

/**
 * Parse S3 `DeleteResult` XML payload (`<Deleted>`, `<Error>`).
 */
export function parseDeleteObjectsResultXml(xml: string): S3DeleteObjectsResult {
  const root = findRootElement(xml, ["DeleteResult"]);
  if (!root) {
    return { deletedKeys: [], errors: [] };
  }
  const deletedKeys: string[] = [];
  for (const delEl of findChildElements(root, "Deleted")) {
    const keyEl = findChildElement(delEl, "Key");
    if (keyEl) {
      const k = readElementText(keyEl);
      if (k) deletedKeys.push(k);
    }
  }
  const errors: S3DeleteObjectsResult["errors"] = [];
  for (const errEl of findChildElements(root, "Error")) {
    const keyEl = findChildElement(errEl, "Key");
    const codeEl = findChildElement(errEl, "Code");
    const msgEl = findChildElement(errEl, "Message");
    errors.push({
      key: keyEl ? readElementText(keyEl) : "",
      code: codeEl ? readElementText(codeEl) : "DeleteError",
      message: msgEl ? readElementText(msgEl) : "Failed to delete object",
    });
  }
  return { deletedKeys, errors };
}
