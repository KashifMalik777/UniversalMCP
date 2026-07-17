import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { emailService } from "../../services/email.service.js";

export function registerMarkUnreadTool(server: McpServer) {
  server.registerTool(
    "mark_unread",
    {
      title: "Mark Unread",
      description: "Mark an email as unread (removes the Seen flag) by its UID.",
      inputSchema: z.object({
        uid: z.number().describe("UID of the email to mark as unread."),
      }),
    },
    async ({ uid }) => {
      console.error(`mark_unread invoked (UID: ${uid})`);

      try {
        const result = await emailService.markUnread(uid);

        return {
          content: [
            {
              type: "text",
              text: result.updated
                ? `Email UID ${uid} marked as unread.`
                : `Could not mark UID ${uid} as unread (email may not exist).`,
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
