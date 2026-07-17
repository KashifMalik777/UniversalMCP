import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { emailService } from "../../services/email.service.js";

export function registerSendEmailTool(server: McpServer) {
  server.registerTool(
    "send_email",
    {
      title: "Send Email",
      description:
        "Send a new email via SMTP. Supports a plain-text body, an HTML body, " +
        "or both, plus optional CC and BCC recipients.",
      inputSchema: z.object({
        to: z
          .string()
          .describe("Recipient address(es), comma-separated for multiple."),
        subject: z.string().describe("The email subject line."),
        text: z
          .string()
          .optional()
          .describe("Plain-text body of the email."),
        html: z
          .string()
          .optional()
          .describe("HTML body of the email (optional)."),
        cc: z
          .string()
          .optional()
          .describe("CC address(es), comma-separated."),
        bcc: z
          .string()
          .optional()
          .describe("BCC address(es), comma-separated."),
      }),
    },
    async (args) => {
      console.error(`send_email invoked (to: ${args?.to})`);

      if (!args?.text && !args?.html) {
        return {
          content: [
            {
              type: "text",
              text: "Cannot send: provide at least a text or html body.",
            },
          ],
        };
      }

      try {
        const info = await emailService.sendEmail({
          to: args.to,
          subject: args.subject,
          text: args.text,
          html: args.html,
          cc: args.cc,
          bcc: args.bcc,
        });

        const output = `Email sent.

To: ${args.to}
Subject: ${args.subject}
Message-ID: ${info.messageId}
Accepted: ${(info.accepted ?? []).join(", ") || "none"}
Rejected: ${(info.rejected ?? []).join(", ") || "none"}
Server response: ${info.response ?? ""}`;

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
