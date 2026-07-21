import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { emailService } from "../../services/email.service.js";
import { fail, guard, ok } from "../tool-result.js";

export function registerGetThreadTool(server: McpServer) {
  server.registerTool(
    "get_thread",
    {
      title: "Get Thread",
      description:
        "Pull a whole conversation rather than a single message. Given any " +
        "message UID, returns every related message (including your replies " +
        "from Sent) in chronological order.",
      inputSchema: z.object({
        uid: z.number().describe("UID of any message in the thread."),
        folder: z
          .string()
          .optional()
          .describe("Mailbox containing that message (default INBOX)."),
      }),
    },
    async ({ uid, folder }) =>
      guard("imap", async () => {
        const mailbox = folder ?? "INBOX";
        console.error(`get_thread invoked (UID: ${uid}, folder: ${mailbox})`);

        const thread = await emailService.getThread(uid, mailbox);

        if (!thread) {
          return fail("NOT_FOUND", `No email found with UID ${uid} in ${mailbox}.`);
        }

        const output = thread.messages
          .map(
            (m) => `[${m.mailbox}] UID ${m.uid} — ${m.date}
From: ${m.from}
To: ${m.to}
Subject: ${m.subject}`
          )
          .join("\n\n");

        return ok(
          `Thread: "${thread.baseSubject}" (${thread.count} message(s))\n\n${output}`
        );
      })
  );
}
