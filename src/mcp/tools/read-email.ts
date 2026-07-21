import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { emailService } from "../../services/email.service.js";
import { fail, guard, ok } from "../tool-result.js";

export function registerReadEmailTool(server: McpServer) {
  server.registerTool(
    "read_email",
    {
      title: "Read Email",
      description:
        "Reads a full email by its UID. Reads from INBOX by default; use " +
        "folder to read from Sent, Drafts, Spam, Archive.",
      inputSchema: z.object({
        uid: z.number().describe("UID of the email to read."),
        folder: z
          .string()
          .optional()
          .describe("Mailbox to read from (default INBOX)."),
      }),
    },
    async ({ uid, folder }) =>
      guard("imap", async () => {
        const mailbox = folder ?? "INBOX";
        console.error(`read_email invoked (UID: ${uid}, folder: ${mailbox})`);

        const email = await emailService.readEmail(uid, mailbox);

        if (!email) {
          return fail(
            "NOT_FOUND",
            `No email found with UID ${uid} in ${mailbox}.`
          );
        }

        const output = `Folder: ${email.mailbox}

From: ${email.from}

To: ${email.to}

CC: ${email.cc}

Subject: ${email.subject}

Date: ${email.date}

Unread: ${email.unread ? "Yes" : "No"}

----------------------------------------

${email.text}`;

        return ok(output);
      })
  );
}
