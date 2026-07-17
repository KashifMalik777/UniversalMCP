import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { emailService } from "../../services/email.service.js";

export function registerReadEmailTool(server: McpServer) {
  server.registerTool(
    "read_email",
    {
      title: "Read Email",
      description: "Reads a full email by its UID.",
      inputSchema: z.object({
        uid: z.number(),
      }),
    },

    async ({ uid }) => {
      console.error(`read_email invoked (UID: ${uid})`);

      try {
        const email = await emailService.readEmail(uid);

        if (!email) {
          return {
            content: [
              {
                type: "text",
                text: `No email found with UID ${uid}.`,
              },
            ],
          };
        }

        const output = `From: ${email.from}

To: ${email.to}

CC: ${email.cc}

Subject: ${email.subject}

Date: ${email.date}

Unread: ${email.unread ? "Yes" : "No"}

----------------------------------------

${email.text}`;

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