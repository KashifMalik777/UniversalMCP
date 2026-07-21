import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { emailService } from "../../services/email.service.js";
import { fail, guard, okData } from "../tool-result.js";

export function registerDraftEmailTool(server: McpServer) {
  server.registerTool(
    "draft_email",
    {
      title: "Draft Email",
      description:
        "Compose an email and save it to the Drafts folder for review. " +
        "Does NOT send. Supports text and/or HTML bodies.",
      inputSchema: z.object({
        to: z
          .string()
          .describe("Recipient address(es), comma-separated for multiple."),
        subject: z.string().describe("The email subject line."),
        text: z.string().optional().describe("Plain-text body of the draft."),
        html: z.string().optional().describe("HTML body of the draft."),
        cc: z.string().optional().describe("CC address(es), comma-separated."),
        bcc: z.string().optional().describe("BCC address(es), comma-separated."),
      }),
    },
    async (args) =>
      guard("imap", async () => {
        console.error(`draft_email invoked (to: ${args?.to})`);

        if (!args?.text && !args?.html) {
          return fail(
            "VALIDATION_ERROR",
            "Provide at least a text or html body."
          );
        }

        const result = await emailService.saveDraft({
          to: args.to,
          subject: args.subject,
          text: args.text,
          html: args.html,
          cc: args.cc,
          bcc: args.bcc,
        });

        const summary = `Draft saved to "${result.mailbox}".

To: ${result.to}
Subject: ${result.subject}${result.uid ? `\nDraft UID: ${result.uid}` : ""}`;

        return okData(summary, {
          mailbox: result.mailbox,
          uid: result.uid,
        });
      })
  );
}
