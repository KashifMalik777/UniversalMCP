import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

export function registerPingTool(server: McpServer) {
  server.registerTool(
    "ping",
    {
      title: "Ping",
      description: "Test tool",
      inputSchema: {},
    },
    async () => ({
      content: [
        {
          type: "text",
          text: "Pong!",
        },
      ],
    })
  );
}