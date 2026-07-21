import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { emailService } from "../../services/email.service.js";
import { fail, guard, okData } from "../tool-result.js";

export function registerSendEmailTool(server: McpServer) {
  server.registerTool(
    "send_email",
    {
      title: "Send Email",
      description:
        "Send a new email via SMTP. A copy is saved to the Sent folder and " +
        "every send is written to the local send log. Duplicate sends are " +
        "blocked within 24h via an idempotency key.",
      inputSchema: z.object({
        to: z
          .string()
          .describe("Recipient address(es), comma-separated for multiple."),
        subject: z.string().describe("The email subject line."),
        text: z.string().optional().describe("Plain-text body of the email."),
        html: z.string().optional().describe("HTML body of the email."),
        cc: z.string().optional().describe("CC address(es), comma-separated."),
        bcc: z.string().optional().describe("BCC address(es), comma-separated."),
        idempotency_key: z
          .string()
          .optional()
          .describe(
            "Optional unique key for this send. If omitted, one is derived " +
              "from to+subject+date. Re-sending the same key within 24h is refused."
          ),
      }),
    },
    async (args) =>
      guard("smtp", async () => {
        console.error(`send_email invoked (to: ${args?.to})`);

        if (!args?.text && !args?.html) {
          return fail(
            "VALIDATION_ERROR",
            "Provide at least a text or html body."
          );
        }

        const result = await emailService.sendEmail({
          to: args.to,
          subject: args.subject,
          text: args.text,
          html: args.html,
          cc: args.cc,
          bcc: args.bcc,
          idempotencyKey: args.idempotency_key,
        });

        if (result.duplicate) {
          return fail(
            "DUPLICATE_SEND_BLOCKED",
            `An identical email was already sent at ${result.previous?.timestamp}. ` +
              `Not sending again. Pass a different idempotency_key to force a new send.`,
            {
              idempotency_key: result.idempotencyKey,
              previous_message_id: result.previous?.messageId,
              to: result.to,
              subject: result.subject,
            }
          );
        }

        const summary = `Email sent.

To: ${result.to}
Subject: ${result.subject}
Message-ID: ${result.messageId}
Accepted: ${result.accepted.join(", ") || "none"}
Rejected: ${result.rejected.join(", ") || "none"}
Saved to Sent: ${result.savedToSent ? `yes (${result.sentMailbox})` : `NO — ${result.sentCopyError}`}
Server response: ${result.response}`;

        return okData(summary, {
          message_id: result.messageId,
          accepted: result.accepted,
          rejected: result.rejected,
          saved_to_sent: result.savedToSent,
          sent_mailbox: result.sentMailbox,
          sent_copy_error: result.sentCopyError,
          idempotency_key: result.idempotencyKey,
        });
      })
  );
}
