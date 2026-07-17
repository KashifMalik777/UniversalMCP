import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { emailService } from "../../services/email.service.js";

export function registerListEmailsTool(server: McpServer) {
  server.registerTool(
    "list_emails",
    {
      title: "List Emails",
      description: "Returns the latest emails from the inbox.",
      inputSchema: z.object({
        limit: z.number().optional(),
      }),
    },
    async (args) => {
      const limit = args?.limit ?? 10;

      try {
        const emails = await emailService.listInbox(limit);

        const output = emails
          .map(
            (mail) => `From: ${mail.from}
Subject: ${mail.subject}
Date: ${mail.date}
`
          )
          .join("\n");

        return {
          content: [
            {
              type: "text",
              text: output || "Inbox is empty.",
            },
          ],
        };
      } catch (error: any) {
        console.error(error);

        throw error;
      }
    }
  );
}