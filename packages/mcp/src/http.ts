#!/usr/bin/env node
import express, { type Express, type Request } from "express";
import { pathToFileURL } from "node:url";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createToplegenMcpServer } from "./server.js";
import type { ToplegenMcpConfig } from "./config.js";

interface RemoteMcpAppOptions {
  apiBaseUrl: string;
  resourceUrl: string;
  appUrl?: string;
  tokenValidator?: (token: string) => Promise<boolean>;
  serverFactory?: typeof createToplegenMcpServer;
}

export function createRemoteMcpApp(options: RemoteMcpAppOptions): Express {
  const apiBaseUrl = requiredUrl(options.apiBaseUrl, "TOPLEGEN_BASE_URL");
  const resourceUrl = requiredUrl(options.resourceUrl, "MCP_PUBLIC_URL");
  const protectedResourceMetadataUrl = new URL(
    `/.well-known/oauth-protected-resource${new URL(resourceUrl).pathname}`,
    resourceUrl,
  ).toString();
  const allowedOrigins = new Set(
    [new URL(resourceUrl).origin, options.appUrl]
      .filter((value): value is string => Boolean(value))
      .map((value) => new URL(value).origin),
  );
  const tokenValidator = options.tokenValidator ?? ((token) => tokenIsActive(apiBaseUrl, token));
  const serverFactory = options.serverFactory ?? createToplegenMcpServer;

  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "256kb" }));

  app.get("/health", (_request, response) => {
    response.json({ ok: true, transport: "streamable-http" });
  });

  app.post("/mcp", async (request, response) => {
    if (!hostAllowed(request, new URL(resourceUrl).hostname)) {
      response.status(403).json({ error: "host_not_allowed" });
      return;
    }
    if (!originAllowed(request, allowedOrigins)) {
      response.status(403).json({ error: "origin_not_allowed" });
      return;
    }

    const token = bearerToken(request);
    let active = false;
    try { active = Boolean(token && await tokenValidator(token)); }
    catch { response.status(503).json({ error: "authorization_unavailable" }); return; }
    if (!token || !active) {
      response.setHeader(
        "WWW-Authenticate",
        `Bearer resource_metadata="${protectedResourceMetadataUrl}"`,
      );
      response.status(401).json({ error: "invalid_token" });
      return;
    }

    const config: ToplegenMcpConfig = { baseUrl: apiBaseUrl, authMode: "tenant", token };
    // Closure belongs to this verified request, never a shared mutable identity.
    // Native API guards revalidate the same bearer on every business operation.
    const handler = createMcpHandler(() => serverFactory(config), { legacy: "stateless" });
    response.once("close", () => {
      void handler.close();
    });

    try {
      await toNodeHandler(handler, { maxRequestBodySize: 256 * 1024 })(request, response, request.body);
    } catch (error) {
      console.error("Remote MCP request failed", safeError(error));
      if (!response.headersSent) {
        response.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null,
        });
      }
    }
  });

  app.all("/mcp", (_request, response) => {
    response.status(405).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed" },
      id: null,
    });
  });

  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = positiveInteger(process.env.PORT, 3002);
  const app = createRemoteMcpApp({
    apiBaseUrl: process.env.TOPLEGEN_BASE_URL ?? process.env.TOPLEGEN_API_URL ?? "",
    resourceUrl: process.env.MCP_PUBLIC_URL ?? "",
    appUrl: process.env.APP_URL,
  });
  app.listen(port, "0.0.0.0", () => {
    console.log(`Toplegen remote MCP listening on ${port}`);
  });
}

function bearerToken(request: Request): string | null {
  const value = request.header("authorization");
  return value?.startsWith("Bearer ") ? value.slice(7).trim() : null;
}

function originAllowed(request: Request, allowedOrigins: ReadonlySet<string>): boolean {
  const origin = request.header("origin");
  if (!origin) return true;
  try {
    return allowedOrigins.has(origin) && new URL(origin).origin === origin;
  } catch {
    return false;
  }
}

async function tokenIsActive(apiBaseUrl: string, token: string): Promise<boolean> {
  if (!token.startsWith("tpl_mcp_at_")) return false;
  try {
    const response = await fetch(`${apiBaseUrl}/auth/me`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(5_000),
    });
    if (response.status >= 500) throw new Error("Authorization service unavailable");
    return response.ok;
  } catch {
    throw new Error("Authorization service unavailable");
  }
}

function hostAllowed(request: Request, publicHostname: string): boolean {
  const host = request.header("host");
  if (!host || /[\s/@\\]/.test(host)) return false;
  try {
    const hostname = new URL(`http://${host}`).hostname;
    if (hostname === publicHostname) return true;
    const peer = request.socket.remoteAddress;
    return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(peer ?? "")
      && ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
  } catch { return false; }
}

function requiredUrl(value: string | undefined, name: string): string {
  if (!value?.trim()) throw new Error(`${name} is required`);
  const parsed = new URL(value);
  return parsed.toString().replace(/\/$/, "");
}

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function safeError(error: unknown): string {
  return error instanceof Error ? error.message : "unknown error";
}
