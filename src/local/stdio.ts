import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import dotenv from "dotenv";

// Load .env from the project root regardless of the process working directory.
// Claude Desktop may launch this server with a different cwd, so relying on the
// default dotenv behaviour (reading ./.env) is not reliable.
//
// quiet: true suppresses dotenv's startup banner. This is REQUIRED: the MCP
// STDIO transport is a pure JSON-RPC stream over stdout, and any stray stdout
// output (like dotenv's "injected env" tip) corrupts the protocol. All of our
// own diagnostics go to stderr via console.error for the same reason.
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
dotenv.config({ path: resolve(__dirname, "../../.env"), quiet: true });

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { mcpServer } from "../mcp/server.js";

async function main() {
  console.error("=== UniversalMCP Started ===");
  console.error("IMAP_HOST =", process.env.IMAP_HOST);
  console.error("IMAP_PORT =", process.env.IMAP_PORT);
  console.error("SMTP_HOST =", process.env.SMTP_HOST);
  console.error("SMTP_PORT =", process.env.SMTP_PORT);
  console.error("FROM_NAME =", process.env.FROM_NAME);
  console.error("EMAIL =", process.env.EMAIL);
  console.error(
    "EMAIL_PASSWORD =",
    process.env.EMAIL_PASSWORD ? "SET" : "NOT SET"
  );

  const transport = new StdioServerTransport();

  await mcpServer.connect(transport);

  console.error("UniversalMCP running on STDIO");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
