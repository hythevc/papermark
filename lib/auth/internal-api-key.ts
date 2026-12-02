import { createHash, timingSafeEqual } from "node:crypto";

const BEARER_PREFIX = "Bearer ";

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/**
 * Check an `Authorization: Bearer <token>` header against INTERNAL_API_KEY in
 * constant time. Both sides are hashed to fixed-length digests first, so the
 * comparison takes the same time whatever the token's length or content.
 *
 * Returns "misconfigured" when no key is configured so callers fail closed.
 */
export function verifyInternalBearer(
  authorization: string | string[] | undefined | null,
  expectedKey: string | undefined | null,
): "ok" | "unauthorized" | "misconfigured" {
  if (!expectedKey) return "misconfigured";
  if (typeof authorization !== "string") return "unauthorized";
  if (!authorization.startsWith(BEARER_PREFIX)) return "unauthorized";

  const token = authorization.slice(BEARER_PREFIX.length);
  if (token.length === 0) return "unauthorized";

  return timingSafeEqual(digest(token), digest(expectedKey))
    ? "ok"
    : "unauthorized";
}
