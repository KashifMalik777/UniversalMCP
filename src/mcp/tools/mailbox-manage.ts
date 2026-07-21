import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { emailService } from "../../services/email.service.js";
import { fail, guard, okData } from "../tool-result.js";

export function registerMailboxManageTools(server: McpServer) {
  server.registerTool(
    "delete_email",
    {
      title: "Delete Email",
      description:
        "Permanently delete an email by UID (expunges it). Use move_email to " +
        "Trash instead if you want it recoverable.",
      inputSchema: z.object({
        uid: z.number().describe("UID of the email to delete."),
        folder: z.string().optional().describe("Mailbox (default INBOX)."),
      }),
    },
    async ({ uid, folder }) =>
      guard("imap", async () => {
        const mailbox = folder ?? "INBOX";
        console.error(`delete_email invoked (UID: ${uid}, folder: ${mailbox})`);

        const result = await emailService.deleteEmail(uid, mailbox);

        if (!result.deleted) {
          return fail(
            "NOT_FOUND",
            `Could not delete UID ${uid} from ${mailbox} (it may not exist).`
          );
        }

        return okData(`Deleted email UID ${uid} from ${mailbox}.`, {
          uid,
          mailbox,
        });
      })
  );

  server.registerTool(
    "move_email",
    {
      title: "Move Email",
      description:
        "Move an email to another folder — e.g. Archive, Trash, or a custom folder.",
      inputSchema: z.object({
        uid: z.number().describe("UID of the email to move."),
        target: z.string().describe("Destination folder, e.g. Archive or Trash."),
        folder: z.string().optional().describe("Source mailbox (default INBOX)."),
      }),
    },
    async ({ uid, target, folder }) =>
      guard("imap", async () => {
        const mailbox = folder ?? "INBOX";
        console.error(`move_email invoked (UID: ${uid}, ${mailbox} -> ${target})`);

        const result = await emailService.moveEmail(uid, target, mailbox);

        if (!result.moved) {
          return fail(
            "NOT_FOUND",
            `Could not move UID ${uid} from ${mailbox} to ${target}.`
          );
        }

        return okData(`Moved email UID ${uid} from ${mailbox} to ${target}.`, result);
      })
  );
}
