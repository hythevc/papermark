import type { NextApiRequest, NextApiResponse } from "next";

import {
  authorizeObjectKeyForTeam,
  parseObjectKey,
} from "@/lib/files/object-key";

export type PresignedGetUrlProxyDeps = {
  getSessionUserId: (
    req: NextApiRequest,
    res: NextApiResponse,
  ) => Promise<string | null>;
  isTeamMember: (userId: string, teamId: string) => Promise<boolean>;
  forwardToSigner: (body: {
    key: string;
    teamId: string;
    expiresIn?: number;
    responseContentDisposition?: string;
  }) => Promise<{ status: number; body: unknown }>;
};

/**
 * Browser-facing proxy to the internal signer. The signed-in user must be a
 * member of the team that owns the key; when the client names a team, the key
 * must belong to it. Malformed keys are refused before any database lookup.
 */
export function createPresignedGetUrlProxyHandler(
  deps: PresignedGetUrlProxyDeps,
) {
  return async function handler(req: NextApiRequest, res: NextApiResponse) {
    if (req.method !== "POST") {
      return res.status(405).end("Method Not Allowed");
    }

    const userId = await deps.getSessionUserId(req, res);
    if (!userId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const { key, teamId, expiresIn, responseContentDisposition } = (req.body ??
      {}) as {
      key?: unknown;
      teamId?: unknown;
      expiresIn?: unknown;
      responseContentDisposition?: unknown;
    };

    const parsed = parseObjectKey(key);
    if (!parsed.ok) {
      return res
        .status(400)
        .json({ message: "Invalid key format", reason: parsed.reason });
    }

    if (teamId !== undefined) {
      const matches = authorizeObjectKeyForTeam(parsed.value.key, teamId);
      if (!matches.ok) {
        return res
          .status(matches.status)
          .json({ message: "Forbidden", reason: matches.reason });
      }
    }

    const ownerTeamId = parsed.value.teamId;
    if (!(await deps.isTeamMember(userId, ownerTeamId))) {
      return res
        .status(403)
        .json({ message: "Forbidden: You are not a member of this team" });
    }

    const forwarded = await deps.forwardToSigner({
      key: parsed.value.key,
      teamId: ownerTeamId,
      ...(typeof expiresIn === "number" ? { expiresIn } : {}),
      ...(typeof responseContentDisposition === "string" &&
      responseContentDisposition
        ? { responseContentDisposition }
        : {}),
    });
    return res.status(forwarded.status).json(forwarded.body);
  };
}
