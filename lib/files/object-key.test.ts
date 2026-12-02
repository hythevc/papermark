import assert from "node:assert/strict";
import test from "node:test";

import {
  authorizeDataroomDocument,
  authorizeDataroomDocumentKey,
  authorizeObjectKeyForTeam,
  parseObjectKey,
  validateObjectKeyStructure,
} from "./object-key";

const TEAM_A = "clteamaaaaaaaaaaaaaaaaaaa";
const TEAM_B = "clteambbbbbbbbbbbbbbbbbbb";
const DOC = "doc_7Yk2mQx9Rr4TtVv8WwZz1A";

test("parses a canonical teamId/docId/filename key", () => {
  const result = parseObjectKey(`${TEAM_A}/${DOC}/board-pack.pdf`);
  assert.deepEqual(result, {
    ok: true,
    value: {
      key: `${TEAM_A}/${DOC}/board-pack.pdf`,
      teamId: TEAM_A,
      docId: DOC,
      fileName: "board-pack.pdf",
    },
  });
});

test("keeps existing nested file paths under teamId/docId", () => {
  // render-pdf page images, redaction outputs and signed agreements are
  // stored below the docId segment; they must remain signable.
  for (const [key, docId, fileName] of [
    [
      `${TEAM_A}/${DOC}/clversion0000000000000/page-1.png`,
      DOC,
      "clversion0000000000000/page-1.png",
    ],
    [
      `${TEAM_A}/${DOC}/redacted-job_1/contract.pdf`,
      DOC,
      "redacted-job_1/contract.pdf",
    ],
    [
      `${TEAM_A}/agreements/clagreement00/signed/clresponse00.pdf`,
      "agreements",
      "clagreement00/signed/clresponse00.pdf",
    ],
  ] as const) {
    const result = parseObjectKey(key);
    assert.equal(result.ok, true, key);
    if (result.ok) {
      assert.equal(result.value.teamId, TEAM_A);
      assert.equal(result.value.docId, docId);
      assert.equal(result.value.fileName, fileName);
    }
  }
});

test("accepts ordinary filename characters that are not path syntax", () => {
  for (const fileName of [
    "Q3 résumé (final).pdf",
    "deck...v2.pptx",
    "..hidden-looking.txt",
    "report..pdf",
  ]) {
    const result = parseObjectKey(`${TEAM_A}/${DOC}/${fileName}`);
    assert.equal(result.ok, true, fileName);
  }
});

