import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { emailService } from "../../services/email.service.js";
import { fail, guard, okData } from "../tool-result.js";

export function registerSendDraftTool(server: McpServer) {
  server.registerTool(
    "send_draft",
    {
      title: "Send Draft",
      description:
        "Send an existing draft by its UID and remove it from Drafts, so " +
        "stale duplicate drafts don't pile up.",
      inputSchema: z.object({
        uid: z.number().describe("UID of the draft in the Drafts folder."),
        keep_draft: z
          .boolean()
          .optional()
          .describe("If true, keep the draft after sending (default false)."),
      }),
    },
    async ({ uid, keep_draft }) =>
      guard("smtp", async () => {
        console.error(`send_draft invoked (UID: ${uid})`);

        const result = await emailService.sendDraft(uid, !keep_draft);

        if (!result) {
          return fail("NOT_FOUND", `No draft found with UID ${uid}.`);
        }

        if (result.duplicate) {
          return fail(
            "DUPLICATE_SEND_BLOCKED",
            `An identical email was already sent at ${result.previous?.timestamp}.`,
            { idempotency_key: result.idempotencyKey }
          );
        }

        const summary = `Draft sent.

To: ${result.to}
Subject: ${result.subject}
Message-ID: ${result.messageId}
Saved to Sent: ${result.savedToSent ? "yes" : `NO — ${result.sentCopyError}`}
Draft removed: ${result.draftDeleted ? "yes" : "no"}`;

        return okData(summary, {
          message_id: result.messageId,
          draft_uid: result.draftUid,
          draft_deleted: result.draftDeleted,
        });
      })
  );
}
