import type { NextApiRequest, NextApiResponse } from "next";

import assert from "node:assert/strict";
import test from "node:test";

import {
  type PresignedGetUrlProxyDeps,
  createPresignedGetUrlProxyHandler,
} from "./presigned-get-url-proxy-handler";

const TEAM_A = "clteamaaaaaaaaaaaaaaaaaaa";
const TEAM_B = "clteambbbbbbbbbbbbbbbbbbb";
const KEY_A = `${TEAM_A}/doc_upload_a/board-pack.pdf`;
const KEY_B = `${TEAM_B}/doc_upload_b/term-sheet.pdf`;

function harness({
  userId = "user-a" as string | null,
  memberships = new Set([`user-a|${TEAM_A}`]),
} = {}) {
  const membershipChecks: string[] = [];
  const forwarded: Array<Record<string, unknown>> = [];
  const deps: PresignedGetUrlProxyDeps = {
    getSessionUserId: async () => userId,
    isTeamMember: async (uid, teamId) => {
      membershipChecks.push(`${uid}|${teamId}`);
      return memberships.has(`${uid}|${teamId}`);
    },
    forwardToSigner: async (body) => {
      forwarded.push({ ...body });
      return { status: 200, body: { url: "https://cdn.example.test/signed" } };
    },
  };
  return {
    handler: createPresignedGetUrlProxyHandler(deps),
    membershipChecks,
    forwarded,
  };
}

async function call(
  handler: ReturnType<typeof createPresignedGetUrlProxyHandler>,
  body: unknown,
  method = "POST",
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
  };
  await handler(
    { method, headers: {}, body } as unknown as NextApiRequest,
    res as unknown as NextApiResponse,
  );
  return response;
}

test("rejects non-POST methods", async () => {
  const { handler, forwarded } = harness();
  assert.equal((await call(handler, {}, "GET")).status, 405);
  assert.deepEqual(forwarded, []);
});

test("requires a session", async () => {
  const { handler, forwarded } = harness({ userId: null });
  const response = await call(handler, { key: KEY_A });
  assert.equal(response.status, 401);
  assert.deepEqual(forwarded, []);
});

test("forwards a same-team key with the verified team attached", async () => {
  const { handler, forwarded } = harness();
  const response = await call(handler, {
    key: KEY_A,
    expiresIn: 60_000,
    responseContentDisposition: "attachment",
  });
  assert.equal(response.status, 200);
  assert.deepEqual(forwarded, [
    {
      key: KEY_A,
      teamId: TEAM_A,
      expiresIn: 60_000,
      responseContentDisposition: "attachment",
    },
  ]);
});

test("rejects a cross-team key with 403 and never forwards it for signing", async () => {
  const { handler, forwarded } = harness();
  const response = await call(handler, { key: KEY_B });
  assert.equal(response.status, 403);
  assert.deepEqual(forwarded, []);
});

test("rejects a key whose team differs from the requested team with 403", async () => {
  const { handler, forwarded } = harness({
    memberships: new Set([`user-a|${TEAM_A}`, `user-a|${TEAM_B}`]),
  });
  const response = await call(handler, { key: KEY_B, teamId: TEAM_A });
  assert.equal(response.status, 403);
  assert.deepEqual(forwarded, []);
});

test("rejects traversal keys with 400 before any membership lookup", async () => {
  const { handler, forwarded, membershipChecks } = harness();
  for (const key of [
    `${TEAM_A}/../${KEY_B}`,
    `${TEAM_A}/doc_upload_a/%2e%2e/%2e%2e/${KEY_B}`,
    `${TEAM_A}/doc_upload_a/%25%32%65%25%32%65/%25%32%65%25%32%65/${KEY_B}`,
    `${TEAM_A}/doc_upload_a/%%32%65%%32%65/%%32%65%%32%65/${KEY_B}`,
    `${TEAM_A}/doc_upload_a/board-pack.pdf%`,
    `${TEAM_A}\\..\\${KEY_B}`,
    `/${KEY_A}`,
    `${TEAM_A}//x.pdf`,
    `${TEAM_A}/doc_upload_a/x\u0000.pdf`,
    "",
    undefined,
  ]) {
    const response = await call(handler, { key });
    assert.equal(response.status, 400, String(key));
  }
  assert.deepEqual(membershipChecks, []);
  assert.deepEqual(forwarded, []);
});
