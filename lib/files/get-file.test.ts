import { DocumentStorageType } from "@prisma/client";
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { getFile } from "./get-file";

const TEAM_A = "clteamaaaaaaaaaaaaaaaaaaa";
const TEAM_B = "clteambbbbbbbbbbbbbbbbbbb";
const KEY_A = `${TEAM_A}/doc_upload_a/board-pack.pdf`;

type FetchCall = { url: string; init: RequestInit };
let calls: FetchCall[] = [];
const originalFetch = globalThis.fetch;
const originalEnv = {
  INTERNAL_API_KEY: process.env.INTERNAL_API_KEY,
  NEXT_PUBLIC_BASE_URL: process.env.NEXT_PUBLIC_BASE_URL,
};

beforeEach(() => {
  calls = [];
  process.env.INTERNAL_API_KEY = "internal-test-secret";
  process.env.NEXT_PUBLIC_BASE_URL = "https://app.example.test";
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify({ url: "https://cdn.example.test/s" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const [name, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function sentBody(call: FetchCall) {
  return JSON.parse(String(call.init.body));
}

test("server-side: asks the internal signer with the authorised team", async () => {
  const url = await getFile({
    type: DocumentStorageType.S3_PATH,
    data: KEY_A,
    teamId: TEAM_A,
  });
  assert.equal(url, "https://cdn.example.test/s");
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    "https://app.example.test/api/file/s3/get-presigned-get-url",
  );
  assert.deepEqual(sentBody(calls[0]), { key: KEY_A, teamId: TEAM_A });
});

test("server-side: forwards dataroom context for dataroom documents", async () => {
  await getFile({
    type: DocumentStorageType.S3_PATH,
    data: KEY_A,
    teamId: TEAM_A,
    dataroomId: "clroomaaaaaaaaaaaaaaaaaaa",
    documentId: "cldocumentaaaaaaaaaaaaaaa",
    isDownload: true,
  });
  assert.deepEqual(sentBody(calls[0]), {
    key: KEY_A,
    teamId: TEAM_A,
    dataroomId: "clroomaaaaaaaaaaaaaaaaaaa",
    documentId: "cldocumentaaaaaaaaaaaaaaa",
  });
});

test("refuses a cross-team key before any signing request", async () => {
  await assert.rejects(
    getFile({
      type: DocumentStorageType.S3_PATH,
      data: KEY_A,
      teamId: TEAM_B,
    }),
    {
      name: "ObjectKeyAuthorizationError",
      status: 403,
      reason: "team_mismatch",
    },
  );
  assert.equal(calls.length, 0);
});

test("refuses a malformed key before any signing request", async () => {
  for (const data of [
    `${TEAM_A}/../${TEAM_B}/doc/f.pdf`,
    `${TEAM_A}/doc/%2e%2e/f.pdf`,
    `/${KEY_A}`,
  ]) {
    await assert.rejects(
      getFile({ type: DocumentStorageType.S3_PATH, data, teamId: TEAM_A }),
      { name: "ObjectKeyAuthorizationError", status: 400 },
      data,
    );
  }
  assert.equal(calls.length, 0);
});

test("browser-side: sends the team to the session proxy", async () => {
  delete process.env.INTERNAL_API_KEY;
  await getFile({
    type: DocumentStorageType.S3_PATH,
    data: KEY_A,
    teamId: TEAM_A,
  });
  assert.equal(calls[0].url, "/api/file/s3/get-presigned-get-url-proxy");
  assert.deepEqual(sentBody(calls[0]), { key: KEY_A, teamId: TEAM_A });
});

test("Vercel Blob URLs are returned unchanged and never hit the signer", async () => {
  const blobUrl = "https://blob.example.test/file.pdf";
  const url = await getFile({
    type: DocumentStorageType.VERCEL_BLOB,
    data: blobUrl,
    teamId: TEAM_A,
  });
  assert.equal(url, blobUrl);
  assert.equal(calls.length, 0);
});
