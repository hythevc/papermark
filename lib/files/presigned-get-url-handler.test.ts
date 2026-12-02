import type { NextApiRequest, NextApiResponse } from "next";

import assert from "node:assert/strict";
import test from "node:test";

import {
  type PresignedGetUrlDeps,
  createPresignedGetUrlHandler,
} from "./presigned-get-url-handler";

const SECRET = "internal-test-secret";
const TEAM_A = "clteamaaaaaaaaaaaaaaaaaaa";
const TEAM_B = "clteambbbbbbbbbbbbbbbbbbb";
const ROOM_A = "clroomaaaaaaaaaaaaaaaaaaa";
const ROOM_B = "clroombbbbbbbbbbbbbbbbbbb";
const DOCUMENT_ID = "cldocumentaaaaaaaaaaaaaaa";
const KEY_A = `${TEAM_A}/doc_upload_a/board-pack.pdf`;
const KEY_B = `${TEAM_B}/doc_upload_b/term-sheet.pdf`;

type Recorded = {
  storageLookups: string[];
  dataroomChecks: Array<Record<string, string>>;
  cloudfrontSigns: Array<Record<string, unknown>>;
  s3Signs: Array<Record<string, unknown>>;
};

function harness({
  distributionHost = "cdn.example.test",
  dataroomDocuments = new Set<string>(),
  internalApiKey = SECRET,
}: {
  distributionHost?: string | null;
  /** Allowed `${teamId}|${dataroomId}|${documentId}|${key}` tuples. */
  dataroomDocuments?: Set<string>;
  /** `null` models an unset INTERNAL_API_KEY. */
  internalApiKey?: string | null;
} = {}) {
  const recorded: Recorded = {
    storageLookups: [],
    dataroomChecks: [],
    cloudfrontSigns: [],
    s3Signs: [],
  };
  const deps: PresignedGetUrlDeps = {
    getInternalApiKey: () => internalApiKey ?? undefined,
    getTeamStorage: async (teamId) => {
      recorded.storageLookups.push(teamId);
      return {
        client: { teamId },
        config: {
          bucket: `bucket-${teamId}`,
          distributionHost,
          distributionKeyId: "KEYPAIR",
          distributionKeyContents: "PRIVATE-KEY",
        },
      };
    },
    isDataroomDocumentKey: async (input) => {
      recorded.dataroomChecks.push({ ...input });
      return dataroomDocuments.has(
        `${input.teamId}|${input.dataroomId}|${input.documentId}|${input.key}`,
      );
    },
    signCloudfrontUrl: (input) => {
      recorded.cloudfrontSigns.push({ ...input });
      return `${input.url}&Signature=cf`;
    },
    signS3Url: async (input) => {
      recorded.s3Signs.push({ ...input });
      return `https://s3.example.test/${input.bucket}/${input.key}?X-Amz-Signature=s3`;
    },
    now: () => Date.UTC(2026, 11, 2),
    log: () => {},
  };
  return { handler: createPresignedGetUrlHandler(deps), recorded };
}

function signed(recorded: Recorded) {
  return recorded.cloudfrontSigns.length + recorded.s3Signs.length;
}

async function call(
  handler: ReturnType<typeof createPresignedGetUrlHandler>,
  {
    method = "POST",
    authorization = `Bearer ${SECRET}`,
    body = {},
  }: {
    method?: string;
    authorization?: string | undefined;
    body?: unknown;
  },
) {
  const response: { status?: number; body?: unknown } = {};
  const res = {
    status(code: number) {
      response.status = code;
      return res;
    },
    json(payload: unknown) {
      response.body = payload;
      return res;
    },
    end(payload?: unknown) {
      response.body = payload;
      return res;
    },
    setHeader() {
      return res;
    },
  };
  await handler(
    {
      method,
      headers: authorization === undefined ? {} : { authorization },
      body,
    } as unknown as NextApiRequest,
    res as unknown as NextApiResponse,
  );
  return response;
}

