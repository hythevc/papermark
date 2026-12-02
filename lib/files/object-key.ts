/**
 * Object-key authorization for CloudFront / S3 signed URLs.
 *
 * Every stored document object lives under `teamId/docId/filename`. Before any
 * code path signs a URL for a key it must:
 *   1. parse the key and reject anything malformed (400), and
 *   2. confirm the key's team is the team the requester or link is
 *      authorised for (403).
 *
 * The filename part may itself contain nested segments, because existing
 * objects are stored below the docId segment (rendered page images at
 * `teamId/docId/versionId/page.png`, redaction outputs, and signed agreements
 * at `teamId/agreements/agreementId/signed/responseId.pdf`). Every segment is
 * validated the same way, so nesting never allows traversal.
 *
 * This module is dependency-free so it can run in API routes, background
 * jobs and the browser bundle alike.
 */

export type ObjectKeyRejectionReason =
  | "not_a_string"
  | "empty"
  | "too_long"
  | "absolute_path"
  | "backslash"
  | "control_character"
  | "encoded_traversal"
  | "invalid_percent_encoding"
  | "url_delimiter"
  | "empty_segment"
  | "dot_segment"
  | "too_few_segments"
  | "invalid_team_id"
  | "invalid_document_id";

export type ObjectKeyAuthorizationReason =
  | ObjectKeyRejectionReason
  | "missing_team"
  | "team_mismatch";

export type ObjectKeyFailure<Reason extends string> = {
  ok: false;
  status: 400 | 403;
  reason: Reason;
};

export type ParsedObjectKey = {
  key: string;
  teamId: string;
  docId: string;
  /** Everything after the docId segment (may contain nested segments). */
  fileName: string;
};

export type ParseObjectKeyResult =
  | { ok: true; value: ParsedObjectKey }
  | ObjectKeyFailure<ObjectKeyRejectionReason>;

export type AuthorizeObjectKeyResult =
  | { ok: true; value: ParsedObjectKey }
  | ObjectKeyFailure<ObjectKeyAuthorizationReason>;

/** S3 caps object keys at 1024 bytes of UTF-8. */
const MAX_KEY_BYTES = 1024;

/** Team, dataroom and document ids are cuids or prefixed base58 ids. */
const ID_SEGMENT = /^[A-Za-z0-9_-]{1,128}$/;

/** C0 controls, DEL, C1 controls and Unicode line/paragraph separators. */
const CONTROL_CHARACTER = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/;

/**
 * Percent-encoded control bytes, including any depth of `%25` re-encoding
 * (`%0a`, `%250a`, `%25250a`, ...).
 */
const ENCODED_CONTROL_CHARACTER = /%(?:25)*(?:[01][0-9a-f]|7f)/i;

/**
 * Percent-encoded `.`, `/` or `\`, at any depth of `%25` re-encoding. URL
 * parsers treat `%2e`/`%2E` path segments as `.`/`..`, so an encoded dot can
 * collapse a CloudFront URL path into another team's prefix.
 */
const ENCODED_PATH_SYNTAX = /%(?:25)*(?:2e|2f|5c)/i;

/**
 * Mixed or incomplete encodings (`%25%32%65`, `%%32%65`) slip past the
 * regexes above yet decode to `.` after two decodes, so every segment is also
 * percent-decoded repeatedly and re-checked after each decode. Legitimate keys
 * need at most one decode; anything still changing after this many decodes is
 * refused.
 */
const MAX_PERCENT_DECODES = 4;

/** A run of well-formed `%XX` escapes. */
const PERCENT_ESCAPE_RUN = /(?:%[0-9a-f]{2})+/gi;

/**
 * Document keys are slugified at upload, so the only `%` they may contain is
 * the start of a single, well-formed escape: a `%` not followed by two hex
 * digits, or any `%25` (an encoded `%`, i.e. a second encoding layer), is
 * refused outright.
 */
