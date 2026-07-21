import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { emailService } from "../../services/email.service.js";
import { fail, guard, okData } from "../tool-result.js";

export function registerReplyEmailTool(server: McpServer) {
  server.registerTool(
    "reply_email",
    {
      title: "Reply Email",
      description:
        "Reply to an existing email by its UID. Preserves conversation " +
        "threading (In-Reply-To / References), saves a copy to Sent, and logs " +
        "the send. Duplicate replies are blocked within 24h.",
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
        folder: z
          .string()
          .optional()
          .describe("Mailbox holding the original message (default INBOX)."),
        idempotency_key: z
          .string()
          .optional()
          .describe("Optional unique key to prevent duplicate replies."),
      }),
    },
    async ({ uid, body, html, replyAll, folder, idempotency_key }) =>
      guard("smtp", async () => {
        console.error(`reply_email invoked (UID: ${uid})`);

        const result = await emailService.replyEmail(uid, body, {
          html,
          replyAll,
          mailbox: folder,
          idempotencyKey: idempotency_key,
        });

        if (!result) {
          return fail(
            "NOT_FOUND",
            `No email found with UID ${uid} in ${folder ?? "INBOX"}. Cannot reply.`
          );
        }

        if (result.duplicate) {
          return fail(
            "DUPLICATE_SEND_BLOCKED",
            `An identical reply was already sent at ${result.previous?.timestamp}.`,
            { idempotency_key: result.idempotencyKey }
          );
        }

        const summary = `Reply sent.

To: ${result.to}
Subject: ${result.subject}
Message-ID: ${result.messageId}
Accepted: ${result.accepted.join(", ") || "none"}
Rejected: ${result.rejected.join(", ") || "none"}
Saved to Sent: ${result.savedToSent ? `yes (${result.sentMailbox})` : `NO — ${result.sentCopyError}`}
Server response: ${result.response}`;

        return okData(summary, {
          message_id: result.messageId,
          saved_to_sent: result.savedToSent,
          idempotency_key: result.idempotencyKey,
        });
      })
  );
}
