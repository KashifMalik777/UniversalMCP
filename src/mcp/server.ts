import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { registerPingTool } from "./tools/ping.js";
import { registerListEmailsTool } from "./tools/list-emails.js";
import { registerReadEmailTool } from "./tools/read-email.js";
import { registerSearchEmailsTool } from "./tools/search-emails.js";
import { registerSendEmailTool } from "./tools/send-email.js";
import { registerReplyEmailTool } from "./tools/reply-email.js";
import { registerDraftEmailTool } from "./tools/draft-email.js";
import { registerMarkReadTool } from "./tools/mark-read.js";
import { registerMarkUnreadTool } from "./tools/mark-unread.js";
import { registerListFoldersTool } from "./tools/list-folders.js";

/**
 * Build a fully-configured MCP server with every tool registered.
 *
 * The STDIO transport uses the long-lived `mcpServer` singleton below.
 * The HTTP transport creates one server per session via this factory.
 */
export function createMcpServer(): McpServer {
  const server = new McpServer({
    name: "UniversalMCP",
    version: "0.1.0",
  });

  registerPingTool(server);
  registerListEmailsTool(server);
  registerReadEmailTool(server);
  registerSearchEmailsTool(server);
  registerSendEmailTool(server);
  registerReplyEmailTool(server);
  registerDraftEmailTool(server);
  registerMarkReadTool(server);
  registerMarkUnreadTool(server);
  registerListFoldersTool(server);

  return server;
}

// Singleton used by the STDIO transport (src/local/stdio.ts).
export const mcpServer = createMcpServer();
