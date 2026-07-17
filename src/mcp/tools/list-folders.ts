import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { emailService } from "../../services/email.service.js";

export function registerListFoldersTool(server: McpServer) {
  server.registerTool(
    "list_folders",
    {
      title: "List Folders",
      description:
        "List all mailboxes/folders on the account (Inbox, Sent, Drafts, etc.) " +
        "with their special-use type where available.",
      inputSchema: z.object({}),
    },
    async () => {
      console.error("list_folders invoked");

      try {
        const folders = await emailService.listFolders();

        if (folders.length === 0) {
          return {
            content: [
              {
                type: "text",
                text: "No folders found.",
              },
            ],
          };
        }

        const output = folders
          .map(
            (folder) =>
              `${folder.path}${
                folder.specialUse ? `  [${folder.specialUse}]` : ""
              }`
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