const rejectionCases: Array<[string, unknown, string]> = [
  ["non-string", undefined, "not_a_string"],
  ["null", null, "not_a_string"],
  ["number", 42, "not_a_string"],
  ["object", { key: "x" }, "not_a_string"],
  ["empty", "", "empty"],
  ["too long", `${TEAM_A}/${DOC}/${"a".repeat(1100)}.pdf`, "too_long"],
  ["absolute path", `/${TEAM_A}/${DOC}/file.pdf`, "absolute_path"],
  [
    "protocol-relative",
    `//evil.example/${TEAM_A}/${DOC}/f.pdf`,
    "absolute_path",
  ],
  ["backslash separator", `${TEAM_A}\\${DOC}\\file.pdf`, "backslash"],
  ["backslash traversal", `${TEAM_A}/${DOC}/..\\${TEAM_B}\\f.pdf`, "backslash"],
  ["NUL byte", `${TEAM_A}/${DOC}/fi\u0000le.pdf`, "control_character"],
  ["newline", `${TEAM_A}/${DOC}/file.pdf\n`, "control_character"],
  ["tab", `${TEAM_A}/${DOC}/fi\tle.pdf`, "control_character"],
  ["DEL", `${TEAM_A}/${DOC}/file\u007f.pdf`, "control_character"],
  ["C1 control", `${TEAM_A}/${DOC}/file\u0085.pdf`, "control_character"],
  ["encoded NUL", `${TEAM_A}/${DOC}/file%00.pdf`, "control_character"],
  ["encoded newline", `${TEAM_A}/${DOC}/file%0A.pdf`, "control_character"],
  [
    "double-encoded newline",
    `${TEAM_A}/${DOC}/file%250a.pdf`,
    "control_character",
  ],
  ["literal dot segment", `${TEAM_A}/${DOC}/./file.pdf`, "dot_segment"],
  [
    "literal dot-dot segment",
    `${TEAM_A}/${DOC}/../${TEAM_B}/file.pdf`,
    "dot_segment",
  ],
  [
    "team escape via dot-dot",
    `${TEAM_A}/../${TEAM_B}/${DOC}/file.pdf`,
    "dot_segment",
  ],
  ["leading dot segment", `./${TEAM_A}/${DOC}/file.pdf`, "dot_segment"],
  ["trailing dot-dot", `${TEAM_A}/${DOC}/..`, "dot_segment"],
  [
    "encoded dot-dot",
    `${TEAM_A}/${DOC}/%2e%2e/${TEAM_B}/f.pdf`,
    "encoded_traversal",
  ],
  [
    "mixed-case encoded dot-dot",
    `${TEAM_A}/${DOC}/%2E./f.pdf`,
    "encoded_traversal",
  ],
  ["half-encoded dot-dot", `${TEAM_A}/${DOC}/.%2e/f.pdf`, "encoded_traversal"],
  ["encoded single dot", `${TEAM_A}/${DOC}/%2e/f.pdf`, "encoded_traversal"],
  [
    "double-encoded dot-dot",
    `${TEAM_A}/${DOC}/%252e%252e/f.pdf`,
    "encoded_traversal",
  ],
  [
    "encoded slash",
    `${TEAM_A}%2f..%2f${TEAM_B}/${DOC}/f.pdf`,
    "encoded_traversal",
  ],
  [
    "encoded backslash",
    `${TEAM_A}/${DOC}/..%5c${TEAM_B}/f.pdf`,
    "encoded_traversal",
  ],
  ["empty middle segment", `${TEAM_A}//file.pdf`, "empty_segment"],
  ["empty segment after docId", `${TEAM_A}/${DOC}//file.pdf`, "empty_segment"],
  ["trailing slash", `${TEAM_A}/${DOC}/`, "empty_segment"],
  [
    "query delimiter",
    `${TEAM_A}/${DOC}/file.pdf?x-amz-acl=public`,
    "url_delimiter",
  ],
  ["fragment delimiter", `${TEAM_A}/${DOC}/file.pdf#frag`, "url_delimiter"],
  ["only two segments", `${TEAM_A}/file.pdf`, "too_few_segments"],
  ["single segment", TEAM_A, "too_few_segments"],
  ["scheme as team", `https:/${DOC}/file.pdf`, "invalid_team_id"],
  ["dotted team", `team.example/${DOC}/file.pdf`, "invalid_team_id"],
  ["space in team", `team a/${DOC}/file.pdf`, "invalid_team_id"],
  ["space in docId", `${TEAM_A}/doc x/file.pdf`, "invalid_document_id"],
  ["dotted docId", `${TEAM_A}/doc.x/file.pdf`, "invalid_document_id"],
];

for (const [name, key, reason] of rejectionCases) {
  test(`rejects ${name} with 400 (${reason})`, () => {
    const result = parseObjectKey(key);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, 400);
      assert.equal(result.reason, reason);
    }
  });
}

test("authorizes a key only for the team that owns its prefix", () => {
  const key = `${TEAM_A}/${DOC}/file.pdf`;
  const allowed = authorizeObjectKeyForTeam(key, TEAM_A);
  assert.equal(allowed.ok, true);
  if (allowed.ok) assert.equal(allowed.value.teamId, TEAM_A);

  const crossTeam = authorizeObjectKeyForTeam(key, TEAM_B);
  assert.deepEqual(crossTeam, {
    ok: false,
    status: 403,
    reason: "team_mismatch",
  });
});

test("team authorization is exact, not a string prefix match", () => {
  const result = authorizeObjectKeyForTeam(`${TEAM_A}x/${DOC}/f.pdf`, TEAM_A);
  assert.deepEqual(result, { ok: false, status: 403, reason: "team_mismatch" });
});

test("a traversal key is malformed (400) even when its first segment matches", () => {
  const result = authorizeObjectKeyForTeam(
    `${TEAM_A}/../${TEAM_B}/${DOC}/f.pdf`,
    TEAM_A,
  );
  assert.deepEqual(result, { ok: false, status: 400, reason: "dot_segment" });
});

test("rejects a missing or malformed expected team with 400", () => {
  for (const expected of [undefined, null, "", "../x", `${TEAM_A}/x`, 7]) {
    const result = authorizeObjectKeyForTeam(
      `${TEAM_A}/${DOC}/f.pdf`,
      expected,
    );
    assert.deepEqual(
      result,
      { ok: false, status: 400, reason: "missing_team" },
      String(expected),
    );
  }
});

test("structural validation accepts non-document archive keys", () => {
  for (const key of [
    "freeze-archives/Board-room-x1Y2-20260202T131428Z.zip",
    "bulk/Room-20260202T131428Z-001.zip",
    "single-object.zip",
  ]) {
    assert.equal(validateObjectKeyStructure(key).ok, true, key);
  }
});

