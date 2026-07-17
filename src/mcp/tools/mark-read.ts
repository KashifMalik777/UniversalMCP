import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { emailService } from "../../services/email.service.js";

export function registerMarkReadTool(server: McpServer) {
  server.registerTool(
    "mark_read",
    {
      title: "Mark Read",
      description: "Mark an email as read (adds the Seen flag) by its UID.",
      inputSchema: z.object({
        uid: z.number().describe("UID of the email to mark as read."),
      }),
    },
    async ({ uid }) => {
      console.error(`mark_read invoked (UID: ${uid})`);

      try {
        const result = await emailService.markRead(uid);

        return {
          content: [
            {
              type: "text",
              text: result.updated
                ? `Email UID ${uid} marked as read.`
                : `Could not mark UID ${uid} as read (email may not exist).`,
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
