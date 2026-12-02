import { DocumentStorageType } from "@prisma/client";

import { getFile } from "@/lib/files/get-file";
import {
  ObjectKeyAuthorizationError,
  parseObjectKey,
} from "@/lib/files/object-key";

/**
 * Sign one document page image for a viewer. A page whose stored key fails
 * object-key authorization is returned as `null` (the viewer already treats a
 * page without a URL as not yet loaded) instead of failing every other page
 * in the response. The refused key is still never signed. Any other error is
 * rethrown.
 *
 * Refusals are logged with the document, version and page ids. Only the key's
 * teamId/docId segments are logged (and only when the key parses), never the
 * filename. A 403 (key from another team) is logged as an error; a 400
 * (malformed key) as a warning.
 */
export async function signPageFileOrNull({
  data,
  type,
  teamId,
  documentId,
  versionId,
  pageNumber,
}: {
  data: string;
  type: DocumentStorageType;
  teamId: string;
  documentId?: string;
  versionId?: string;
  pageNumber?: number;
}): Promise<string | null> {
  try {
    return await getFile({ data, type, teamId });
  } catch (error) {
    if (!(error instanceof ObjectKeyAuthorizationError)) throw error;

    const parsed = parseObjectKey(data);
    const details = {
      status: error.status,
      reason: error.reason,
      teamId,
      documentId,
      versionId,
      pageNumber,
      ...(parsed.ok
        ? { keyTeamId: parsed.value.teamId, keyDocId: parsed.value.docId }
        : {}),
    };
    const message = "Refused to sign a document page; returned it unsigned";
    if (error.status === 403) console.error(message, details);
    else console.warn(message, details);
    return null;
  }
}
