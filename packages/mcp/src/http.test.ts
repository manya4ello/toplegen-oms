import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import { createRemoteMcpApp } from "./http.js";

async function withServer(
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = createRemoteMcpApp({
    apiBaseUrl: "http://api.internal:3001",
    resourceUrl: "https://api.example.test/mcp",
    appUrl: "https://app.example.test",
    tokenValidator: async () => false,
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const address = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

test("remote MCP exposes health without server identity headers", async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/health`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-powered-by"), null);
    assert.deepEqual(await response.json(), {
      ok: true,
      transport: "streamable-http",
    });
  });
});

test("remote MCP challenges missing or invalid bearer tokens with resource metadata", async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    assert.equal(response.status, 401);
    assert.equal(
      response.headers.get("www-authenticate"),
      'Bearer resource_metadata="https://api.example.test/.well-known/oauth-protected-resource/mcp"',
    );
    assert.deepEqual(await response.json(), { error: "invalid_token" });
  });
});

test("remote MCP rejects untrusted browser origins before token validation", async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://attacker.example",
        authorization: "Bearer tpl_mcp_at_not-a-real-token",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "origin_not_allowed" });
  });
});

test("remote MCP exposes POST only", async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/mcp`);
    assert.equal(response.status, 405);
  });
});
