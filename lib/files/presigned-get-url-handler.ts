import type { NextApiRequest, NextApiResponse } from "next";

import { verifyInternalBearer } from "@/lib/auth/internal-api-key";
import { ONE_HOUR, ONE_SECOND, TWO_MINUTES } from "@/lib/constants";
import {
  authorizeObjectKeyForTeam,
  isValidIdSegment,
} from "@/lib/files/object-key";

export type SignerStorage = {
  client: unknown;
  config: {
    bucket: string;
    distributionHost?: string | null;
    distributionKeyId?: string | null;
    distributionKeyContents?: string | null;
  };
};

export type PresignedGetUrlDeps = {
  getInternalApiKey: () => string | undefined;
  getTeamStorage: (teamId: string) => Promise<SignerStorage>;
  /**
   * True only when `documentId` is in `dataroomId`, both belong to `teamId`,
   * and `key` is one of that document's stored version files.
   */
  isDataroomDocumentKey: (input: {
    teamId: string;
    dataroomId: string;
    documentId: string;
    key: string;
  }) => Promise<boolean>;
  signCloudfrontUrl: (input: {
    url: string;
    keyPairId: string;
    privateKey: string;
    dateLessThan?: string;
    policy?: string;
  }) => string;
  signS3Url: (input: {
    client: unknown;
    bucket: string;
    key: string;
    responseContentDisposition?: string;
    expiresInSeconds: number;
  }) => Promise<string>;
  now?: () => number;
  log?: (entry: { message: string; type: "error" | "info" }) => void;
};

type SignerRequestBody = {
  key?: unknown;
  teamId?: unknown;
  dataroomId?: unknown;
  documentId?: unknown;
  expiresIn?: unknown;
  responseContentDisposition?: unknown;
};

/**
 * Internal signer for CloudFront / S3 GET URLs. Callers authenticate with the
 * INTERNAL_API_KEY bearer token and must state the team they authorised the
 * request for; dataroom downloads also state the dataroom and document. A key
 * that is malformed (400), belongs to another team (403) or is not a file of
 * the stated dataroom document (403) is never signed.
 */
export function createPresignedGetUrlHandler(deps: PresignedGetUrlDeps) {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => {});

  return async function handler(req: NextApiRequest, res: NextApiResponse) {
    if (req.method !== "POST") {
      return res.status(405).end("Method Not Allowed");
    }

    const bearer = verifyInternalBearer(
      req.headers.authorization,
      deps.getInternalApiKey(),
    );
    if (bearer === "misconfigured") {
      log({
        message: "INTERNAL_API_KEY environment variable is not set",
        type: "error",
      });
      return res.status(500).json({ message: "Server configuration error" });
    }
    if (bearer !== "ok") {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const body = (req.body ?? {}) as SignerRequestBody;

    const authorized = authorizeObjectKeyForTeam(body.key, body.teamId);
    if (!authorized.ok) {
      log({
        message: `Refused to sign object key (${authorized.status} ${authorized.reason})`,
        type: "error",
      });
      return res.status(authorized.status).json({
        error: authorized.status === 403 ? "Forbidden" : "Invalid object key",
        reason: authorized.reason,
      });
    }
    const { key, teamId } = authorized.value;

    const hasDataroom = body.dataroomId !== undefined;
    const hasDocument = body.documentId !== undefined;
    if (hasDataroom || hasDocument) {
      if (
        !isValidIdSegment(body.dataroomId) ||
        !isValidIdSegment(body.documentId)
      ) {
        return res.status(400).json({
          error: "Invalid dataroom context",
          reason: "dataroom_context",
        });
      }
      const belongs = await deps.isDataroomDocumentKey({
        teamId,
        dataroomId: body.dataroomId,
        documentId: body.documentId,
        key,
      });
      if (!belongs) {
        log({
          message:
            "Refused to sign object key (403 dataroom_document_mismatch)",
          type: "error",
        });
        return res
          .status(403)
          .json({ error: "Forbidden", reason: "dataroom_document_mismatch" });
      }
    }

    const requestedExpiresIn =
      typeof body.expiresIn === "number" &&
      Number.isFinite(body.expiresIn) &&
      body.expiresIn > 0
        ? body.expiresIn
        : TWO_MINUTES;
    const expiration = Math.min(requestedExpiresIn, ONE_HOUR);
    const responseContentDisposition =
      typeof body.responseContentDisposition === "string" &&
      body.responseContentDisposition.length > 0
        ? body.responseContentDisposition
        : undefined;

    try {
      const { client, config } = await deps.getTeamStorage(teamId);

      if (config.distributionHost) {
        const distributionUrl = new URL(
          key,
          `https://${config.distributionHost}`,
        );

        if (!responseContentDisposition) {
          const url = deps.signCloudfrontUrl({
            url: distributionUrl.toString(),
            keyPairId: `${config.distributionKeyId}`,
            privateKey: `${config.distributionKeyContents}`,
            dateLessThan: new Date(now() + expiration).toISOString(),
          });

          return res.status(200).json({ url });
        }

        // Use a custom policy (wildcard resource) when overriding
        // Content-Disposition. The RFC 5987 `filename*=UTF-8''...` syntax
        // contains `''`, which the canned-policy path can't sign correctly:
        // the signer leaves `'` literal (encodeURIComponent), but browsers
        // re-encode it to `%27` on send, so the URL no longer matches what
        // was signed and CloudFront returns AccessDenied. Signing the
        // Policy JSON instead of the URL bytes sidesteps the mismatch.
        distributionUrl.searchParams.set(
          "response-content-disposition",
          responseContentDisposition,
        );

        const resourceBase = `https://${config.distributionHost}${distributionUrl.pathname}`;
        const policy = JSON.stringify({
          Statement: [
            {
              Resource: `${resourceBase}?*`,
              Condition: {
                DateLessThan: {
                  "AWS:EpochTime": Math.floor(
                    (now() + expiration) / ONE_SECOND,
                  ),
                },
              },
            },
          ],
        });

        const url = deps.signCloudfrontUrl({
          url: distributionUrl.toString(),
          policy,
          keyPairId: `${config.distributionKeyId}`,
          privateKey: `${config.distributionKeyContents}`,
        });

        return res.status(200).json({ url });
      }

      const url = await deps.signS3Url({
        client,
        bucket: config.bucket,
        key,
        responseContentDisposition,
        expiresInSeconds: expiration / ONE_SECOND,
      });

      return res.status(200).json({ url });
    } catch (error) {
      log({
        message: `Error getting presigned get url for ${key} \n\n ${error}`,
        type: "error",
      });
      return res.status(500).json({ error: "AWS Cloudfront Signed URL Error" });
    }
  };
}
