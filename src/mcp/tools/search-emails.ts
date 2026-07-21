import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { emailService } from "../../services/email.service.js";
import { guard, ok } from "../tool-result.js";

export function registerSearchEmailsTool(server: McpServer) {
  server.registerTool(
    "search_emails",
    {
      title: "Search Emails",
      description:
        "Search a folder by sender, subject, keyword, and/or unread status. " +
        "Any combination of filters can be used. Searches INBOX by default; " +
        "use folder to search Sent, Drafts, Spam, Archive. Newest first.",
      inputSchema: z.object({
        from: z
          .string()
          .optional()
          .describe("Filter by sender name or email address, e.g. 'nike'."),
        subject: z
          .string()
          .optional()
          .describe("Filter by text in the subject line."),
        keyword: z
          .string()
          .optional()
          .describe("Free-text keyword to match in the email body."),
        unread: z
          .boolean()
          .optional()
          .describe("If true, only return unread emails."),
        limit: z
          .number()
          .optional()
          .describe("Maximum number of results (default 20)."),
        folder: z
          .string()
          .optional()
          .describe(
            "Mailbox to search: INBOX, Sent, Drafts, Spam, Archive. Default INBOX."
          ),
      }),
    },
    async (args) =>
      guard("imap", async () => {
        const folder = args?.folder ?? "INBOX";
        console.error(`search_emails invoked: ${JSON.stringify(args)}`);

        const results = await emailService.searchEmails({
          from: args?.from,
          subject: args?.subject,
          keyword: args?.keyword,
          unread: args?.unread,
          limit: args?.limit,
          mailbox: folder,
        });

        if (results.length === 0) {
          return ok(`No emails in ${folder} matched your search.`);
        }

        const output = results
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

        return ok(`Folder: ${folder} (${results.length} match)\n\n${output}`);
      })
  );
}
