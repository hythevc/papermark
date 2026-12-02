import { DocumentStorageType } from "@prisma/client";

import { getFile } from "@/lib/files/get-file";
import { ObjectKeyAuthorizationError } from "@/lib/files/object-key";

/**
 * Sign one document page image for a viewer. A page whose stored key fails
 * object-key authorization is returned as `null` (the viewer already treats a
 * page without a URL as not yet loaded) instead of failing every other page
 * in the response. The refused key is still never signed. Any other error is
 * rethrown.
 */
export async function signPageFileOrNull({
  data,
  type,
  teamId,
}: {
  data: string;
  type: DocumentStorageType;
  teamId: string;
}): Promise<string | null> {
  try {
    return await getFile({ data, type, teamId });
  } catch (error) {
    if (error instanceof ObjectKeyAuthorizationError) {
      console.warn(
        `Skipped signing a document page (${error.status} ${error.reason})`,
      );
      return null;
    }
    throw error;
  }
}
