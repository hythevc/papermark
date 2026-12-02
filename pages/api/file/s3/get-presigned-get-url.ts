import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl as getCloudfrontSignedUrl } from "@aws-sdk/cloudfront-signer";
import { getSignedUrl as getS3SignedUrl } from "@aws-sdk/s3-request-presigner";

import { getTeamS3ClientAndConfig } from "@/lib/files/aws-client";
import { createPresignedGetUrlHandler } from "@/lib/files/presigned-get-url-handler";
import prisma from "@/lib/prisma";
import { log } from "@/lib/utils";

export default createPresignedGetUrlHandler({
  getInternalApiKey: () => process.env.INTERNAL_API_KEY,
  getTeamStorage: (teamId) => getTeamS3ClientAndConfig(teamId),
  isDataroomDocumentKey: async ({ teamId, dataroomId, documentId, key }) => {
    const match = await prisma.dataroomDocument.findFirst({
      where: {
        dataroomId,
        documentId,
        dataroom: { teamId },
        document: {
          teamId,
          versions: {
            some: { OR: [{ file: key }, { originalFile: key }] },
          },
        },
      },
      select: { id: true },
    });
    return match !== null;
  },
  signCloudfrontUrl: ({ url, keyPairId, privateKey, dateLessThan, policy }) =>
    policy
      ? getCloudfrontSignedUrl({ url, keyPairId, privateKey, policy })
      : getCloudfrontSignedUrl({
          url,
          keyPairId,
          privateKey,
          dateLessThan: dateLessThan!,
        }),
  signS3Url: ({
    client,
    bucket,
    key,
    responseContentDisposition,
    expiresInSeconds,
  }) =>
    getS3SignedUrl(
      client as S3Client,
      new GetObjectCommand({
        Bucket: bucket,
        Key: key,
        ...(responseContentDisposition
          ? { ResponseContentDisposition: responseContentDisposition }
          : {}),
      }),
      { expiresIn: expiresInSeconds },
    ),
  log: (entry) => {
    void log(entry);
  },
});
