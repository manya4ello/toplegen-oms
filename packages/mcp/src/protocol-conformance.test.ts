import assert from 'node:assert/strict';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import { request } from 'node:http';
import { McpServer } from '@modelcontextprotocol/server';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { Client as LegacyClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport as LegacyTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';
import { createRemoteMcpApp } from './http.js';

const envelope = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientInfo': { name: 'synthetic', version: '1' },
  'io.modelcontextprotocol/clientCapabilities': {} };

async function fixture(run: (url: URL, calls: string[]) => Promise<void>) {
  const calls: string[] = [];
  const app = createRemoteMcpApp({ apiBaseUrl: 'http://api.invalid', resourceUrl: 'https://api.example.test/mcp',
    tokenValidator: async (token) => ['synthetic-a', 'synthetic-b'].includes(token),
    serverFactory: (config) => {
      const server = new McpServer({ name: 'synthetic-contract', version: '1' });
      server.registerTool('identity', { inputSchema: z.object({}) }, async () => {
        calls.push(config.token);
        return { content: [{ type: 'text', text: config.token }] };
      });
      return server;
    } });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  try { await run(new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`), calls); }
  finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}

test('one real HTTP adapter serves independent v1 and v2 clients without sharing bearer context', async () => {
  await fixture(async (url, calls) => {
    const legacy = new LegacyClient({ name: 'old', version: '1' });
    const modern = new Client({ name: 'new', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });
    try {
      await Promise.all([
        legacy.connect(new LegacyTransport(url, { requestInit: { headers: { Authorization: 'Bearer synthetic-a' } } })),
        modern.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: 'Bearer synthetic-b' } } })),
      ]);
      const [a, b] = await Promise.all([legacy.callTool({ name: 'identity', arguments: {} }), modern.callTool({ name: 'identity', arguments: {} })]);
      assert.deepEqual(a.content, [{ type: 'text', text: 'synthetic-a' }]);
      assert.deepEqual(b.content, [{ type: 'text', text: 'synthetic-b' }]);
      assert.deepEqual(calls.sort(), ['synthetic-a', 'synthetic-b']);
      assert.equal(modern.getProtocolEra(), 'modern');
    } finally { await Promise.all([legacy.close(), modern.close()]); }
  });
});

test('raw modern mismatched mirrors fail before tool dispatch; malformed Origin and Host fail closed', async () => {
  await fixture(async (url, calls) => {
    const headers = { Authorization: 'Bearer synthetic-a', 'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2026-07-28',
      'Mcp-Method': 'tools/call', 'Mcp-Name': 'different' };
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'identity', arguments: {}, _meta: envelope } });
    const mismatch = await fetch(url, { method: 'POST', headers, body });
    assert.equal(mismatch.status, 400);
    assert.equal((await mismatch.json() as { error: { code: number } }).error.code, -32020);
    const deniedOrigin = await fetch(url, { method: 'POST', headers: { ...headers, Origin: 'https://api.example.test/path' }, body });
    assert.equal(deniedOrigin.status, 403);
    await deniedOrigin.arrayBuffer();
    // Node fetch may rewrite Host; send the attacker-controlled wire header directly.
    const deniedHost = await new Promise<number | undefined>((resolve, reject) => {
      const req = request(url, { method: 'POST', headers: { ...headers, Host: 'attacker.example' } }, (res) => {
        res.on('error', reject);
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      req.setTimeout(5_000, () => req.destroy(new Error('Host rejection timed out')));
      req.end(body);
    });
    assert.equal(deniedHost, 403);
    assert.deepEqual(calls, []);
  });
});
