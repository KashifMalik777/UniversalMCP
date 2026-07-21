import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { queue } from "../../services/queue.service.js";
import { fail, guard, ok, okData } from "../tool-result.js";

export function registerScheduledSendTools(server: McpServer) {
  server.registerTool(
    "list_scheduled",
    {
      title: "List Scheduled Sends",
      description:
        "List emails queued for future delivery, with their status " +
        "(pending, sent, failed, cancelled).",
      inputSchema: z.object({
        status: z
          .enum(["pending", "sent", "failed", "cancelled"])
          .optional()
          .describe("Filter by status."),
      }),
    },
    async ({ status }) =>
      guard("general", async () => {
        const items = await queue.list(status);

        if (items.length === 0) {
          return ok(`No ${status ?? ""} scheduled sends.`.replace("  ", " "));
        }

        const output = items
          .map(
            (i) => `ID: ${i.id}
Send at: ${i.sendAt}
Status: ${i.status}${i.lastError ? ` (last error: ${i.lastError})` : ""}
To: ${i.payload.to}
Subject: ${i.payload.subject}
`
          )
          .join("\n");

        return ok(`${items.length} scheduled send(s)\n\n${output}`);
      })
  );

  server.registerTool(
    "cancel_scheduled",
    {
      title: "Cancel Scheduled Send",
      description: "Cancel a pending scheduled email by its queue ID.",
      inputSchema: z.object({
        id: z.string().describe("Queue ID returned when scheduling."),
      }),
    },
    async ({ id }) =>
      guard("general", async () => {
        const cancelled = await queue.cancel(id);

        if (!cancelled) {
          return fail(
            "NOT_FOUND",
            `No pending scheduled send with ID ${id} (it may have already sent or been cancelled).`
          );
        }

        return okData(`Scheduled send ${id} cancelled.`, { id, status: "cancelled" });
      })
  );

  server.registerTool(
    "send_stats",
    {
      title: "Send Stats",
      description:
        "Show today's send count against the daily cap, and the current " +
        "send-window status.",
      inputSchema: z.object({
        timezone: z
          .string()
          .optional()
          .describe("IANA timezone to evaluate the send window in."),
      }),
    },
    async ({ timezone }) =>
      guard("general", async () => {
        const cap = await queue.checkDailyCap();
        const window = queue.checkSendWindow(timezone);
        const pending = (await queue.list("pending")).length;

        const summary = `Sends today: ${cap.sent} / ${cap.cap} ${
          cap.allowed ? "(OK)" : "(CAP REACHED)"
        }
Pending scheduled: ${pending}
Send window: ${window.inWindow ? "inside" : "OUTSIDE"} (local hour ${window.localHour} in ${window.timezone}, enforced: ${window.enforced})`;

        return okData(summary, {
          sent_today: cap.sent,
          daily_cap: cap.cap,
          cap_reached: !cap.allowed,
          pending_scheduled: pending,
          in_send_window: window.inWindow,
        });
      })
  );
}
