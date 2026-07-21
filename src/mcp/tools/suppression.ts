import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { suppression } from "../../services/suppression.service.js";
import { fail, guard, ok, okData } from "../tool-result.js";

export function registerSuppressionTools(server: McpServer) {
  server.registerTool(
    "list_suppressions",
    {
      title: "List Suppressions",
      description:
        "Show the do-not-email list: addresses blocked due to hard bounces, " +
        "opt-outs, complaints, or manual entry.",
      inputSchema: z.object({}),
    },
    async () =>
      guard("general", async () => {
        const entries = await suppression.list();

        if (entries.length === 0) {
          return ok("Suppression list is empty.");
        }

        const output = entries
          .map(
            (e) =>
              `${e.email}  [${e.reason}]  ${e.timestamp}${
                e.detail ? `\n    ${e.detail}` : ""
              }`
          )
          .join("\n");

        return okData(`${entries.length} suppressed address(es)\n\n${output}`, {
          count: entries.length,
        });
      })
  );

  server.registerTool(
    "add_suppression",
    {
      title: "Add Suppression",
      description:
        "Manually add an address to the permanent do-not-email list. All " +
        "future sends to it will be refused.",
      inputSchema: z.object({
        email: z.string().describe("Address to suppress."),
        reason: z
          .enum(["hard_bounce", "opt_out", "complaint", "manual"])
          .optional()
          .describe("Why it's suppressed (default manual)."),
        detail: z.string().optional().describe("Free-text note."),
      }),
    },
    async ({ email, reason, detail }) =>
      guard("general", async () => {
        const entry = await suppression.add(email, reason ?? "manual", detail);
        return okData(
          `Suppressed ${entry.email} (${entry.reason}). Future sends will be blocked.`,
          { email: entry.email, reason: entry.reason }
        );
      })
  );

  server.registerTool(
    "remove_suppression",
    {
      title: "Remove Suppression",
      description:
        "Remove an address from the do-not-email list so it can be emailed again.",
      inputSchema: z.object({
        email: z.string().describe("Address to un-suppress."),
      }),
    },
    async ({ email }) =>
      guard("general", async () => {
        const removed = await suppression.remove(email);

        if (!removed) {
          return fail("NOT_FOUND", `${email} is not on the suppression list.`);
        }

        return okData(`Removed ${email} from the suppression list.`, { email });
      })
  );
}
