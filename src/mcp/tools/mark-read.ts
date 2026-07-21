import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { emailService } from "../../services/email.service.js";
import { fail, guard, ok } from "../tool-result.js";

export function registerMarkReadTool(server: McpServer) {
  server.registerTool(
    "mark_read",
    {
      title: "Mark Read",
      description: "Mark an email as read (adds the Seen flag) by its UID.",
      inputSchema: z.object({
        uid: z.number().describe("UID of the email to mark as read."),
        folder: z
          .string()
          .optional()
          .describe("Mailbox containing the email (default INBOX)."),
      }),
    },
    async ({ uid, folder }) =>
      guard("imap", async () => {
        const mailbox = folder ?? "INBOX";
        console.error(`mark_read invoked (UID: ${uid}, folder: ${mailbox})`);

        const result = await emailService.markRead(uid, mailbox);

        if (!result.updated) {
          return fail(
            "NOT_FOUND",
            `Could not mark UID ${uid} as read in ${mailbox} (it may not exist).`
          );
        }

        return ok(`Email UID ${uid} in ${mailbox} marked as read.`);
      })
  );
}
