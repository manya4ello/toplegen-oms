import { McpServer } from "@modelcontextprotocol/server";
import { ToplegenClient } from "./client.js";
import type { ToplegenMcpConfig } from "./config.js";
import { registerToplegenTools } from "./tools.js";

export function createToplegenMcpServer(config: ToplegenMcpConfig): McpServer {
  const server = new McpServer({
    name: `toplegen-${config.authMode}`,
    version: "0.2.0",
  });

  registerToplegenTools(server, new ToplegenClient(config), config.authMode);
  return server;
}
