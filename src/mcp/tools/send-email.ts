import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { emailService } from "../../services/email.service.js";
import { fail, guard, okData } from "../tool-result.js";

const attachmentSchema = z.object({
  filename: z.string(),
  content_base64: z.string().optional(),
  path: z.string().optional(),
  contentType: z.string().optional(),
});

export function registerSendEmailTool(server: McpServer) {
  server.registerTool(
    "send_email",
    {
      title: "Send Email",
      description:
        "Send an email via SMTP. Saves a copy to Sent, logs the send, blocks " +
        "duplicates, checks the suppression list, validates recipients, and " +
        "enforces the daily cap. Supports attachments, {{variables}}, " +
        "dry_run, and scheduling via send_at.",
      inputSchema: z.object({
        to: z.string().describe("Recipient address(es), comma-separated."),
        subject: z.string().describe("Subject line. May contain {{variables}}."),
        text: z.string().optional().describe("Plain-text body. May contain {{variables}}."),
        html: z.string().optional().describe("HTML body. May contain {{variables}}."),
        cc: z.string().optional().describe("CC address(es)."),
        bcc: z.string().optional().describe("BCC address(es)."),
        reply_to: z.string().optional().describe("Reply-To address."),
        list_unsubscribe: z
          .string()
          .optional()
          .describe("List-Unsubscribe URL or mailto: for cold outreach."),
        variables: z
          .record(z.string(), z.string())
          .optional()
          .describe('Values for {{placeholders}}, e.g. {"first_name":"Nicola"}.'),
        attachments: z
          .array(attachmentSchema)
          .optional()
          .describe("Attachments: filename plus content_base64 or a server path."),
        idempotency_key: z
          .string()
          .optional()
          .describe("Unique key; a repeat within 24h is refused."),
        send_at: z
          .string()
          .optional()
          .describe("ISO datetime to schedule the send instead of sending now."),
        dry_run: z
          .boolean()
          .optional()
          .describe("Build and return the exact message without sending."),
        skip_validation: z
          .boolean()
          .optional()
          .describe("Skip syntax/MX validation of recipients."),
        recipient_timezone: z
          .string()
          .optional()
          .describe("IANA timezone for the send-window check, e.g. Europe/London."),
      }),
    },
    async (args) =>
      guard("smtp", async () => {
        console.error(`send_email invoked (to: ${args?.to})`);

        if (!args?.text && !args?.html) {
          return fail("VALIDATION_ERROR", "Provide at least a text or html body.");
        }

        const base = {
          to: args.to,
          subject: args.subject,
          text: args.text,
          html: args.html,
          cc: args.cc,
          bcc: args.bcc,
          replyTo: args.reply_to,
          listUnsubscribe: args.list_unsubscribe,
          variables: args.variables,
          attachments: args.attachments,
          idempotencyKey: args.idempotency_key,
          skipValidation: args.skip_validation,
          recipientTimezone: args.recipient_timezone,
        };

        // Scheduled path.
        if (args.send_at) {
          const when = new Date(args.send_at);
          const item = await emailService.scheduleSend(when, base);
          return okData(
            `Scheduled for ${item.sendAt}.\n\nTo: ${item.payload.to}\nSubject: ${item.payload.subject}\nQueue ID: ${item.id}`,
            { queue_id: item.id, send_at: item.sendAt, status: item.status }
          );
        }

        const result = await emailService.sendEmail({
          ...base,
          dryRun: args.dry_run,
        });

        if (result.duplicate) {
          return fail(
            "DUPLICATE_SEND_BLOCKED",
            `An identical email was already sent at ${result.previous?.timestamp}. ` +
              `Pass a different idempotency_key to force a new send.`,
            {
              idempotency_key: result.idempotencyKey,
              previous_message_id: result.previous?.messageId,
              to: result.to,
              subject: result.subject,
            }
          );
        }

        if (result.dryRun) {
          return okData(
            `DRY RUN — nothing was sent.\n\nTo: ${result.to}\nSubject: ${result.subject}\n\n--- message preview ---\n${result.preview}`,
            { dry_run: true, message_id: result.messageId, warnings: result.warnings }
          );
        }

        const summary = `Email sent.

To: ${result.to}
Subject: ${result.subject}
Message-ID: ${result.messageId}
Accepted: ${result.accepted.join(", ") || "none"}
Rejected: ${result.rejected.join(", ") || "none"}
Saved to Sent: ${result.savedToSent ? `yes (${result.sentMailbox})` : `NO — ${result.sentCopyError}`}
Server response: ${result.response}${
          result.warnings.length ? `\nWarnings: ${result.warnings.join("; ")}` : ""
        }`;

        return okData(summary, {
          message_id: result.messageId,
          accepted: result.accepted,
          rejected: result.rejected,
          saved_to_sent: result.savedToSent,
          idempotency_key: result.idempotencyKey,
          warnings: result.warnings,
        });
      })
  );
}
