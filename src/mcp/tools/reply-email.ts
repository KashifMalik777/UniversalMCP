import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { emailService } from "../../services/email.service.js";

export function registerReplyEmailTool(server: McpServer) {
  server.registerTool(
    "reply_email",
    {
      title: "Reply Email",
      description:
        "Reply to an existing email by its UID. Preserves conversation threading " +
        "(In-Reply-To / References) and prefixes the subject with 'Re:'. " +
        "Set replyAll to also copy the original recipients.",
      inputSchema: z.object({
        uid: z.number().describe("UID of the email to reply to."),
        body: z.string().describe("The reply message content."),
        html: z
          .boolean()
          .optional()
          .describe("If true, treat body as HTML instead of plain text."),
        replyAll: z
          .boolean()
          .optional()
          .describe("If true, CC the original To/Cc recipients."),
      }),
    },
    async ({ uid, body, html, replyAll }) => {
      console.error(`reply_email invoked (UID: ${uid})`);

      try {
        const result = await emailService.replyEmail(uid, body, {
          html,
          replyAll,
        });

        if (!result) {
          return {
            content: [
              {
                type: "text",
                text: `No email found with UID ${uid}. Cannot reply.`,
              },
            ],
          };
        }

        const output = `Reply sent.

To: ${result.to}
Subject: ${result.subject}
Message-ID: ${result.messageId}
Accepted: ${(result.accepted ?? []).join(", ") || "none"}
Rejected: ${(result.rejected ?? []).join(", ") || "none"}
Server response: ${result.response ?? ""}`;

        return {
          content: [
            {
              type: "text",
              text: output,
            },
          ],
        };
      } catch (error) {
        console.error(error);
        throw error;
      }
    }
  );
}
