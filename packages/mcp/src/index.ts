#!/usr/bin/env node
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { loadConfig } from "./config.js";
import { createToplegenMcpServer } from "./server.js";

async function main() {
  const config = loadConfig();
  const handle = await serveStdio(() => createToplegenMcpServer(config), { legacy: "serve" });
  process.once("SIGTERM", () => { void handle.close(); });
  process.once("SIGINT", () => { void handle.close(); });
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
