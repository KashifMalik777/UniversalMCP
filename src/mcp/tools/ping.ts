import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { emailService } from "../../services/email.service.js";
import { fail, guard, ok, okData } from "../tool-result.js";

export function registerPingTool(server: McpServer) {
  server.registerTool(
    "ping",
    {
      title: "Ping",
      description:
        "Health check. Returns Pong. With deep=true it also verifies IMAP " +
        "auth, SMTP auth and folder listing.",
      inputSchema: z.object({
        deep: z
          .boolean()
          .optional()
          .describe("If true, verify IMAP and SMTP connectivity/auth."),
      }),
    },
    async (args) =>
      guard("general", async () => {
        if (!args?.deep) {
          return ok("Pong!");
        }

        const health = await emailService.healthCheck();
        const healthy = health.imap.ok && health.smtp.ok;

        const summary = `Health check:

IMAP: ${health.imap.ok ? `OK (${health.imap.folders} folders)` : `FAILED — ${health.imap.detail}`}
SMTP: ${health.smtp.ok ? "OK (authenticated)" : `FAILED — ${health.smtp.detail}`}`;

        if (!healthy) {
          return fail("HEALTH_CHECK_FAILED", summary, {
            imap_ok: health.imap.ok,
            smtp_ok: health.smtp.ok,
          });
        }

        return okData(summary, {
          imap_ok: true,
          smtp_ok: true,
          folders: health.imap.folders,
        });
      })
  );
}