test("structural validation keeps archive names containing ? and # (S3 SDK signing encodes them)", () => {
  for (const key of [
    "Project #1-20260202T131428Z.zip",
    "bulk/Is this final?-20260202T131428Z-001.zip",
  ]) {
    assert.equal(validateObjectKeyStructure(key).ok, true, key);
  }
});

test("structural validation rejects the same unsafe classes as document keys", () => {
  for (const [key, reason] of [
    ["/freeze-archives/a.zip", "absolute_path"],
    ["freeze-archives/../x.zip", "dot_segment"],
    ["freeze-archives/%2e%2e/x.zip", "encoded_traversal"],
    ["freeze-archives\\x.zip", "backslash"],
    ["freeze-archives//x.zip", "empty_segment"],
    ["freeze-archives/x\u0000.zip", "control_character"],
    ["", "empty"],
  ] as const) {
    const result = validateObjectKeyStructure(key);
    assert.equal(result.ok, false, key);
    if (!result.ok) {
      assert.equal(result.status, 400);
      assert.equal(result.reason, reason, key);
    }
  }
});

const ROOM_A = "clroomaaaaaaaaaaaaaaaaaaa";
const ROOM_B = "clroombbbbbbbbbbbbbbbbbbb";
const DOCUMENT_ID = "cldocumentaaaaaaaaaaaaaaa";

function dataroomInput(
  overrides: Partial<Parameters<typeof authorizeDataroomDocumentKey>[0]> = {},
): Parameters<typeof authorizeDataroomDocumentKey>[0] {
  return {
    key: `${TEAM_A}/${DOC}/file.pdf`,
    linkTeamId: TEAM_A,
    sessionDataroomId: ROOM_A,
    requestedDocumentId: DOCUMENT_ID,
    dataroom: { id: ROOM_A, teamId: TEAM_A },
    document: { id: DOCUMENT_ID, teamId: TEAM_A },
    ...overrides,
  };
}

test("dataroom download: allows a document of this dataroom and team", () => {
  const result = authorizeDataroomDocumentKey(dataroomInput());
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.value.teamId, TEAM_A);
});

test("dataroom download: rejects a key from another team with 403", () => {
  const result = authorizeDataroomDocumentKey(
    dataroomInput({ key: `${TEAM_B}/${DOC}/file.pdf` }),
  );
  assert.deepEqual(result, { ok: false, status: 403, reason: "team_mismatch" });
});

test("dataroom download: rejects a session for a different dataroom with 403", () => {
  const result = authorizeDataroomDocumentKey(
    dataroomInput({ dataroom: { id: ROOM_B, teamId: TEAM_A } }),
  );
  assert.deepEqual(result, {
    ok: false,
    status: 403,
    reason: "dataroom_mismatch",
  });
});

test("dataroom download: rejects a dataroom owned by another team with 403", () => {
  const result = authorizeDataroomDocumentKey(
    dataroomInput({ dataroom: { id: ROOM_A, teamId: TEAM_B } }),
  );
  assert.deepEqual(result, {
    ok: false,
    status: 403,
    reason: "dataroom_team_mismatch",
  });
});

test("dataroom download: rejects a document owned by another team with 403", () => {
  const result = authorizeDataroomDocumentKey(
    dataroomInput({ document: { id: DOCUMENT_ID, teamId: TEAM_B } }),
  );
  assert.deepEqual(result, {
    ok: false,
    status: 403,
    reason: "document_team_mismatch",
  });
});

test("dataroom download: rejects a document other than the one requested with 403", () => {
  const result = authorizeDataroomDocumentKey(
    dataroomInput({
      document: { id: "clotherdocument0000000000", teamId: TEAM_A },
    }),
  );
  assert.deepEqual(result, {
    ok: false,
    status: 403,
    reason: "document_mismatch",
  });
});

test("dataroom download: rejects a link with no owning team with 403", () => {
  const result = authorizeDataroomDocumentKey(
    dataroomInput({ linkTeamId: null }),
  );
  assert.deepEqual(result, {
    ok: false,
    status: 403,
    reason: "missing_link_team",
  });
});

test("dataroom download: a malformed key is 400 before team checks", () => {
  const result = authorizeDataroomDocumentKey(
    dataroomInput({ key: `${TEAM_A}/${DOC}/%2e%2e/${TEAM_B}/f.pdf` }),
  );
  assert.deepEqual(result, {
    ok: false,
    status: 400,
    reason: "encoded_traversal",
  });
});

