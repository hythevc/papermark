import { DocumentStorageType } from "@prisma/client";
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { signPageFileOrNull } from "./sign-page-file";

const TEAM_A = "clteamaaaaaaaaaaaaaaaaaaa";
const TEAM_B = "clteambbbbbbbbbbbbbbbbbbb";
const PAGE_KEY = `${TEAM_A}/doc_upload_a/clversion0000000000000/page-1.png`;

let fetchCalls = 0;
let fetchImpl: () => Promise<Response>;
const originalFetch = globalThis.fetch;
const originalEnv = {
  INTERNAL_API_KEY: process.env.INTERNAL_API_KEY,
  NEXT_PUBLIC_BASE_URL: process.env.NEXT_PUBLIC_BASE_URL,
};
const originalWarn = console.warn;

beforeEach(() => {
  fetchCalls = 0;
  process.env.INTERNAL_API_KEY = "internal-test-secret";
  process.env.NEXT_PUBLIC_BASE_URL = "https://app.example.test";
  fetchImpl = async () =>
    new Response(JSON.stringify({ url: "https://cdn.example.test/page-1" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    return fetchImpl();
  }) as typeof fetch;
  console.warn = () => {};
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  console.warn = originalWarn;
  for (const [name, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

test("signs an authorised page key", async () => {
  const url = await signPageFileOrNull({
    data: PAGE_KEY,
    type: DocumentStorageType.S3_PATH,
    teamId: TEAM_A,
  });
  assert.equal(url, "https://cdn.example.test/page-1");
  assert.equal(fetchCalls, 1);
});

test("a refused page key becomes null instead of failing the response", async () => {
  for (const [data, teamId] of [
    [PAGE_KEY, TEAM_B],
    [`${TEAM_A}/doc_upload_a/%25%32%65%25%32%65/page-1.png`, TEAM_A],
    [`${TEAM_A}/doc_upload_a/page-1.png%`, TEAM_A],
  ]) {
    const url = await signPageFileOrNull({
      data,
      type: DocumentStorageType.S3_PATH,
      teamId,
    });
    assert.equal(url, null, data);
  }
  assert.equal(fetchCalls, 0);
});

test("other signing failures still propagate", async () => {
  fetchImpl = async () =>
    new Response(JSON.stringify({ message: "signer down" }), {
      status: 500,
      headers: { "content-type": "application/json" },
    });
  await assert.rejects(
    signPageFileOrNull({
      data: PAGE_KEY,
      type: DocumentStorageType.S3_PATH,
      teamId: TEAM_A,
    }),
    /signer down/,
  );
});
