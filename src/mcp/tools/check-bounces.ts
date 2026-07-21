import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { emailService } from "../../services/email.service.js";
import { guard, okData } from "../tool-result.js";

export function registerCheckBouncesTool(server: McpServer) {
  server.registerTool(
    "check_bounces",
    {
      title: "Check Bounces & Opt-Outs",
      description:
        "Scan a mailbox for delivery failures (DSN / mailer-daemon) and " +
        "opt-out replies. Parses the failed recipient and SMTP code, and by " +
        "default adds hard bounces and opt-outs to the suppression list.",
      inputSchema: z.object({
        folder: z.string().optional().describe("Mailbox to scan (default INBOX)."),
        limit: z
          .number()
          .optional()
          .describe("How many recent messages to scan (default 50)."),
        auto_suppress: z
          .boolean()
          .optional()
          .describe("Add hard bounces / opt-outs to suppression (default true)."),
      }),
    },
    async (args) =>
      guard("imap", async () => {
        console.error(`check_bounces invoked (folder: ${args?.folder ?? "INBOX"})`);

        const result = await emailService.scanBouncesAndOptOuts({
          mailbox: args?.folder,
          limit: args?.limit,
          autoSuppress: args?.auto_suppress,
        });

        const bounceLines = result.bounces.length
          ? result.bounces
              .map(
                (b) =>
                  `- ${b.failedRecipient} — SMTP ${b.smtpCode} (${
                    b.hard ? "HARD" : "soft"
                  }) — "${b.subject}"`
              )
              .join("\n")
          : "  none";

        const optLines = result.optOuts.length
          ? result.optOuts
              .map((o) => `- ${o.from} — matched "${o.matchedPhrase}"`)
              .join("\n")
          : "  none";

        const summary = `Scanned ${result.scanned} messages in ${result.mailbox}.

Bounces (${result.bounces.length}):
${bounceLines}

Opt-outs (${result.optOuts.length}):
${optLines}

Added to suppression list: ${
          result.suppressed.length ? result.suppressed.join(", ") : "none"
        }`;

        return okData(summary, {
          scanned: result.scanned,
          bounce_count: result.bounces.length,
          optout_count: result.optOuts.length,
          suppressed: result.suppressed,
          bounces: result.bounces,
          opt_outs: result.optOuts,
        });
      })
  );
}