const MALFORMED_OR_NESTED_PERCENT = /%(?![0-9a-f]{2})|%25/i;

/** Thrown when a caller asks to sign a key that fails authorization. */
export class ObjectKeyAuthorizationError extends Error {
  readonly name = "ObjectKeyAuthorizationError";

  constructor(
    readonly status: 400 | 403,
    readonly reason: string,
  ) {
    super(`Refused to sign object key (${status} ${reason})`);
  }
}

function reject<Reason extends string>(
  status: 400 | 403,
  reason: Reason,
): ObjectKeyFailure<Reason> {
  return { ok: false, status, reason };
}

function utf8Length(value: string): number {
  return new TextEncoder().encode(value).length;
}

/**
 * Decode well-formed `%XX` runs once, leaving any other `%` literal, as a
 * lenient URL decoder would. If a run is not valid UTF-8, its ASCII escapes
 * (which include every path-syntax and control byte) are still decoded.
 */
function percentDecodeOnce(value: string): string {
  return value.replace(PERCENT_ESCAPE_RUN, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run.replace(/%([0-7][0-9a-f])/gi, (_, hex: string) =>
        String.fromCharCode(parseInt(hex, 16)),
      );
    }
  });
}

/**
 * Decode `segment` up to {@link MAX_PERCENT_DECODES} times and re-run the
 * dot, slash, backslash and control-character checks after every decode.
 */
function checkDecodedSegment(segment: string): ObjectKeyRejectionReason | null {
  let current = segment;
  for (let decodes = 0; decodes < MAX_PERCENT_DECODES; decodes++) {
    const next = percentDecodeOnce(current);
    if (next === current) return null;
    if (CONTROL_CHARACTER.test(next)) return "control_character";
    if (
      next === "." ||
      next === ".." ||
      next.includes("/") ||
      next.includes("\\")
    ) {
      return "encoded_traversal";
    }
    current = next;
  }
  return percentDecodeOnce(current) === current
    ? null
    : "invalid_percent_encoding";
}

export function isValidIdSegment(value: unknown): value is string {
  return typeof value === "string" && ID_SEGMENT.test(value);
}

/**
 * Format-agnostic safety checks shared by every key we sign. Use this alone
 * only for keys that are not `teamId/docId/filename` objects (freeze-archive
 * and bulk-download zips), whose team binding comes from a team-scoped DB row.
 */
export function validateObjectKeyStructure(
  key: unknown,
):
  | { ok: true; segments: string[] }
  | ObjectKeyFailure<ObjectKeyRejectionReason> {
  if (typeof key !== "string") return reject(400, "not_a_string");
  if (key.length === 0) return reject(400, "empty");
  if (utf8Length(key) > MAX_KEY_BYTES) return reject(400, "too_long");
  if (CONTROL_CHARACTER.test(key) || ENCODED_CONTROL_CHARACTER.test(key)) {
    return reject(400, "control_character");
  }
  if (key.startsWith("/")) return reject(400, "absolute_path");
  if (key.includes("\\")) return reject(400, "backslash");
  if (ENCODED_PATH_SYNTAX.test(key)) return reject(400, "encoded_traversal");

  const segments = key.split("/");
  for (const segment of segments) {
    if (segment === "." || segment === "..") {
      return reject(400, "dot_segment");
    }
  }
  if (segments.some((segment) => segment.length === 0)) {
    return reject(400, "empty_segment");
  }
  for (const segment of segments) {
    const decodedProblem = checkDecodedSegment(segment);
    if (decodedProblem) return reject(400, decodedProblem);
  }

  return { ok: true, segments };
}

