import { DocumentStorageType } from "@prisma/client";
import { getDownloadUrl } from "@vercel/blob";
import { match } from "ts-pattern";

import {
  ObjectKeyAuthorizationError,
  authorizeObjectKeyForTeam,
} from "@/lib/files/object-key";

export type GetFileOptions = {
  type: DocumentStorageType;
  data: string;
  /**
   * The team the caller has authorised this request for (the signed-in
   * member's team, or the team of the link being viewed). S3 keys are only
   * signed when they live under this team's prefix.
   */
  teamId: string;
  /**
   * For dataroom-link downloads: the dataroom and document the viewer was
   * authorised for. The signer re-checks that the document is in the
   * dataroom, both belong to `teamId`, and `data` is one of its files.
   */
  dataroomId?: string;
  documentId?: string;
  isDownload?: boolean;
  /** Signed URL lifetime in milliseconds (server-side S3 only, capped at 1 hour) */
  expiresIn?: number;
  /**
   * Override the Content-Disposition returned for this single download.
   * Only honored for S3-backed documents on origins that are not fronted by
   * CloudFront (CloudFront strips/ignores the override).
   */
  responseContentDisposition?: string;
};

export const getFile = async ({
  type,
  data,
  teamId,
  dataroomId,
  documentId,
  isDownload = false,
  expiresIn,
  responseContentDisposition,
}: GetFileOptions): Promise<string> => {
  const url = await match(type)
    .with(DocumentStorageType.VERCEL_BLOB, () => {
      if (isDownload) {
        return getDownloadUrl(data);
      } else {
        return data;
      }
    })
    .with(DocumentStorageType.S3_PATH, async () =>
      getFileFromS3({
        key: data,
        teamId,
        dataroomId,
        documentId,
        expiresIn,
        responseContentDisposition,
      }),
    )
    .exhaustive();

  return url;
};

type SignRequest = {
  key: string;
  teamId: string;
  dataroomId?: string;
  documentId?: string;
  expiresIn?: number;
  responseContentDisposition?: string;
};

const fetchPresignedUrl = async (
  endpoint: string,
  headers: Record<string, string>,
  {
    key,
    teamId,
    dataroomId,
    documentId,
    expiresIn,
    responseContentDisposition,
  }: SignRequest,
): Promise<string> => {
  const response = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({
      key,
      teamId,
      ...(dataroomId && { dataroomId }),
      ...(documentId && { documentId }),
      ...(expiresIn && { expiresIn }),
      ...(responseContentDisposition && { responseContentDisposition }),
    }),
  });

  if (!response.ok) {
    const contentType = response.headers.get("content-type");
    let errorMessage: string;

    if (contentType && contentType.includes("application/json")) {
      try {
        const error = await response.json();
        errorMessage =
          error.message || `Request failed with status ${response.status}`;
      } catch (parseError) {
        const textError = await response.text();
        errorMessage =
          textError || `Request failed with status ${response.status}`;
      }
    } else {
      const textError = await response.text();
      errorMessage =
        textError || `Request failed with status ${response.status}`;
    }

    throw new Error(errorMessage);
  }

  const { url } = (await response.json()) as { url: string };
  return url;
};

const getFileFromS3 = async (request: SignRequest) => {
  // Never ask for a signature on a key that is malformed or belongs to a
  // different team; the signer enforces the same rule again.
  const authorized = authorizeObjectKeyForTeam(request.key, request.teamId);
  if (!authorized.ok) {
    throw new ObjectKeyAuthorizationError(authorized.status, authorized.reason);
  }

  const isServer =
    typeof window === "undefined" && !!process.env.INTERNAL_API_KEY;

  if (isServer) {
    return fetchPresignedUrl(
      `${process.env.NEXT_PUBLIC_BASE_URL}/api/file/s3/get-presigned-get-url`,
      {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.INTERNAL_API_KEY}`,
      },
      request,
    );
  } else {
    return fetchPresignedUrl(
      `/api/file/s3/get-presigned-get-url-proxy`,
      {
        "Content-Type": "application/json",
      },
      {
        key: request.key,
        teamId: request.teamId,
        responseContentDisposition: request.responseContentDisposition,
      },
    );
  }
};