test("rejects non-POST methods", async () => {
  const { handler, recorded } = harness();
  const response = await call(handler, { method: "GET" });
  assert.equal(response.status, 405);
  assert.equal(signed(recorded), 0);
});

test("rejects a wrong internal bearer token with 401 and signs nothing", async () => {
  const { handler, recorded } = harness();
  const response = await call(handler, {
    authorization: "Bearer not-the-secret",
    body: { key: KEY_A, teamId: TEAM_A },
  });
  assert.equal(response.status, 401);
  assert.equal(signed(recorded), 0);
  assert.deepEqual(recorded.storageLookups, []);
});

test("fails closed with 500 when INTERNAL_API_KEY is not configured", async () => {
  const { handler, recorded } = harness({ internalApiKey: null });
  const response = await call(handler, {
    body: { key: KEY_A, teamId: TEAM_A },
  });
  assert.equal(response.status, 500);
  assert.equal(signed(recorded), 0);
});

test("signs a same-team key through CloudFront", async () => {
  const { handler, recorded } = harness();
  const response = await call(handler, {
    body: { key: KEY_A, teamId: TEAM_A },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(recorded.storageLookups, [TEAM_A]);
  assert.equal(recorded.cloudfrontSigns.length, 1);
  assert.equal(
    recorded.cloudfrontSigns[0].url,
    `https://cdn.example.test/${KEY_A}`,
  );
  assert.match(String((response.body as { url: string }).url), /Signature=cf$/);
});

test("signs a same-team key through S3 when no distribution is configured", async () => {
  const { handler, recorded } = harness({ distributionHost: null });
  const response = await call(handler, {
    body: { key: KEY_A, teamId: TEAM_A },
  });
  assert.equal(response.status, 200);
  assert.equal(recorded.s3Signs.length, 1);
  assert.equal(recorded.s3Signs[0].key, KEY_A);
  assert.equal(recorded.s3Signs[0].bucket, `bucket-${TEAM_A}`);
});

test("rejects a cross-team key with 403 and never signs it", async () => {
  for (const distributionHost of ["cdn.example.test", null]) {
    const { handler, recorded } = harness({ distributionHost });
    const response = await call(handler, {
      body: { key: KEY_B, teamId: TEAM_A },
    });
    assert.equal(response.status, 403);
    assert.equal(signed(recorded), 0);
    assert.deepEqual(recorded.storageLookups, []);
  }
});

test("rejects a key whose team prefix escapes via traversal with 400", async () => {
  const { handler, recorded } = harness();
  for (const key of [
    `${TEAM_A}/../${TEAM_B}/doc_upload_b/term-sheet.pdf`,
    `${TEAM_A}/doc_upload_a/%2e%2e/%2e%2e/${KEY_B}`,
    `${TEAM_A}/doc_upload_a/..%2f..%2f${KEY_B}`,
    `${TEAM_A}\\..\\${KEY_B}`,
    // Mixed / incomplete encodings that decode to `..` after two decodes.
    `${TEAM_A}/doc_upload_a/%25%32%65%25%32%65/%25%32%65%25%32%65/${KEY_B}`,
    `${TEAM_A}/doc_upload_a/%%32%65%%32%65/%%32%65%%32%65/${KEY_B}`,
    `${TEAM_A}/doc_upload_a/%2e%252e/%252e%2e/${KEY_B}`,
    `${TEAM_A}/doc_upload_a/board-pack.pdf%`,
  ]) {
    const response = await call(handler, { body: { key, teamId: TEAM_A } });
    assert.equal(response.status, 400, key);
  }
  assert.equal(signed(recorded), 0);
  assert.deepEqual(recorded.storageLookups, []);
});

test("rejects every malformed key class with 400 and never signs", async () => {
  const { handler, recorded } = harness();
  for (const key of [
    undefined,
    "",
    `/${KEY_A}`,
    `${TEAM_A}//board-pack.pdf`,
    `${TEAM_A}/doc_upload_a/./board-pack.pdf`,
    `${TEAM_A}/doc_upload_a/board\u0000pack.pdf`,
    `${TEAM_A}/doc_upload_a/board%0apack.pdf`,
    `${TEAM_A}/board-pack.pdf`,
    `${KEY_A}?response-content-type=text/html`,
  ]) {
    const response = await call(handler, { body: { key, teamId: TEAM_A } });
    assert.equal(response.status, 400, String(key));
  }
  assert.equal(signed(recorded), 0);
  assert.deepEqual(recorded.storageLookups, []);
});

test("requires the authorised team in the request (400 without it)", async () => {
  const { handler, recorded } = harness();
  const response = await call(handler, { body: { key: KEY_A } });
  assert.equal(response.status, 400);
  assert.equal(signed(recorded), 0);
});

test("signs a dataroom document key only after the dataroom binding check", async () => {
  const { handler, recorded } = harness({
    dataroomDocuments: new Set([`${TEAM_A}|${ROOM_A}|${DOCUMENT_ID}|${KEY_A}`]),
  });
  const response = await call(handler, {
    body: {
      key: KEY_A,
      teamId: TEAM_A,
      dataroomId: ROOM_A,
      documentId: DOCUMENT_ID,
    },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(recorded.dataroomChecks, [
    { teamId: TEAM_A, dataroomId: ROOM_A, documentId: DOCUMENT_ID, key: KEY_A },
  ]);
  assert.equal(signed(recorded), 1);
});

test("rejects a cross-dataroom document key with 403 and never signs it", async () => {
  const { handler, recorded } = harness({
    // The document (and key) exist, but only in room A.
    dataroomDocuments: new Set([`${TEAM_A}|${ROOM_A}|${DOCUMENT_ID}|${KEY_A}`]),
  });
  const response = await call(handler, {
    body: {
      key: KEY_A,
      teamId: TEAM_A,
      dataroomId: ROOM_B,
      documentId: DOCUMENT_ID,
    },
  });
  assert.equal(response.status, 403);
  assert.equal(signed(recorded), 0);
  assert.deepEqual(recorded.storageLookups, []);
});

test("rejects a dataroom request for another document's key with 403", async () => {
  const { handler, recorded } = harness({
    dataroomDocuments: new Set([`${TEAM_A}|${ROOM_A}|${DOCUMENT_ID}|${KEY_A}`]),
  });
  const response = await call(handler, {
    body: {
      key: `${TEAM_A}/doc_upload_other/other.pdf`,
      teamId: TEAM_A,
      dataroomId: ROOM_A,
      documentId: DOCUMENT_ID,
    },
  });
  assert.equal(response.status, 403);
  assert.equal(signed(recorded), 0);
});

test("checks team before dataroom binding: cross-team dataroom key is 403 without a DB lookup", async () => {
  const { handler, recorded } = harness();
  const response = await call(handler, {
    body: {
      key: KEY_B,
      teamId: TEAM_A,
      dataroomId: ROOM_A,
      documentId: DOCUMENT_ID,
    },
  });
  assert.equal(response.status, 403);
  assert.deepEqual(recorded.dataroomChecks, []);
  assert.equal(signed(recorded), 0);
});

test("rejects incomplete or malformed dataroom context with 400", async () => {
  const { handler, recorded } = harness();
  for (const context of [
    { dataroomId: ROOM_A },
    { documentId: DOCUMENT_ID },
    { dataroomId: "", documentId: DOCUMENT_ID },
    { dataroomId: ROOM_A, documentId: "../x" },
    { dataroomId: 12, documentId: DOCUMENT_ID },
  ]) {
    const response = await call(handler, {
      body: { key: KEY_A, teamId: TEAM_A, ...context },
    });
    assert.equal(response.status, 400, JSON.stringify(context));
  }
  assert.deepEqual(recorded.dataroomChecks, []);
  assert.equal(signed(recorded), 0);
});
