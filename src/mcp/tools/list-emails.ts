import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { emailService } from "../../services/email.service.js";
import { guard, ok } from "../tool-result.js";

export function registerListEmailsTool(server: McpServer) {
  server.registerTool(
    "list_emails",
    {
      title: "List Emails",
      description:
        "Returns the latest emails from a folder (INBOX by default). Use the " +
        "folder parameter to read Sent, Drafts, Spam, Archive, etc.",
      inputSchema: z.object({
        limit: z.number().optional().describe("How many emails (default 10)."),
        folder: z
          .string()
          .optional()
          .describe(
            "Mailbox to read: INBOX, Sent, Drafts, Spam, Archive, Trash. Default INBOX."
          ),
      }),
    },
    async (args) =>
      guard("imap", async () => {
        const limit = args?.limit ?? 10;
        const folder = args?.folder ?? "INBOX";
        console.error(`list_emails invoked (folder: ${folder}, limit: ${limit})`);

        const emails = await emailService.listInbox(limit, folder);

        if (emails.length === 0) {
          return ok(`${folder} is empty.`);
        }

        const output = emails
          .map(
            (mail) => `UID: ${mail.uid}
From: ${mail.from}
To: ${mail.to}
Subject: ${mail.subject}
Date: ${mail.date}
Unread: ${mail.unread ? "Yes" : "No"}
`
          )
          .join("\n");

        return ok(`Folder: ${folder} (${emails.length} shown)\n\n${output}`);
      })
  );
}
