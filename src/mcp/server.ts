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
import { registerSendDraftTool } from "./tools/send-draft.js";
import { registerScheduledSendTools } from "./tools/scheduled-sends.js";
import { registerCheckBouncesTool } from "./tools/check-bounces.js";
import { registerSuppressionTools } from "./tools/suppression.js";
import { registerValidateEmailTool } from "./tools/validate-email.js";
import { registerGetThreadTool } from "./tools/get-thread.js";
import { registerMailboxManageTools } from "./tools/mailbox-manage.js";
import { registerAttachmentTools } from "./tools/attachments.js";
import { registerSendHistoryTool } from "./tools/send-history.js";
import { registerCleanupSentTool } from "./tools/cleanup-sent.js";

/**
 * Build a fully-configured MCP server with every tool registered.
 *
 * The STDIO transport uses the long-lived `mcpServer` singleton below.
 * The HTTP transport creates one server per session via this factory.
 */
export function createMcpServer(): McpServer {
  const server = new McpServer({
    name: "UniversalMCP",
    version: "0.2.0",
  });

  // Core
  registerPingTool(server);
  registerListEmailsTool(server);
  registerReadEmailTool(server);
  registerSearchEmailsTool(server);
  registerListFoldersTool(server);

  // Sending
  registerSendEmailTool(server);
  registerReplyEmailTool(server);
  registerDraftEmailTool(server);
  registerSendDraftTool(server);
  registerScheduledSendTools(server);
  registerSendHistoryTool(server);

  // Deliverability
  registerCheckBouncesTool(server);
  registerSuppressionTools(server);
  registerValidateEmailTool(server);

  // Mailbox management
  registerMarkReadTool(server);
  registerMarkUnreadTool(server);
  registerMailboxManageTools(server);
  registerGetThreadTool(server);
  registerAttachmentTools(server);
  registerCleanupSentTool(server);

  return server;
}

// Singleton used by the STDIO transport (src/local/stdio.ts).
export const mcpServer = createMcpServer();
