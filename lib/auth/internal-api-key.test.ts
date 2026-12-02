import assert from "node:assert/strict";
import test from "node:test";

import { verifyInternalBearer } from "./internal-api-key";

const SECRET = "internal-0123456789abcdef";

test("accepts the exact configured bearer token", () => {
  assert.equal(verifyInternalBearer(`Bearer ${SECRET}`, SECRET), "ok");
});

test("rejects wrong, truncated and extended tokens", () => {
  for (const header of [
    "Bearer wrong",
    `Bearer ${SECRET.slice(0, -1)}`,
    `Bearer ${SECRET}x`,
    `Bearer ${SECRET} `,
    `Bearer  ${SECRET}`,
    `Bearer ${SECRET} trailing`,
    `Bearer ${SECRET.toUpperCase()}`,
  ]) {
    assert.equal(verifyInternalBearer(header, SECRET), "unauthorized", header);
  }
});

test("rejects tokens of a different length without throwing", () => {
  // crypto.timingSafeEqual throws on unequal lengths; the check must not.
  assert.doesNotThrow(() => verifyInternalBearer("Bearer a", SECRET));
  assert.equal(verifyInternalBearer("Bearer a", SECRET), "unauthorized");
  assert.equal(
    verifyInternalBearer(`Bearer ${"x".repeat(4096)}`, SECRET),
    "unauthorized",
  );
});

test("rejects missing, empty, non-bearer and multi-valued headers", () => {
  for (const header of [
    undefined,
    "",
    "Bearer",
    "Bearer ",
    `Basic ${SECRET}`,
    `bearer ${SECRET}`,
    SECRET,
    [`Bearer ${SECRET}`],
  ]) {
    assert.equal(
      verifyInternalBearer(header, SECRET),
      "unauthorized",
      JSON.stringify(header),
    );
  }
});

test("reports misconfiguration when no key is configured", () => {
  assert.equal(
    verifyInternalBearer(`Bearer ${SECRET}`, undefined),
    "misconfigured",
  );
  assert.equal(verifyInternalBearer("Bearer ", ""), "misconfigured");
});