/** Parse and validate a `teamId/docId/filename` document object key. */
export function parseObjectKey(key: unknown): ParseObjectKeyResult {
  const structure = validateObjectKeyStructure(key);
  if (!structure.ok) return structure;

  // Document keys may be resolved into a CloudFront URL, where `?` and `#`
  // would end the path, so the signed resource would not be the object that
  // was checked. (Uploads slugify filenames, so real keys never contain them.)
  const documentKey = key as string;
  if (documentKey.includes("?") || documentKey.includes("#")) {
    return reject(400, "url_delimiter");
  }
  if (MALFORMED_OR_NESTED_PERCENT.test(documentKey)) {
    return reject(400, "invalid_percent_encoding");
  }
  try {
    decodeURIComponent(documentKey);
  } catch {
    // Escapes that are not valid UTF-8 (e.g. overlong `%c0%ae` for `.`).
    return reject(400, "invalid_percent_encoding");
  }

  const [teamId, docId, ...fileSegments] = structure.segments;
  if (fileSegments.length === 0) return reject(400, "too_few_segments");
  if (!ID_SEGMENT.test(teamId)) return reject(400, "invalid_team_id");
  if (!ID_SEGMENT.test(docId)) return reject(400, "invalid_document_id");

  return {
    ok: true,
    value: {
      key: documentKey,
      teamId,
      docId,
      fileName: fileSegments.join("/"),
    },
  };
}

/**
 * Parse `key` and require that it belongs to `expectedTeamId`, the team the
 * authenticated user or the authorising link belongs to. Malformed keys (and a
 * missing expected team) are 400; a key from any other team is 403.
 */
export function authorizeObjectKeyForTeam(
  key: unknown,
  expectedTeamId: unknown,
): AuthorizeObjectKeyResult {
  const parsed = parseObjectKey(key);
  if (!parsed.ok) return parsed;
  if (!isValidIdSegment(expectedTeamId)) return reject(400, "missing_team");
  if (parsed.value.teamId !== expectedTeamId) {
    return reject(403, "team_mismatch");
  }
  return parsed;
}

export type DataroomDocumentKeyReason =
  | ObjectKeyAuthorizationReason
  | "missing_link_team"
  | "dataroom_mismatch"
  | "dataroom_team_mismatch"
  | "document_mismatch"
  | "document_team_mismatch";

export type DataroomDocumentAccess = {
  linkTeamId: string | null | undefined;
  sessionDataroomId: string;
  requestedDocumentId: string;
  dataroom: { id: string; teamId: string };
  document: { id: string; teamId: string };
};

/**
 * Authorise a dataroom-link download independent of storage: the link's
 * dataroom must be the session's dataroom, the dataroom and the document must
 * belong to the link's team, and the document must be the requested one.
 */
export function authorizeDataroomDocument({
  linkTeamId,
  sessionDataroomId,
  requestedDocumentId,
  dataroom,
  document,
}: DataroomDocumentAccess):
  | { ok: true }
  | ObjectKeyFailure<DataroomDocumentKeyReason> {
  if (!isValidIdSegment(linkTeamId)) return reject(403, "missing_link_team");
  if (dataroom.id !== sessionDataroomId)
    return reject(403, "dataroom_mismatch");
  if (dataroom.teamId !== linkTeamId) {
    return reject(403, "dataroom_team_mismatch");
  }
  if (document.id !== requestedDocumentId) {
    return reject(403, "document_mismatch");
  }
  if (document.teamId !== linkTeamId) {
    return reject(403, "document_team_mismatch");
  }
  return { ok: true };
}

/**
 * {@link authorizeDataroomDocument}, plus the stored S3 key must be well
 * formed (400) and sit under the link's team (403).
 */
export function authorizeDataroomDocumentKey({
  key,
  ...access
}: DataroomDocumentAccess & { key: unknown }):
  | { ok: true; value: ParsedObjectKey }
  | ObjectKeyFailure<DataroomDocumentKeyReason> {
  const parsed = parseObjectKey(key);
  if (!parsed.ok) return parsed;
  const allowed = authorizeDataroomDocument(access);
  if (!allowed.ok) return allowed;
  return authorizeObjectKeyForTeam(key, access.linkTeamId);
}
