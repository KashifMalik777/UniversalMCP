import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { emailService } from "../../services/email.service.js";

export function registerSearchEmailsTool(server: McpServer) {
  server.registerTool(
    "search_emails",
    {
      title: "Search Emails",
      description:
        "Search the inbox by sender, subject, keyword, and/or unread status. " +
        "Any combination of filters can be used. Returns matching emails newest first.",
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
          .describe("Maximum number of results to return (default 20)."),
      }),
    },
    async (args) => {
      console.error(`search_emails invoked: ${JSON.stringify(args)}`);

      try {
        const results = await emailService.searchEmails({
          from: args?.from,
          subject: args?.subject,
          keyword: args?.keyword,
          unread: args?.unread,
          limit: args?.limit,
        });

        if (results.length === 0) {
          return {
            content: [
              {
                type: "text",
                text: "No emails matched your search.",
              },
            ],
          };
        }

        const output = results
          .map(
            (mail) => `UID: ${mail.uid}
From: ${mail.from}
Subject: ${mail.subject}
Date: ${mail.date}
Unread: ${mail.unread ? "Yes" : "No"}
`
          )
          .join("\n");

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
