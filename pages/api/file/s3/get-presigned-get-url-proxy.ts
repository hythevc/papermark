import { authOptions } from "@/pages/api/auth/[...nextauth]";
import { getServerSession } from "next-auth/next";

import { createPresignedGetUrlProxyHandler } from "@/lib/files/presigned-get-url-proxy-handler";
import prisma from "@/lib/prisma";
import { CustomUser } from "@/lib/types";

export default createPresignedGetUrlProxyHandler({
  getSessionUserId: async (req, res) => {
    const session = await getServerSession(req, res, authOptions);
    return session ? (session.user as CustomUser).id : null;
  },
  isTeamMember: async (userId, teamId) => {
    const membership = await prisma.userTeam.findUnique({
      where: { userId_teamId: { userId, teamId } },
      select: { teamId: true },
    });
    return membership !== null;
  },
  forwardToSigner: async (body) => {
    try {
      const response = await fetch(
        `${process.env.NEXTAUTH_URL}/api/file/s3/get-presigned-get-url`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${process.env.INTERNAL_API_KEY}`,
          },
          body: JSON.stringify(body),
        },
      );

      const contentType = response.headers.get("content-type");
      if (contentType && contentType.includes("application/json")) {
        try {
          return { status: response.status, body: await response.json() };
        } catch {
          // fall through to a generic message below
        }
      }
      return {
        status: response.status,
        body: response.ok
          ? { message: "Unexpected signer response" }
          : { message: `Request failed with status ${response.status}` },
      };
    } catch (error) {
      console.error("Proxy error:", error);
      return { status: 500, body: { message: "Internal server error" } };
    }
  },
});
