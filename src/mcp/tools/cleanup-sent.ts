import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { emailService } from "../../services/email.service.js";
import { guard, okData } from "../tool-result.js";

export function registerCleanupSentTool(server: McpServer) {
  server.registerTool(
    "cleanup_sent_duplicates",
    {
      title: "Clean Up Sent Duplicates",
      description:
        "Find (and optionally delete) duplicate copies in the Sent folder — " +
        "same recipient + subject. Keeps the earliest copy. Dry run by " +
        "default; pass apply=true to actually remove them.",
      inputSchema: z.object({
        apply: z
          .boolean()
          .optional()
          .describe("If true, delete the duplicates. Default false (dry run)."),
      }),
    },
    async ({ apply }) =>
      guard("imap", async () => {
        console.error(`cleanup_sent_duplicates invoked (apply: ${!!apply})`);

        const result = await emailService.dedupeSent({ apply });

        if (result.duplicateCount === 0) {
          return okData(`No duplicate copies found in ${result.mailbox}.`, {
            duplicate_count: 0,
          });
        }

        const lines = result.duplicates
          .map((d) => `- UID ${d.uid} — ${d.to} — "${d.subject}"`)
          .join("\n");

        const header = result.applied
          ? `Deleted ${result.deleted} duplicate(s) from ${result.mailbox} (kept the earliest of each).`
          : `Found ${result.duplicateCount} duplicate(s) in ${result.mailbox} (dry run — nothing deleted). Re-run with apply=true to remove them.`;

        return okData(`${header}\n\n${lines}`, {
          mailbox: result.mailbox,
          applied: result.applied,
          duplicate_count: result.duplicateCount,
          deleted: result.deleted,
        });
      })
  );
}
