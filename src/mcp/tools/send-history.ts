import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { sendLog } from "../../services/send-log.service.js";
import { guard, ok } from "../tool-result.js";

export function registerSendHistoryTool(server: McpServer) {
  server.registerTool(
    "send_history",
    {
      title: "Send History",
      description:
        "Show the local send log — every send attempt with its status, " +
        "Message-ID, SMTP response and whether it was saved to Sent. This is " +
        "our own source of truth, independent of the mail server.",
      inputSchema: z.object({
        limit: z.number().optional().describe("How many entries (default 20)."),
        status: z
          .enum(["sent", "failed", "duplicate_blocked"])
          .optional()
          .describe("Filter by status."),
      }),
    },
    async ({ limit, status }) =>
      guard("general", async () => {
        let entries = await sendLog.recent(limit ?? 20);
        if (status) entries = entries.filter((e) => e.status === status);

        if (entries.length === 0) {
          return ok("No send history yet.");
        }

        const output = entries
          .map(
            (e) => `${e.timestamp}  [${e.status.toUpperCase()}]
  To: ${e.to}
  Subject: ${e.subject}${e.messageId ? `\n  Message-ID: ${e.messageId}` : ""}${
              e.smtpResponse ? `\n  SMTP: ${e.smtpResponse}` : ""
            }${e.savedToSent !== undefined ? `\n  Saved to Sent: ${e.savedToSent ? "yes" : "NO"}` : ""}${
              e.detail ? `\n  Detail: ${e.detail}` : ""
            }`
          )
          .join("\n\n");

        return ok(`${entries.length} log entr(ies)\n\n${output}`);
      })
  );
}
