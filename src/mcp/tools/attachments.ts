import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { emailService } from "../../services/email.service.js";
import { fail, guard, ok, okData } from "../tool-result.js";

export function registerAttachmentTools(server: McpServer) {
  server.registerTool(
    "list_attachments",
    {
      title: "List Attachments",
      description: "List the attachments on an email, with their index, name, type and size.",
      inputSchema: z.object({
        uid: z.number().describe("UID of the email."),
        folder: z.string().optional().describe("Mailbox (default INBOX)."),
      }),
    },
    async ({ uid, folder }) =>
      guard("imap", async () => {
        const mailbox = folder ?? "INBOX";
        const list = await emailService.listAttachments(uid, mailbox);

        if (list.length === 0) {
          return ok(`Email UID ${uid} in ${mailbox} has no attachments.`);
        }

        const output = list
          .map(
            (a) =>
              `[${a.index}] ${a.filename} — ${a.contentType} — ${
                a.size ? `${Math.round(a.size / 1024)} KB` : "unknown size"
              }`
          )
          .join("\n");

        return okData(`${list.length} attachment(s):\n\n${output}`, {
          attachments: list,
        });
      })
  );

  server.registerTool(
    "download_attachment",
    {
      title: "Download Attachment",
      description:
        "Download an attachment by index. Provide save_path to write it to " +
        "the server's disk, otherwise base64 content is returned.",
      inputSchema: z.object({
        uid: z.number().describe("UID of the email."),
        index: z.number().describe("Attachment index from list_attachments."),
        folder: z.string().optional().describe("Mailbox (default INBOX)."),
        save_path: z
          .string()
          .optional()
          .describe("Absolute path on the server to save the file to."),
      }),
    },
    async ({ uid, index, folder, save_path }) =>
      guard("imap", async () => {
        const mailbox = folder ?? "INBOX";
        const result = await emailService.downloadAttachment(
          uid,
          index,
          mailbox,
          save_path
        );

        if (!result) {
          return fail(
            "NOT_FOUND",
            `No attachment at index ${index} on UID ${uid} in ${mailbox}.`
          );
        }

        const summary = `Attachment: ${result.filename}
Type: ${result.contentType}
Size: ${result.size ? `${Math.round(result.size / 1024)} KB` : "unknown"}${
          result.savedTo ? `\nSaved to: ${result.savedTo}` : "\nReturned as base64."
        }`;

        return okData(summary, {
          filename: result.filename,
          content_type: result.contentType,
          size: result.size,
          saved_to: result.savedTo,
          content_base64: result.contentBase64,
        });
      })
  );
}
