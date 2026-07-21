import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import dotenv from "dotenv";

// Load .env from the project root regardless of the working directory.
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
dotenv.config({ path: resolve(__dirname, "../../.env"), quiet: true });

import express, { Request, Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { createMcpServer } from "../mcp/server.js";
import { queue } from "../services/queue.service.js";
import { emailService } from "../services/email.service.js";

const PORT = Number(process.env.MCP_HTTP_PORT ?? 3000);
const AUTH_TOKEN = process.env.MCP_AUTH_TOKEN;

// Refuse to start an unauthenticated server on a public box.
if (!AUTH_TOKEN) {
  console.error(
    "FATAL: MCP_AUTH_TOKEN is not set. Refusing to start without an auth token."
  );
  process.exit(1);
}

const app = express();
app.use(express.json());

// Minimal CORS so the MCP session header is readable by clients.
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, mcp-session-id, x-mcp-token"
  );
  res.setHeader("Access-Control-Expose-Headers", "mcp-session-id");
  if (req.method === "OPTIONS") {
    res.sendStatus(204);
    return;
  }
  next();
});

// Accept the token via Authorization: Bearer, x-mcp-token header, or ?token=.
function extractToken(req: Request): string | undefined {
  const auth = req.headers["authorization"];
  if (typeof auth === "string" && auth.startsWith("Bearer ")) {
    return auth.slice(7).trim();
  }
  const headerTok = req.headers["x-mcp-token"];
  if (typeof headerTok === "string") return headerTok;
  const q = req.query.token;
  if (typeof q === "string") return q;
  return undefined;
}

function requireAuth(req: Request, res: Response): boolean {
  if (extractToken(req) !== AUTH_TOKEN) {
    res.status(401).json({
      jsonrpc: "2.0",
      error: { code: -32001, message: "Unauthorized" },
      id: null,
    });
    return false;
  }
  return true;
}

// Unauthenticated health check — handy for testing the domain/proxy.
app.get("/", (_req: Request, res: Response) => {
  res.json({ name: "UniversalMCP", status: "ok" });
});

// One transport per active session, keyed by MCP session id.
const transports: Record<string, StreamableHTTPServerTransport> = {};

app.post("/mcp", async (req: Request, res: Response) => {
  if (!requireAuth(req, res)) return;

  const sessionId = req.headers["mcp-session-id"] as string | undefined;
  let transport: StreamableHTTPServerTransport;

  if (sessionId && transports[sessionId]) {
    transport = transports[sessionId];
  } else if (!sessionId && isInitializeRequest(req.body)) {
    transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (sid) => {
        transports[sid] = transport;
      },
    });

    transport.onclose = () => {
      if (transport.sessionId) delete transports[transport.sessionId];
    };

    const server = createMcpServer();
    await server.connect(transport);
  } else {
    res.status(400).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Bad Request: no valid session ID" },
      id: null,
    });
    return;
  }

  await transport.handleRequest(req, res, req.body);
});

// GET (SSE stream) and DELETE (session teardown) share a handler.
async function handleSessionRequest(req: Request, res: Response) {
  if (!requireAuth(req, res)) return;

  const sessionId = req.headers["mcp-session-id"] as string | undefined;
  if (!sessionId || !transports[sessionId]) {
    res.status(400).send("Invalid or missing session ID");
    return;
  }

  await transports[sessionId].handleRequest(req, res);
}

app.get("/mcp", handleSessionRequest);
app.delete("/mcp", handleSessionRequest);

// Start the scheduled-send worker. Only the HTTP transport runs it, because
// that is the long-lived process managed by pm2.
queue.start(async (payload) => {
  const result = await emailService.sendEmail({
    to: payload.to,
    subject: payload.subject,
    text: payload.text,
    html: payload.html,
    cc: payload.cc,
    bcc: payload.bcc,
    replyTo: payload.replyTo,
    idempotencyKey: payload.idempotencyKey,
  });
  return { messageId: result.messageId };
});

app.listen(PORT, () => {
  console.error(`=== UniversalMCP HTTP transport ===`);
  console.error(`Listening on port ${PORT}`);
  console.error(`IMAP_HOST = ${process.env.IMAP_HOST}`);
  console.error(`SMTP_HOST = ${process.env.SMTP_HOST}`);
  console.error(`FROM_NAME = ${process.env.FROM_NAME}`);
  console.error(`Auth token = ${AUTH_TOKEN ? "SET" : "NOT SET"}`);
});
