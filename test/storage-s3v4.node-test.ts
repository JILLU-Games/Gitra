import assert from "node:assert/strict";
import test from "node:test";

import {
  buildDeleteObjectsXml,
  buildS3RequestUrl,
  parseDeleteObjectsResultXml,
  parseListObjectsV2Xml,
  parseS3ErrorXml,
  presignS3GetUrl,
  signS3Request,
} from "@/worker/storage/s3v4";
import {
  deleteStorageObjects,
  listStorageObjects,
  putStorageObject,
  testStorageConnection,
  type StorageTargetDescriptor,
} from "@/worker/storage/client";

function mockWorkerEnv(): Env {
  return {
    LOG_LEVEL: "error",
  } as Env;
}

const SAMPLE_LIST_XML = `<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <Name>my-bucket</Name>
  <Prefix>backups/</Prefix>
  <KeyCount>1</KeyCount>
  <MaxKeys>100</MaxKeys>
  <IsTruncated>true</IsTruncated>
  <NextContinuationToken>next-token-123</NextContinuationToken>
  <CommonPrefixes>
    <Prefix>backups/2026/</Prefix>
  </CommonPrefixes>
  <Contents>
    <Key>backups/readme &amp; notes.txt</Key>
    <LastModified>2026-11-30T10:00:00.000Z</LastModified>
    <ETag>&quot;abc123def&quot;</ETag>
    <Size>2048</Size>
  </Contents>
</ListBucketResult>`;

test("builds path-style and virtual-hosted S3 URLs properly", () => {
  const pathUrl = buildS3RequestUrl(
    {
      endpointUrl: "https://acct.r2.cloudflarestorage.com",
      bucket: "git-store",
      region: "auto",
      forcePathStyle: true,
    },
    "folder/hello world.txt",
    { "list-type": "2", prefix: "folder/" }
  );
  assert.equal(pathUrl.hostname, "acct.r2.cloudflarestorage.com");
  assert.equal(pathUrl.pathname, "/git-store/folder/hello%20world.txt");
  assert.ok(pathUrl.search.includes("list-type=2"));

  const subpathUrl = buildS3RequestUrl(
    {
      endpointUrl: "https://files.example.org:9000/minio",
      bucket: "git-store",
      region: "us-east-1",
      forcePathStyle: true,
    },
    "docs/a.txt"
  );
  assert.equal(subpathUrl.pathname, "/minio/git-store/docs/a.txt");

  const vhostUrl = buildS3RequestUrl(
    {
      endpointUrl: "https://s3.us-east-1.amazonaws.com",
      bucket: "my-media",
      region: "us-east-1",
      forcePathStyle: false,
    },
    "assets/logo.png"
  );
  assert.equal(vhostUrl.hostname, "my-media.s3.us-east-1.amazonaws.com");
  assert.equal(vhostUrl.pathname, "/assets/logo.png");
});

test("signs S3v4 requests and generates query-presigned GET URLs", async () => {
  const url = new URL("https://acct.r2.cloudflarestorage.com/my-bucket?list-type=2");
  const headers = await signS3Request({
    method: "GET",
    url,
    region: "auto",
    credentials: {
      accessKeyId: "AKIAEXAMPLE123",
      secretAccessKey: "secretExampleKey999",
    },
    now: new Date("2026-11-30T12:00:00.000Z"),
  });

  assert.equal(headers["x-amz-date"], "20261130T120000Z");
  assert.match(
    headers["authorization"] ?? "",
    /^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE123\/20261130\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/
  );

  const presigned = await presignS3GetUrl({
    target: {
      endpointUrl: "https://acct.r2.cloudflarestorage.com",
      bucket: "my-bucket",
      region: "auto",
      forcePathStyle: true,
    },
    objectKey: "docs/report.pdf",
    credentials: {
      accessKeyId: "AKIAEXAMPLE123",
      secretAccessKey: "secretExampleKey999",
    },
    expiresInSec: 300,
    now: new Date("2026-11-30T12:00:00.000Z"),
  });
  const parsedPresigned = new URL(presigned);
  assert.equal(parsedPresigned.searchParams.get("X-Amz-Algorithm"), "AWS4-HMAC-SHA256");
  assert.equal(parsedPresigned.searchParams.get("X-Amz-Expires"), "300");
  assert.match(parsedPresigned.searchParams.get("X-Amz-Signature") ?? "", /^[0-9a-f]{64}$/);
});