test("dataroom download without a storage key still requires same-team dataroom and document", () => {
  const { key: _key, ...input } = dataroomInput();
  assert.deepEqual(authorizeDataroomDocument(input), { ok: true });
  assert.deepEqual(
    authorizeDataroomDocument({
      ...input,
      document: { id: DOCUMENT_ID, teamId: TEAM_B },
    }),
    { ok: false, status: 403, reason: "document_team_mismatch" },
  );
  assert.deepEqual(
    authorizeDataroomDocument({ ...input, sessionDataroomId: ROOM_B }),
    { ok: false, status: 403, reason: "dataroom_mismatch" },
  );
});

// --- Mixed / incomplete percent-encodings (verifier finding on 7d906c8) ---

test("accepts a valid key whose filename is literal and percent-free", () => {
  const result = parseObjectKey(
    `${TEAM_A}/${DOC}/quarterly-board-pack-final.pdf`,
  );
  assert.equal(result.ok, true);
  if (result.ok)
    assert.equal(result.value.fileName, "quarterly-board-pack-final.pdf");
});

const mixedEncodingCases: Array<[string, string, string]> = [
  // Each decodes to `..` after two decodes; none may reach a signer.
  ["%25%32%65 (encoded %, 2, e)", "%25%32%65%25%32%65", "encoded_traversal"],
  ["%%32%65 (bare % then encoded 2e)", "%%32%65%%32%65", "encoded_traversal"],
  ["%2e%252e (mixed depth)", "%2e%252e", "encoded_traversal"],
  ["%252e%2e (mixed depth, reversed)", "%252e%2e", "encoded_traversal"],
  [
    "%25%32%66 (double-encoded slash)",
    `x%25%32%66..%25%32%66${TEAM_B}`,
    "encoded_traversal",
  ],
  [
    "%%35%63 (bare % then encoded 5c)",
    `..%%35%63${TEAM_B}`,
    "encoded_traversal",
  ],
  ["%%30%61 (bare % then encoded 0a)", "file%%30%61.pdf", "control_character"],
];

for (const [name, segment, reason] of mixedEncodingCases) {
  test(`document key: rejects ${name} with 400`, () => {
    const result = parseObjectKey(`${TEAM_A}/${DOC}/${segment}/f.pdf`);
    assert.deepEqual(result, { ok: false, status: 400, reason });
  });

  test(`structural check: rejects ${name} with 400`, () => {
    const result = validateObjectKeyStructure(
      `freeze-archives/${segment}/x.zip`,
    );
    assert.deepEqual(result, { ok: false, status: 400, reason });
  });
}

test("document key: rejects a lone trailing % with 400", () => {
  assert.deepEqual(parseObjectKey(`${TEAM_A}/${DOC}/file.pdf%`), {
    ok: false,
    status: 400,
    reason: "invalid_percent_encoding",
  });
});

test("document key: rejects % not followed by two hex digits, any %25, and invalid UTF-8 escapes", () => {
  for (const fileName of [
    "100%.xlsx",
    "file%2.pdf",
    "file%zz.pdf",
    "file%2541.pdf",
    "file%c0%ae.pdf",
    "file%ff.pdf",
  ]) {
    assert.deepEqual(
      parseObjectKey(`${TEAM_A}/${DOC}/${fileName}`),
      { ok: false, status: 400, reason: "invalid_percent_encoding" },
      fileName,
    );
  }
});

test("structural check: keeps archive names with a literal % that is not an escape", () => {
  for (const key of [
    "Deal 100% final-20260202T131428Z.zip",
    "freeze-archives/Room 50% done-x1Y2-20260202T131428Z.zip",
  ]) {
    assert.equal(validateObjectKeyStructure(key).ok, true, key);
  }
});

test("structural check: rejects encodings nested deeper than the decode limit", () => {
  assert.deepEqual(
    validateObjectKeyStructure("freeze-archives/x%252525252541.zip"),
    { ok: false, status: 400, reason: "invalid_percent_encoding" },
  );
});

test("legitimate nested keys still pass after the encoding hardening", () => {
  for (const key of [
    `${TEAM_A}/${DOC}/clversion0000000000000/page-1.png`,
    `${TEAM_A}/${DOC}/redacted-job_1/contract.pdf`,
    `${TEAM_A}/agreements/clagreement00/signed/clresponse00.pdf`,
  ]) {
    assert.equal(authorizeObjectKeyForTeam(key, TEAM_A).ok, true, key);
  }
});
