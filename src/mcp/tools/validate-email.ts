import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { validation } from "../../services/validation.service.js";
import { suppression } from "../../services/suppression.service.js";
import { guard, okData } from "../tool-result.js";

export function registerValidateEmailTool(server: McpServer) {
  server.registerTool(
    "validate_email",
    {
      title: "Validate Email",
      description:
        "Check address(es) before sending: syntax, MX records, suppression " +
        "status, and Hunter verification if HUNTER_API_KEY is configured.",
      inputSchema: z.object({
        email: z
          .string()
          .describe("Address or comma-separated addresses to validate."),
      }),
    },
    async ({ email }) =>
      guard("general", async () => {
        console.error(`validate_email invoked (${email})`);

        const results = await validation.validateList(email);
        const lines: string[] = [];

        for (const r of results) {
          const sup = await suppression.check(r.email);
          lines.push(
            `${r.email}
  Valid: ${r.valid ? "YES" : "NO"}${r.reason ? ` — ${r.reason}` : ""}
  Syntax: ${r.syntaxOk ? "ok" : "bad"} | MX: ${
              r.mxOk ? r.mxHosts.slice(0, 2).join(", ") : "none"
            }${r.hunter ? `\n  Hunter: ${r.hunter.status}${r.hunter.score !== undefined ? ` (score ${r.hunter.score})` : ""}` : ""}
  Suppressed: ${sup ? `YES (${sup.reason})` : "no"}`
          );
        }

        const allValid = results.every((r) => r.valid);

        return okData(lines.join("\n\n"), {
          all_valid: allValid,
          results,
        });
      })
  );
}