test("parses ListObjectsV2, S3 Error, and DeleteResult XML via htmlparser2", () => {
  const page = parseListObjectsV2Xml(SAMPLE_LIST_XML);
  assert.ok(page);
  assert.equal(page.isTruncated, true);
  assert.equal(page.nextContinuationToken, "next-token-123");
  assert.deepEqual(page.commonPrefixes, ["backups/2026/"]);
  assert.equal(page.contents[0]?.key, "backups/readme & notes.txt");
  assert.equal(page.contents[0]?.size, 2048);
  assert.equal(page.contents[0]?.etag, "abc123def");

  assert.equal(parseListObjectsV2Xml("<html><body>Not S3</body></html>"), null);

  const err = parseS3ErrorXml(
    `<Error><Code>AccessDenied</Code><Message>Access Denied</Message><RequestId>req-1</RequestId></Error>`
  );
  assert.deepEqual(err, {
    code: "AccessDenied",
    message: "Access Denied",
    requestId: "req-1",
  });

  const deleteXml = buildDeleteObjectsXml(["a.txt", "b/c.bin", "../evil"]);
  assert.ok(deleteXml.includes("<Key>a.txt</Key>"));
  assert.ok(!deleteXml.includes("evil"));

  const deleteRes = parseDeleteObjectsResultXml(
    `<DeleteResult><Deleted><Key>a.txt</Key></Deleted><Error><Key>b/c.bin</Key><Code>AccessDenied</Code><Message>Denied</Message></Error></DeleteResult>`
  );
  assert.deepEqual(deleteRes.deletedKeys, ["a.txt"]);
  assert.equal(deleteRes.errors.length, 1);
});

test("driver handles public read-only bucket, HTML mismatch, and signed connection test", async () => {
  const publicTarget: StorageTargetDescriptor = {
    kind: "s3",
    accountId: "acc-pub",
    provider: "s3",
    accessMode: "public",
    endpointUrl: "https://s3.us-east-1.amazonaws.com",
    region: "us-east-1",
    bucket: "open-data",
    basePrefix: "",
    publicBaseUrl: "",
    forcePathStyle: true,
    credentials: null,
  };

  let capturedAuthHeader: string | null = null;
  const listed = await listStorageObjects(
    {
      env: mockWorkerEnv(),
      fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
        const hdrs = new Headers(init?.headers);
        capturedAuthHeader = hdrs.get("authorization");
        return new Response(SAMPLE_LIST_XML, { status: 200 });
      }) as typeof fetch,
    },
    publicTarget
  );
  assert.equal(capturedAuthHeader, null);
  assert.equal(listed.ok, true);
  if (listed.ok) {
    assert.equal(listed.folders.length, 1);
    assert.equal(listed.objects.length, 1);
  }

  // Public read-only blocks put/delete before any network call
  const writeBlocked = await putStorageObject(
    { env: mockWorkerEnv() },
    publicTarget,
    "test.txt",
    new Uint8Array([1, 2, 3]),
    "text/plain"
  );
  assert.equal(writeBlocked.ok, false);
  if (!writeBlocked.ok) {
    assert.equal(writeBlocked.errorCode, "public-read-only");
  }

  const deleteBlocked = await deleteStorageObjects({ env: mockWorkerEnv() }, publicTarget, [
    "test.txt",
  ]);
  assert.equal(deleteBlocked.ok, false);

  // Connection test catches HTML endpoints returning 200
  const connHtml = await testStorageConnection(
    {
      env: mockWorkerEnv(),
      fetchImpl: (async () =>
        new Response("<html>Dashboard</html>", { status: 200 })) as typeof fetch,
    },
    publicTarget
  );
  assert.equal(connHtml.ok, false);
  assert.equal(connHtml.errorCode, "invalid-s3-xml");
});
