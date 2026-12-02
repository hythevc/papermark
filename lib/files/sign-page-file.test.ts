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

// --- Refusal logging: ids, no key contents beyond teamId/docId, level by status

type Logged = { level: "warn" | "error"; args: unknown[] };

function captureLogs(): Logged[] {
  const logged: Logged[] = [];
  console.warn = (...args: unknown[]) => logged.push({ level: "warn", args });
  console.error = (...args: unknown[]) => logged.push({ level: "error", args });
  return logged;
}

const PAGE_IDS = {
  documentId: "cldocumentaaaaaaaaaaaaaaa",
  versionId: "clversion0000000000000",
  pageNumber: 7,
};

test("a 403 (other team's key) is logged at error level with ids and only the key's team/doc segments", async () => {
  const originalError = console.error;
  const logged = captureLogs();
  try {
    const url = await signPageFileOrNull({
      data: PAGE_KEY,
      type: DocumentStorageType.S3_PATH,
      teamId: TEAM_B,
      ...PAGE_IDS,
    });
    assert.equal(url, null);
  } finally {
    console.error = originalError;
  }
  assert.equal(logged.length, 1);
  assert.equal(logged[0].level, "error");
  const text = JSON.stringify(logged[0].args);
  for (const expected of [
    "403",
    "team_mismatch",
    TEAM_B,
    PAGE_IDS.documentId,
    PAGE_IDS.versionId,
    '"pageNumber":7',
    TEAM_A,
    "doc_upload_a",
  ]) {
    assert.ok(
      text.includes(expected),
      `log should include ${expected}: ${text}`,
    );
  }
  assert.ok(!text.includes("page-1.png"), "log must not include the filename");
  assert.ok(!text.includes(PAGE_KEY), "log must not include the full key");
});

test("a 400 (malformed key) is logged at warn level with ids and no key contents", async () => {
  const originalError = console.error;
  const logged = captureLogs();
  const malformed = `${TEAM_A}/doc_upload_a/%25%32%65%25%32%65/page-1.png`;
  try {
    const url = await signPageFileOrNull({
      data: malformed,
      type: DocumentStorageType.S3_PATH,
      teamId: TEAM_A,
      ...PAGE_IDS,
    });
    assert.equal(url, null);
  } finally {
    console.error = originalError;
  }
  assert.equal(logged.length, 1);
  assert.equal(logged[0].level, "warn");
  const text = JSON.stringify(logged[0].args);
  for (const expected of [
    "400",
    "encoded_traversal",
    PAGE_IDS.documentId,
    PAGE_IDS.versionId,
    '"pageNumber":7',
  ]) {
    assert.ok(
      text.includes(expected),
      `log should include ${expected}: ${text}`,
    );
  }
  for (const forbidden of ["%25%32%65", "page-1.png", "doc_upload_a"]) {
    assert.ok(!text.includes(forbidden), `log must not include ${forbidden}`);
  }
});
